/** @fileoverview Real workers, cache recovery, spatial policy and nested revision round trips. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import AdmZip from 'adm-zip';
import {
  GeometryPool,
  SegmentCache,
  GeometrySelection,
  streamGeometry,
  captureGeometry,
  diffGeometry,
  applyGeometry,
  classifyBlockChange,
  geometryKey,
  streamSmd3,
  BLOCK_COUNT,
  type GeometryOptions,
} from '../../src/index.js';
import { HEADER_SIZE, SEGMENT_SECTOR } from '../../src/smd3/Smd3Parser.js';

const args = [
  '--import=data:text/javascript,' +
    encodeURIComponent('import {register} from "' + import.meta.resolve('tsx/esm/api') + '"; register()'),
];
function fixture(count = 3) {
  const b = Buffer.alloc(HEADER_SIZE + count * SEGMENT_SECTOR);
  b[0] = 7;
  for (let i = 0; i < count; i++) {
    const entry = 4 + (2184 + i) * 4,
      off = HEADER_SIZE + i * SEGMENT_SECTOR;
    b.writeInt16BE(i + 1, entry);
    b.writeUInt16BE(26, entry + 2);
    b[off] = 7;
    b.writeBigInt64BE(-9007199254740995n, off + 1);
    b.writeInt32BE(i * 32, off + 9);
    b[off + 21] = 3;
    b.writeUInt32BE(0xffffffff - i, off + 22);
  }
  return b;
}
async function collect(stream: AsyncIterable<any>) {
  const out = [];
  for await (const event of stream) out.push(event);
  return out;
}
describe('Geometry delivery', () => {
  let dir: string, root: string, file: string, other: string;
  beforeEach(() => {
    dir = fs.mkdtempSync(join(tmpdir(), 'geometry-'));
    root = join(dir, 'Ship');
    file = join(root, 'DATA', 'ship.0.0.0.smd3');
    const child = join(root, 'ATTACHED_1', 'ATTACHED_0');
    other = join(child, 'DATA', 'other.smd3');
    for (const folder of [root, join(root, 'ATTACHED_1'), child]) {
      fs.mkdirSync(join(folder, 'DATA'), { recursive: true });
      fs.writeFileSync(join(folder, 'header.smbph'), Buffer.alloc(36));
    }
    fs.writeFileSync(file, fixture());
    fs.writeFileSync(other, fixture(1));
  });
  afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));
  const read = (options: GeometryOptions = {}, source = file) => collect(streamGeometry(source, options));
  it('orders real worker results and transfers all bits across regions, even with one lane', async () => {
    assert.throws(() => new GeometryPool(0));
    const pool = new GeometryPool(2, args);
    try {
      const expected = await read({}, root);
      const progress: number[] = [];
      const events = await read({ pool, onProgress: (p) => progress.push(p.pending) }, root);
      assert.deepEqual(progress, [3, 2, 1, 0]);
      assert.deepEqual(events, expected);
      assert.deepEqual(await read({ pool, workingBytes: 524288 }, root), expected);
      assert.equal(events[2].parentPath, 'Ship/ATTACHED_1');
      const reference = await collect(streamSmd3(file));
      for (let i = 0; i < 3; i++) {
        const { regionPath, entityPath, ...segment } = events[i + 3];
        assert.deepEqual(segment, reference[i]);
        const copy = structuredClone(segment, { transfer: [segment.words.buffer] });
        assert.equal(segment.words.byteLength, 0);
        assert.equal(copy.words[32767], 0xffffffff - i);
      }
      const invalid = fixture();
      invalid[HEADER_SIZE] = 88;
      fs.writeFileSync(file, invalid);
      assert.equal((await read({ pool })).at(-1).diagnostics[0].code, 'E_UNSUPPORTED');
      const stream = streamGeometry(root, { pool });
      await stream.next();
      assert.equal((await read({ pool }))[0].diagnostics[0].code, 'E_CONFLICT');
      await stream.return(undefined);
    } finally {
      await pool.close();
    }
    assert.throws(() => pool.acquire());
    await assert.rejects(pool.decode(0, new ArrayBuffer(22), {}), { code: 'E_CONFLICT' });
    const concurrent = new GeometryPool(1, args);
    try {
      const first = concurrent.decode(0, new ArrayBuffer(22), {}).catch((e) => e);
      await assert.rejects(concurrent.decode(0, new ArrayBuffer(22), {}), { code: 'E_CONFLICT' });
      assert.equal((await first).code, 'E_UNSUPPORTED');
    } finally {
      await concurrent.close();
    }
    const broken = new GeometryPool(1, ['--import=data:text/javascript,throw%20Error()']);
    try {
      assert.equal((await read({ pool: broken }))[0].diagnostics[0].code, 'E_IO');
    } finally {
      await broken.close();
    }
  });
  it('reprioritizes pending work, cancels prefetched work and cleans up on abort', async () => {
    const selection = new GeometrySelection((t) => (t.slot === undefined ? 0 : -t.origin!.x));
    const events = await read({
      selection,
      onProgress: ({ segments }) => {
        if (segments === 1) selection.priority = (t) => t.origin!.x;
      },
    });
    assert.deepEqual(
      events.slice(0, 3).map((e) => e.x),
      [0, 64, 32],
    );
    const pool = new GeometryPool(2, args);
    try {
      const changed = new GeometrySelection();
      const cut = await read({
        selection: changed,
        pool,
        onProgress: () => {
          changed.priority = () => false;
        },
      });
      assert.equal(cut.at(-1).status, 'partial');
      assert.equal(cut.at(-1).segments, 1);
    } finally {
      await pool.close();
    }
    const controller = new AbortController();
    const stopped = await read({ signal: controller.signal, onProgress: () => controller.abort() });
    assert.equal(stopped.at(-1).status, 'cancelled');
    assert.equal(stopped.length, 2);
    const selected = await read(
      {
        selection: new GeometrySelection((t) => (t.entityPath === 'Ship' ? (t.slot === 2185 ? false : 0) : false)),
      },
      root,
    );
    assert.equal(selected.at(-1).segments, 2);
    assert.equal(selected.at(-1).status, 'partial');
    let calls = 0;
    assert.equal(
      (await read({ selection: new GeometrySelection(() => (++calls === 1 ? 0 : false)) }))[0].status,
      'partial',
    );
    assert.equal((await read({ selection: new GeometrySelection(() => NaN) }))[0].status, 'error');
  });
  it('checks bounds, unsafe entries, changed sources and archive parity', async () => {
    const normals = [
      { x: 1, y: 0, z: 0 },
      { x: 0, y: 1, z: 0 },
      { x: 0, y: 0, z: 1 },
    ] as const;
    assert.deepEqual(
      await read({ signal: new AbortController().signal, segmentOptions: { sideNormals: normals } }, root),
      await read({}, root),
    );
    const archive = join(dir, 'Ship.sment');
    const zip = new AdmZip();
    zip.addLocalFolder(root, 'Ship');
    zip.writeZip(archive);
    assert.deepEqual(await read({}, archive), await read({}, root));
    const changing = streamGeometry(archive);
    await changing.next();
    zip.deleteFile('Ship/DATA/ship.0.0.0.smd3');
    zip.writeZip(archive);
    assert.equal((await collect(changing)).at(-1).diagnostics[0].code, 'E_CONFLICT');
    assert.equal((await read({}, join(dir, 'missing')))[0].status, 'error');
    for (const options of [{ maxInputBytes: 1 }, { workingBytes: 1 }, { maxBlocks: 1 }, { maxTotalBytes: 20 }]) {
      assert.equal((await read(options))[0].diagnostics[0].code, 'E_LIMIT');
    }
    const changed = await read({ onProgress: () => fs.truncateSync(file, HEADER_SIZE + SEGMENT_SECTOR + 26) });
    assert.equal(changed.at(-1).diagnostics[0].code, 'E_CONFLICT');
    for (const b of [Buffer.alloc(5), fixture().subarray(0, HEADER_SIZE), fixture()]) {
      if (b.length > HEADER_SIZE) b.writeInt16BE(1, 4 + 2185 * 4);
      fs.writeFileSync(file, b);
      assert.equal((await read())[0].status, 'error');
    }
    fs.unlinkSync(file);
    fs.symlinkSync(other, file);
    assert.equal((await read())[0].status, 'error');
    fs.unlinkSync(file);
    fs.writeFileSync(file.slice(0, -1) + '2', fixture());
    assert.equal((await read({}, root)).at(-1).diagnostics[0].code, 'E_UNSUPPORTED');
  });
  it('repairs invalid, missing, truncated and stale cache data and enforces both limits', async () => {
    const directory = join(dir, 'cache'),
      size = 131108;
    const opts = { directory, memoryBytes: 0, diskBytes: size * 3 };
    fs.mkdirSync(directory);
    fs.symlinkSync(file, join(directory, 'a'.repeat(64) + '.sgrid'));
    fs.writeFileSync(join(directory, 'keep'), 'safe');
    const cache = new SegmentCache(opts);
    const plain = await read();
    await assert.rejects(cache.store('../bad', plain[0]), RangeError);
    assert.deepEqual(await read({ cache }), plain);
    assert.equal(cache.misses, 3);
    const paths = fs
      .readdirSync(directory)
      .map((f) => join(directory, f))
      .filter((f) => fs.lstatSync(f).size === size);
    assert.equal(paths.length, 3);
    assert.deepEqual(await read({ cache: new SegmentCache(opts) }), plain);
    fs.writeFileSync(paths[0], Buffer.alloc(size));
    fs.truncateSync(paths[1], 1);
    fs.unlinkSync(paths[2]);
    assert.deepEqual(await read({ cache }), plain);
    assert.equal(cache.misses, 6);
    const fresh = new SegmentCache(opts);
    assert.deepEqual(await read({ cache: fresh }), plain);
    assert.equal(fresh.hits, 3);
    const changed = fixture();
    changed[HEADER_SIZE + 25] = 2;
    fs.writeFileSync(file, changed);
    assert.deepEqual(await read({ cache: fresh }), await read());
    assert.equal(fresh.misses, 1);
    const ram = new SegmentCache({ ...opts, memoryBytes: 131072, diskBytes: 0 });
    await read({ cache: ram });
    const reverse = new GeometrySelection((t) => t.slot ?? 0);
    const hit = await read({ cache: ram, selection: reverse });
    assert.equal(ram.hits, 1);
    assert.equal(hit[0].x, 64);
    const two = new SegmentCache({ ...opts, diskBytes: size, memoryBytes: size * 3 });
    const first = await read({ cache: two });
    structuredClone(first[0], { transfer: [first[0].words.buffer] });
    assert.deepEqual(await read({ cache: two }), await read());
    assert.equal(two.hits, 3);
    await read({ cache: two, segmentOptions: { legacyV7ZlibBigEndian: true } });
    assert.equal(two.misses, 6);
    assert.equal(fs.readdirSync(directory).length, 3);
  });
  it('round-trips full, sparse, dense, added and removed sub-dock revisions', async () => {
    assert.deepEqual(
      [
        [0, 1],
        [1, 0],
        [1, 2],
        [0, 0],
        [0, 8192],
      ].map(([a, b]) => classifyBlockChange(a, b)),
      ['added', 'removed', 'modified', 'unchanged', 'modified'],
    );
    const capture = () => captureGeometry('ship', streamGeometry(root));
    const base = await capture();
    const next = await capture();
    const [a, b, c, d] = [...next.segments.values()];
    a.words[0] = 0;
    a.words[1] = 0xffffe000;
    a.words[32767] = 1;
    b.words.fill(0);
    d.words[5] = 0x80000000;
    Object.assign(c, { lastChanged: 0n });
    const delta = diffGeometry(base, next);
    assert.equal(delta.kind, 'delta');
    if (delta.kind !== 'delta') throw Error();
    assert.equal(delta.replacements.length, 1);
    assert.equal(delta.entities.length, 0);
    assert.deepEqual(
      delta.patches.map((p) => p.pairs.length),
      [6, 0, 2],
    );
    assert.deepEqual(applyGeometry(base, structuredClone(delta)), next);
    assert.equal(base.segments.get(geometryKey(a))!.words[0], 0xffffffff);
    assert.equal(applyGeometry(next, delta), null);
    assert.equal(applyGeometry(null, delta), null);
    assert.equal(applyGeometry({ ...base, scope: 'wrong' }, delta), null);
    assert.equal(diffGeometry(base, next, 'wrong').kind, 'full');
    assert.equal(diffGeometry({ ...base, scope: 'other' }, next).kind, 'full');
    assert.equal(applyGeometry(null, diffGeometry(null, next)), next);
    for (const pairs of [Uint32Array.of(0), Uint32Array.of(BLOCK_COUNT, 2)]) {
      assert.equal(applyGeometry(base, { ...delta, patches: [{ ...delta.patches[0], pairs }] }), null);
    }
    fs.rmSync(join(root, 'ATTACHED_1'), { recursive: true });
    const small = await capture();
    const remove = diffGeometry(base, small);
    assert.deepEqual(applyGeometry(base, remove), small);
    assert.deepEqual(applyGeometry(small, diffGeometry(small, base)), base);
    structuredClone(a, { transfer: [a.words.buffer] });
    assert.throws(() => diffGeometry(base, next), { code: 'E_FORMAT' });
    await assert.rejects(captureGeometry('ship', streamGeometry(file, { maxBlocks: 0 })), { code: 'E_INCOMPLETE' });
    await assert.rejects(captureGeometry('ship', (async function* () {})()), { code: 'E_INCOMPLETE' });
  });
});
