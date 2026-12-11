/** @fileoverview Paired modified UTF and portable SMD3 benchmarks with byte parity checks. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';

const baseline = pathToFileURL(path.resolve(process.argv[2]));
const candidate = new URL('../dist/index.js', import.meta.url);
const builds = await Promise.all([baseline, candidate].map(async url => {
  const sdk = await import(url);
  const { encodeLz4Block } = await import(new URL('./smd3/Lz4Block.js', url));
  sdk.registerAllFactories();
  return { sdk, encodeLz4Block };
}));

const tagBytes = fs.readFileSync(new URL('../samples/FACTIONS.fac', import.meta.url));
const regionDir = new URL('../samples/BASE_Warehouse_Station/DATA/', import.meta.url);
const regionName = fs.readdirSync(regionDir).sort().find(name => name.endsWith('.smd3'));
const regionBytes = fs.readFileSync(new URL(regionName, regionDir));
const words = [...new builds[0].sdk.CompactSmd3Document(regionBytes).segments()]
  .map(({ words }) => Buffer.from(words.buffer, words.byteOffset, words.byteLength));
const ascii = 'StarMade name 0123456789 '.repeat(2048);
const asciiBytes = Buffer.alloc(ascii.length + 2);
asciiBytes.writeUInt16BE(ascii.length);
asciiBytes.write(ascii, 2, 'latin1');

for (const build of builds) {
  build.tag = build.sdk.readFrom(tagBytes);
  build.region = build.sdk.parseSmd3(regionBytes);
}

function writeAscii(sdk) {
  const writer = new sdk.BufferWriter();
  writer.writeJavaUTF(ascii);
  return writer;
}

for (const { sdk } of builds) {
  assert.equal(sdk.BufferReader.from(asciiBytes).readJavaUTF(), ascii);
  assert.deepEqual(writeAscii(sdk).toBuffer(), asciiBytes);
}
const [old, current] = builds;
for (const input of words) {
  assert.deepEqual(current.encodeLz4Block(input), old.encodeLz4Block(input));
}
assert.deepEqual(current.sdk.writeSmd3(current.region), old.sdk.writeSmd3(old.region));
assert.deepEqual(current.sdk.writeTo(current.tag), old.sdk.writeTo(old.tag));

function compare(workload, run, iterations = 1) {
  const times = [[], []];
  for (let pair = 0; pair < 20; pair++) {
    for (const index of pair % 2 ? [1, 0] : [0, 1]) {
      const start = performance.now();
      for (let i = 0; i < iterations; i++) run(builds[index]);
      if (pair >= 5) times[index].push((performance.now() - start) / iterations);
    }
  }
  const [beforeMs, afterMs] = times.map(values => values.sort((a, b) => a - b)[7]);
  console.log(JSON.stringify({ workload, beforeMs, afterMs, ratio: beforeMs / afterMs }));
}

compare('read ASCII 50 KiB', ({ sdk }) => sdk.BufferReader.from(asciiBytes).readJavaUTF(), 50);
compare('write ASCII 50 KiB', ({ sdk }) => writeAscii(sdk), 50);
compare('read raw factions tag', ({ sdk }) => sdk.readFrom(tagBytes), 8);
compare('write raw factions tag', ({ sdk, tag }) => sdk.writeTo(tag), 8);
compare('read factions model', ({ sdk }) => sdk.FactionManager.fromBuffer(tagBytes));
compare('portable LZ4 encode 47 segments', ({ encodeLz4Block }) => words.map(encodeLz4Block));
compare('legacy SMD3 write 47 segments', ({ sdk, region }) => sdk.writeSmd3(region));
