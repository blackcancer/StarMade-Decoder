/** @fileoverview Historical SMD3 dense grids, style migration and read-only installation checks. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { deflateSync, inflateSync } from 'node:zlib';
import {
  BLOCK_COUNT,
  BlockConfig,
  CompactSmd3Document,
  GeometryPool,
  SegmentCache,
  SMToolConfig,
  Smd3Document,
  createSmd3V2Styles,
  createTagFactories,
  decodeSmd3V2Word,
  encodeBlockWord,
  parseBlueprintFolder,
  parseSmd3,
  readBlueprintFolderDocument,
  readSmd3SegmentAt,
  streamBlueprintFolder,
  streamGeometry,
  streamSmd3,
  type BlueprintStreamEvent,
} from '../../src/index.js';
import { HEADER_SIZE, SEGMENT_SECTOR } from '../../src/smd3/Smd3Parser.js';
import { installationDir, itInstallation } from '../helpers/installation.js';

const slot = 2184;
const entry = 4 + slot * 4;
const styles = createSmd3V2Styles([0, 1, 2, 3, 4, 5, 6, 7, 2048].map((id) => ({ id, blockStyle: id })));
const loader = [
  '--import=data:text/javascript,' +
    encodeURIComponent('import {register} from "' + import.meta.resolve('tsx/esm/api') + '"; register()'),
];

function region(payload: Buffer) {
  const b = Buffer.alloc(HEADER_SIZE + 26 + payload.length);
  b[0] = b[HEADER_SIZE] = 2;
  b.writeUInt16BE(1, entry);
  b.writeUInt16BE(26 + payload.length, entry + 2);
  b[HEADER_SIZE + 21] = 1;
  b.writeInt32BE(payload.length, HEADER_SIZE + 22);
  payload.copy(b, HEADER_SIZE + 26);
  return b;
}

async function events(source: AsyncIterable<BlueprintStreamEvent>) {
  const result = [];
  for await (const event of source) {
    if (event.kind === 'segment') result.push(event);
    if (event.kind === 'end') assert.equal(event.status, 'complete', JSON.stringify(event));
  }
  return result;
}

describe('SMD3 dense v2', function () {
  this.timeout(120000);
  it('distinguishes the stored nibble, inverted activity, 8-bit health and 24-entry style tables', () => {
    for (const style of [0, 1, 2, 3, 4, 5, 6, 7])
      for (const inactive of [0, 1])
        for (let nibble = 0; nibble < 16; nibble++) {
          const raw = (nibble << 20) | (inactive << 19) | (255 << 11) | style;
          const orientation =
            inactive && [2, 4, 5, 6].includes(style) ? (nibble < 8 ? nibble + 16 : nibble - 8) : nibble;
          assert.deepEqual(decodeSmd3V2Word(raw, styles), {
            raw,
            rawHp: 255,
            rawOrientation: nibble,
            type: style,
            hp: 127,
            active: !inactive,
            orientation,
          });
          assert.equal(decodeSmd3V2Word(raw).orientation, nibble);
        }
    assert.throws(() => decodeSmd3V2Word(0x1000000), { code: 'E_RANGE' });
  });
  it('preserves bytes across eager, range, stream, worker, disk cache and compact readers', async () => {
    const plain = Buffer.alloc(BLOCK_COUNT * 3);
    plain.writeUIntBE(0x280802, 0, 3);
    plain.writeUIntBE(0x7ffffe, plain.length - 3, 3);
    const input = region(deflateSync(plain)),
      saved = Buffer.from(input);
    const options = { v2Styles: styles };
    const parsed = parseSmd3(input, options).segments[0];
    assert.equal(parsed.blockCount, 2);
    assert.deepEqual(parsed.blocks[0], { type: 2, orientation: 18, hp: 1, active: false });
    assert.equal(parsed.blocks.at(-1)!.type, 2046);
    const words = Uint32Array.from(parsed.blocks, encodeBlockWord);
    const range = await readSmd3SegmentAt(
      {
        size: input.length,
        async readAt(o, n) {
          return input.subarray(o, o + n);
        },
      },
      slot,
      options,
    );
    assert.deepEqual(range!.words, words);
    for await (const e of streamSmd3(input, options)) {
      if (e.kind === 'segment') assert.deepEqual(e.words, words);
      else assert.equal(e.status, 'complete');
    }
    const compact = new CompactSmd3Document(input, options);
    assert.deepEqual(compact.segment(slot).words, words);
    assert.deepEqual(compact.toBuffer(), saved);
    assert.deepEqual(new Smd3Document(input, options).toBuffer(), saved);
    assert.deepEqual(input, saved);
    const directory = fs.mkdtempSync(join(tmpdir(), 'decoder-v2-'));
    const pool = new GeometryPool(1, loader);
    try {
      const file = join(directory, 'ship.0.0.0.smd3');
      fs.writeFileSync(file, input);
      const cache = new SegmentCache({ directory, memoryBytes: 0, diskBytes: 524288 });
      const [before] = await events(streamGeometry(file, { cache }));
      assert.equal(before.words[0] >>> 21, 2);
      for (let i = 0; i < 2; i++) {
        const [after] = await events(streamGeometry(file, { cache, pool, segmentOptions: options }));
        assert.deepEqual(after.words, words);
      }
      assert.equal(cache.hits, 1);
      assert.equal(cache.misses, 2);
      const recent = Buffer.from(input);
      recent[HEADER_SIZE] = 6;
      assert.deepEqual(parseSmd3(recent, options), parseSmd3(recent));
    } finally {
      await pool.close();
      fs.rmSync(directory, { recursive: true, force: true });
    }
  });
  it('bounds inflation and refuses unsupported representations, alignment and trailing bytes', () => {
    const valid = deflateSync(Buffer.alloc(BLOCK_COUNT * 3));
    const bad = region(valid);
    bad[HEADER_SIZE + 21] = 2;
    assert.throws(() => parseSmd3(bad), { code: 'E_UNSUPPORTED' });
    const misaligned = region(valid);
    misaligned[HEADER_SIZE + 12] = 1;
    const mismatch = region(valid);
    mismatch.writeInt32BE(3, HEADER_SIZE + 22);
    for (const b of [
      misaligned,
      mismatch,
      region(Buffer.alloc(0)),
      region(Buffer.of(3)),
      region(deflateSync(Buffer.alloc(BLOCK_COUNT * 3 + 1))),
      region(deflateSync(Buffer.alloc(3))),
      region(Buffer.concat([valid, Buffer.of(1)])),
    ]) {
      assert.throws(() => parseSmd3(b), { code: 'E_FORMAT' });
      assert.equal(parseSmd3(b, { mode: 'recover' }).complete, false);
    }
    assert.throws(() => parseSmd3(region(valid), { maxBlocks: 1 }), { code: 'E_LIMIT' });
  });

  itInstallation(
    'matches every installed Trading Guild v2 word, including nested attachments and historical styles',
    async () => {
      const catalogue = BlockConfig.load(
        SMToolConfig.fromData({ starmadeDir: installationDir, worldDir: 'world0' }),
      );
      const segmentOptions = { v2Styles: createSmd3V2Styles(catalogue) };
      const options = { segmentOptions, tagFactories: createTagFactories() };
      const pool = new GeometryPool(2, loader);
      try {
        for (const [name, count, total] of [
          ['B110-11', 1148, 1148],
          ['B150-18', 4542, 4585],
          ['B130-7', 4722, 4722],
        ] as const) {
          const folder = join(installationDir, 'server-database/world0/npcFactions/Trading Guild/blueprints', name);
          const archive = parseBlueprintFolder(folder, options);
          assert.equal(archive.root.directBlockCount, count);
          assert.equal(archive.totalBlockCount, total);
          const document = readBlueprintFolderDocument(folder, options);
          const files = document.files;
          const grids = await events(streamGeometry(folder, { pool, segmentOptions }));
          assert.deepEqual(grids, await events(streamBlueprintFolder(folder, options)));
          assert.equal(
            grids.reduce((sum, g) => sum + g.blockCount, 0),
            total,
          );
          let angles = 0,
            rails = 0;
          const probes = new Map<string, number[]>();
          for (const grid of grids) {
            const bytes = fs.readFileSync(join(folder, grid.regionPath.slice(name.length + 1)));
            assert.deepEqual(files.get(grid.regionPath), bytes);
            const offset = HEADER_SIZE + (bytes.readUInt16BE(4 + grid.slot * 4) - 1) * SEGMENT_SECTOR;
            const plain = inflateSync(bytes.subarray(offset + 26, offset + 26 + bytes.readInt32BE(offset + 22)), {
              maxOutputLength: 98304,
            });
            assert.equal(grid.version, 2);
            for (let i = 0; i < BLOCK_COUNT; i++) {
              const raw = plain.readUIntBE(i * 3, 3),
                type = raw & 2047;
              const style = catalogue.getById(type)?.blockStyle;
              const active = !(raw & 0x80000),
                stored = raw >>> 20;
              const orientation =
                !active && [2, 4, 5, 6].includes(style ?? 0) ? (stored < 8 ? stored + 16 : stored - 8) : stored;
              const expected =
                type + Math.min(127, (raw >> 11) & 255) * 8192 + Number(active) * 1048576 + orientation * 2097152;
              assert.equal(grid.words[i], expected);
              if (name === 'B150-18' && grid.entityPath === name && !active) {
                if (style === 6) rails++;
                if (style === 2) {
                  angles++;
                  probes.set(
                    [grid.x + (i & 31) - 16, grid.y + ((i >> 5) & 31) - 16, grid.z + (i >> 10) - 16].join(','),
                    [raw, grid.words[i] >>> 21],
                  );
                }
              }
            }
          }
          if (name === 'B150-18') {
            assert.equal(angles, 28);
            assert.equal(rails, 3);
            assert.deepEqual(probes.get('4,4,-5'), [0x3b212e, 19]);
            assert.deepEqual(probes.get('5,3,-4'), [0x3b212e, 19]);
          }
        }
      } finally {
        await pool.close();
      }
    },
  );
});
