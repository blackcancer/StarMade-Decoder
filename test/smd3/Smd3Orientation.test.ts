/** @fileoverview Independent SMD3 orientation vectors and catalogue-aware delivery contracts. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { deflateSync } from 'node:zlib';
import AdmZip from 'adm-zip';
import {
  SMToolConfig,
  Smd3OrientationContext,
  decodeSmd3Orientation,
  inspectSmd3Orientation,
  parseSmd3,
  Smd3Document,
  CompactSmd3Document,
  readSmd3SegmentAt,
  streamSmd3,
  GeometryPool,
  SegmentCache,
  streamGeometry,
  streamBlueprintFolder,
  streamSment,
  parseBlueprintFolder,
  parseSment,
  createSmd3V2Styles,
  encodeBlockWord,
  type Smd3OrientationIssue,
  type Smd3ParseOptions,
} from '../../src/index.js';
import { HEADER_SIZE } from '../../src/smd3/Smd3Parser.js';
import { encodeLz4Block } from '../../src/smd3/Lz4Block.js';
const loader = [
  '--import=data:text/javascript,' +
    encodeURIComponent('import {register} from "' + import.meta.resolve('tsx/esm/api') + '"; register()'),
];
const slot = 2184;
const defs = Array.from({ length: 8 }, (_, blockStyle) => ({ id: blockStyle + 1, blockStyle }));
const context = Smd3OrientationContext.fromCatalogue(defs);
const options = { orientationContext: context };
const shifted = [16, 17, 18, 19, 20, 21, 22, 23, 0, 1, 2, 3, 4, 5, 6, 7];
function region(version: number, raw: number[]) {
  const plain = Buffer.alloc(32768 * (version === 7 ? 4 : 3));
  raw.forEach((v, i) =>
    version === 2
      ? plain.writeUIntBE(v, i * 3, 3)
      : version === 7
        ? plain.writeUInt32LE(v, i * 4)
        : plain.writeUIntLE(v, i * 3, 3),
  );
  const payload = version === 7 ? encodeLz4Block(plain) : deflateSync(plain);
  const b = Buffer.alloc(HEADER_SIZE + 26 + payload.length);
  b[0] = 7;
  b[HEADER_SIZE] = version;
  b[HEADER_SIZE + 21] = 1;
  b.writeUInt16BE(1, 4 + 4 * slot);
  b.writeUInt16BE(26 + payload.length, 6 + 4 * slot);
  b.writeInt32BE(version === 7 ? 22 : payload.length, HEADER_SIZE + 22);
  payload.copy(b, HEADER_SIZE + 26);
  return b;
}
async function collect(source: AsyncIterable<any>) {
  const all = [];
  for await (const event of source) all.push(event);
  return all;
}
describe('SMD3 orientation context', function () {
  this.timeout(30000);
  let dir: string, file: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(join(tmpdir(), 'orientation-'));
    file = join(dir, 'ship.0.0.0.smd3');
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  it('reports unresolved inactive cells with coordinates and rejects only ambiguous migrations', () => {
    const input = region(2, [0x380003, 0x380001, 0x380008, 0x380009, 0x300009, 0x380000]);
    const issues: Smd3OrientationIssue[] = [];
    const opts = { ...options, onOrientationIssue: (d: Smd3OrientationIssue) => issues.push(d) };
    const segment = parseSmd3(input, opts).segments[0];
    assert.deepEqual(
      segment.blocks.slice(0, 6).map((b) => b.orientation),
      [19, 3, 3, 3, 3, 3],
    );
    assert.deepEqual(
      issues.map((d) => [d.type, d.index, d.x, d.y, d.z, d.reason, d.rawOrientation]),
      [
        [8, 2, -14, -16, -16, 'unsupported-style', 3],
        [9, 3, -13, -16, -16, 'unknown-type', 3],
      ],
    );
    assert.throws(() => parseSmd3(input, { ...options, strictOrientations: true }), {
      code: 'E_UNSUPPORTED',
      field: 'orientation',
      version: 2,
    });
    const partial = parseSmd3(input, { mode: 'recover', strictOrientations: true });
    assert.equal(partial.complete, false);
    assert.equal(partial.segments.length, 0);
    assert.match(partial.diagnostics![0].message, /missing-catalogue/);
    assert.equal(parseSmd3(input).segments[0].blocks[0].orientation, 3);
    assert.equal(parseSmd3(region(2, [0x300009, 0x380000]), { strictOrientations: true }).complete, true);
  });
  it('loads game, custom and retired definitions once, keeping normal style distinct from missing', () => {
    const cfg = SMToolConfig.fromData({ starmadeDir: dir });
    const base = cfg.paths.dataConfig;
    fs.mkdirSync(join(base, 'BACKUP'), { recursive: true });
    fs.mkdirSync(cfg.paths.custom.blockConfig, { recursive: true });
    const xml = (name: string, style: number) =>
      `<Config><Block name="test" type="${name}"><BlockStyle>${style}</BlockStyle></Block></Config>`;
    fs.writeFileSync(join(base, 'BlockTypes.properties'), 'HULL=1\nDAMAGE_PULSE_MODULE=417');
    fs.writeFileSync(join(base, 'BlockConfig.xml'), xml('HULL', 0));
    fs.writeFileSync(join(base, 'BACKUP', 'BlockConfig.xml'), xml('DAMAGE_PULSE_MODULE_0', 2));
    fs.writeFileSync(join(cfg.paths.custom.blockConfig, 'BlockConfigImport.xml'), xml('10', 6));
    const loaded = Smd3OrientationContext.load(cfg);
    loaded.snapshot().fill(0);
    const strict = { orientationContext: loaded, strictOrientations: true, v2Styles: new Uint8Array(0) };
    assert.equal(decodeSmd3Orientation(0x380001, 2, strict).orientation, 3);
    assert.equal(decodeSmd3Orientation(0x380000 + 417, 2, strict).orientation, 19);
    assert.equal(decodeSmd3Orientation(0x38000a, 2, strict).orientation, 19);
    assert.throws(() => decodeSmd3Orientation(0x380002, 2, strict), /unknown-type/);
    assert.equal(decodeSmd3Orientation(0x380002, 2).reason, 'missing-catalogue');
    assert.equal(decodeSmd3Orientation(0x380008, 2, options).reason, 'unsupported-style');
    assert.equal(decodeSmd3Orientation(0x380002, 2, { v2Styles: new Uint8Array(1) }).reason, 'unknown-type');
    assert.equal(decodeSmd3Orientation(0x380003, 2, { v2Styles: createSmd3V2Styles(defs) }).orientation, 19);
    assert.equal(
      inspectSmd3Orientation(3 + (19 << 21), 2, { v2Styles: createSmd3V2Styles(defs) }).rawOrientation,
      3,
    );
    assert.equal(
      decodeSmd3Orientation(0x380001, 2, { v2Styles: createSmd3V2Styles(defs) }).reason,
      'unknown-type',
    );
    for (const [id, blockStyle] of [
      [-1, 2],
      [2048, 2],
      [1.5, 2],
      [11, 1.5],
      [12, -1],
    ]) {
      const other = Smd3OrientationContext.fromCatalogue([{ id, blockStyle }]);
      assert.equal(other.snapshot().includes(2), false);
    }
    for (const v of [1, 8]) assert.throws(() => decodeSmd3Orientation(0, v));
    assert.throws(() => decodeSmd3Orientation(0x1000000, 6));
    assert.throws(() => inspectSmd3Orientation(2048, 3));
    assert.throws(() => inspectSmd3Orientation(1 << 26, 6));
    assert.throws(() => inspectSmd3Orientation((24 << 21) + 3, 2, options));
    assert.throws(() => inspectSmd3Orientation((10 << 21) + 3, 2, options));
    assert.equal(inspectSmd3Orientation(1, 2).reason, 'missing-catalogue');
  });
  for (const version of [2, 3, 4, 5, 6, 7])
    it(`v${version} compares independent vectors across eager, range, compact, streaming, workers and cache`, async () => {
      const raw: number[] = [],
        expected: number[] = [];
      for (let id = 1; id <= 7; id++)
        for (const bit of [0, 1])
          for (let o = 0; o < (version === 2 ? 16 : 32); o++) {
            const type = version === 7 ? id + 4096 : id;
            const active = version === 2 ? !bit : !!bit;
            const angle = version === 2 && bit && [3, 5, 6, 7].includes(id) ? shifted[o] : o;
            const word =
              (type +
                93 * 8192 +
                Number(active) * 1048576 +
                angle * 2097152 +
                (version === 7 ? 63 * 67108864 : 0)) >>>
              0;
            const stored =
              version === 2
                ? type + 93 * 2048 + bit * 524288 + o * 1048576
                : version === 7
                  ? word
                  : type + 93 * 2048 + bit * 262144 + o * 524288;
            raw.push(stored);
            expected.push(word);
            const fields = decodeSmd3Orientation(stored, version, options);
            assert.equal(fields.rawOrientation, o);
            assert.equal(fields.orientation, angle);
            assert.equal(fields.active, active);
            assert.equal(fields.type, type);
            assert.deepEqual(inspectSmd3Orientation(word, version, options), fields);
          }
      const input = region(version, raw);
      fs.writeFileSync(file, input);
      const strict = { ...options, strictOrientations: true };
      const check = (words: Uint32Array) => assert.deepEqual([...words.subarray(0, expected.length)], expected);
      const model = new Smd3Document(input, strict);
      assert.deepEqual(model.toBuffer(), input);
      check(Uint32Array.from(model.file.segments[0].blocks, encodeBlockWord));
      const compact = new CompactSmd3Document(input, strict);
      check(compact.segment(slot).words);
      assert.deepEqual(compact.toBuffer(), input);
      const ranged = await readSmd3SegmentAt(
        {
          size: input.length,
          async readAt(o, n) {
            return input.subarray(o, o + n);
          },
        },
        slot,
        strict,
      );
      check(ranged!.words);
      const events = await collect(streamSmd3(input, strict));
      check(events[0].words);
      assert.equal(events[1].status, 'complete');
      const pool = new GeometryPool(2, loader);
      const cache = new SegmentCache({ directory: dir, memoryBytes: 0, diskBytes: 524288 });
      try {
        for (let i = 0; i < 2; i++) {
          const rows = await collect(streamGeometry(file, { pool, cache, segmentOptions: strict }));
          assert.equal(rows.at(-1).status, 'complete');
          check(rows[0].words);
        }
        assert.equal(cache.hits, 1);
      } finally {
        await pool.close();
      }
    });
  it('replays diagnostics on a warm cache, rejects ambiguous hits, and keeps callbacks off worker threads', async () => {
    const input = region(2, [0x380003, 0x380009]);
    fs.writeFileSync(file, input);
    const cache = new SegmentCache({ directory: dir, memoryBytes: 262144, diskBytes: 524288 });
    const pool = new GeometryPool(1, loader);
    const issues: Smd3OrientationIssue[] = [];
    const opts = { ...options, onOrientationIssue: (d: Smd3OrientationIssue) => issues.push(d) };
    try {
      for (const strictOrientations of [false, false, true]) {
        const rows = await collect(
          streamGeometry(file, { pool, cache, segmentOptions: { ...opts, strictOrientations } }),
        );
        assert.equal(rows.at(-1).status, strictOrientations ? 'error' : 'complete');
        if (strictOrientations) {
          assert.equal(rows.length, 1);
          assert.equal(rows[0].diagnostics[0].field, 'orientation');
        }
      }
      assert.equal(cache.hits, 2);
      assert.deepEqual(
        issues.map((d) => d.regionPath),
        Array(3).fill('ship.0.0.0.smd3'),
      );
      const direct = await pool.decode(0, Uint8Array.from(input.subarray(HEADER_SIZE)).buffer, opts);
      assert.equal(direct.words[0] >>> 21, 19);
      assert.equal(issues.length, 4);
      const changed = Smd3OrientationContext.fromCatalogue([...defs, { id: 9, blockStyle: 6 }]);
      const rows = await collect(
        streamGeometry(file, {
          pool,
          cache,
          segmentOptions: { orientationContext: changed, strictOrientations: true },
        }),
      );
      assert.equal(rows[0].words[1] >>> 21, 19);
      assert.equal(cache.misses, 2);
    } finally {
      await pool.close();
    }
  });
  it('routes diagnostics through blueprint folders and archives with the owning region path', async () => {
    const root = join(dir, 'Ship'),
      data = join(root, 'DATA');
    fs.mkdirSync(data, { recursive: true });
    const input = region(2, [0x380003, 0x380009]),
      archive = join(dir, 'Ship.sment');
    const zip = new AdmZip();
    for (const [name, bytes] of [
      ['header.smbph', Buffer.alloc(36)],
      ['DATA/ship.0.0.0.smd3', input],
    ] as const) {
      fs.writeFileSync(join(root, name), bytes);
      zip.addFile('Ship/' + name, bytes);
    }
    fs.writeFileSync(archive, zip.toBuffer());
    const issues: Smd3OrientationIssue[] = [];
    const opts = {
      segmentOptions: { ...options, onOrientationIssue: (d: Smd3OrientationIssue) => issues.push(d) },
    };
    for (const m of [parseBlueprintFolder(root, opts), parseSment(zip.toBuffer(), opts)])
      assert.equal(m.root.segments[0].segments[0].blocks[0].orientation, 19);
    for (const stream of [
      streamBlueprintFolder(root, opts),
      streamSment(archive, opts),
      streamGeometry(archive, opts),
    ]) {
      const rows = await collect(stream);
      assert.equal(rows.at(-1).status, 'complete');
      assert.equal(rows.find((r) => r.kind === 'segment').words[0] >>> 21, 19);
    }
    assert.deepEqual(
      issues.map((d) => d.regionPath),
      Array(5).fill('Ship/DATA/ship.0.0.0.smd3'),
    );
  });
});
