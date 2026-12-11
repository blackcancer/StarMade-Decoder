/** @fileoverview Repeatable archive timings and retained Tag-model memory measurements. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { performance } from 'node:perf_hooks';
import { execFileSync } from 'node:child_process';
import AdmZip from 'adm-zip';

const sdk = await import(pathToFileURL(path.resolve(process.argv[2] ?? 'dist/index.js')).href);
sdk.registerAllFactories();
const file = name => fs.readFileSync(path.join('samples', name));
if (process.argv[3] === 'memory') {
  assert.equal(typeof global.gc, 'function', 'Run with --expose-gc');
  const inputs = ['ENTITY_SHIP_Traders Homerl110.ent', 'ENTITY_SHOP_1749949195316.ent',
    'ENTITY_SPACESTATION_NPC-HOMEBASE_4_4_4.ent'].map(file);
  const read = index => sdk.SegmentControllerObject.fromBuffer(inputs[index % inputs.length]);
  for (let index = 0; index < 12; index++) read(index);
  global.gc();
  const before = process.memoryUsage();
  const count = 600;
  const models = Array.from({length: count}, (_, index) => read(index));
  global.gc();
  const after = process.memoryUsage();
  for (let index = 0; index < models.length; index += 30) assert.deepEqual(models[index].toBuffer(), inputs[index % inputs.length]);
  console.log({ models: count, retainedHeap: after.heapUsed - before.heapUsed, retainedBuffers: after.arrayBuffers - before.arrayBuffers });
} else if (process.argv[3] === 'stream') {
  const source = path.join('samples', 'firestorm class battlecruiser.sment');
  const times = [];
  for (let index = 0; index < 8; index++) {
    const start = performance.now();
    let segments = 0;
    for await (const event of sdk.streamSment(source)) {
      if (event.kind === 'segment') segments++;
      if (event.kind === 'end') assert.equal(event.status, 'complete');
    }
    assert.equal(segments, 221);
    if (index >= 1) times.push(performance.now() - start);
  }
  console.log({ label: 'sment stream', medianMs: times.sort((a, b) => a - b)[3].toFixed(2) });
} else {
  const sment = file('firestorm class battlecruiser.sment');
  // Generate valid, poorly compressible PNGs using the independent Python oracle.
  const png = execFileSync('python3', ['-c', `import random,struct,sys,zlib
r=random.Random(67); n=768
def chunk(k,d):return struct.pack('>I',len(d))+k+d+struct.pack('>I',zlib.crc32(k+d))
rows=b''.join(b'\\0'+r.randbytes(n*4) for _ in range(n))
sys.stdout.buffer.write(b'\\x89PNG\\r\\n\\x1a\\n'+chunk(b'IHDR',struct.pack('>IIBBBBB',n,n,8,6,0,0,0))+chunk(b'IDAT',zlib.compress(rows))+chunk(b'IEND',b''))`], {maxBuffer: 8 * 1024 * 1024});
  const zip = new AdmZip();
  for (const name of Object.values(sdk.SKIN_TEXTURE_FILES)) zip.addFile(name, png);
  const skin = zip.toBuffer();
  for (const [label, bytes, read] of [['sment', sment, sdk.readBlueprintDocument], ['smskin', skin, sdk.SkinDocument.fromBuffer]]) {
    assert.deepEqual(read(bytes).toBuffer(), bytes);
    const times = [];
    for (let index = 0; index < 9; index++) {
      const start = performance.now();
      read(bytes);
      if (index >= 2) times.push(performance.now() - start);
    }
    console.log({ label, bytes: bytes.length, medianMs: times.sort((a,b) => a-b)[3].toFixed(2) });
  }
}
