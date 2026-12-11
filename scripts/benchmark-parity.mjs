/** @fileoverview Paired benchmarks against a compiled baseline with identical API inputs and outputs. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
const baselinePath = path.resolve(process.argv[2]);
const baseline = await import(pathToFileURL(baselinePath));
const candidate = await import('../dist/index.js');
baseline.registerAllFactories(); candidate.registerAllFactories();
const factions = fs.readFileSync('samples/FACTIONS.fac');
const dir = 'samples/BASE_Warehouse_Station/DATA';
const v6 = fs.readFileSync(path.join(dir, fs.readdirSync(dir).find(f => f.endsWith('.smd3'))));
const v7 = baseline.writeSmd3(baseline.parseSmd3(v6));
const oldFaction = baseline.FactionManager.fromBuffer(factions), newFaction = candidate.FactionManager.fromBuffer(factions);
const docs = [baseline, candidate].map(sdk => new sdk.CompactSmd3Document(v7));
const native = [baseline, candidate].map(sdk => sdk.loadNativeSmd3Lz4());
const frames = [...docs[0].segments()].slice(0, 8).map(baseline.encodeCompactSegment);
const transfer = baseline.encodeCompactBatch(frames);
const control = baseline.readFrom(factions);
assert.deepEqual(candidate.writeTo(candidate.readFrom(factions)), baseline.writeTo(control));
assert.deepEqual(candidate.writeTo(newFaction.toTag()), baseline.writeTo(oldFaction.toTag()));
assert.deepEqual(newFaction.toBuffer(), oldFaction.toBuffer());
assert.deepEqual(oldFaction.withLastUpdate(42n).toBuffer(), newFaction.withLastUpdate(42n).toBuffer());
assert.deepEqual([...docs[0].segments()], [...docs[1].segments()]);
assert.deepEqual(candidate.encodeCompactBatch(frames), transfer);
assert.deepEqual(candidate.decodeCompactBatch(transfer), baseline.decodeCompactBatch(transfer));
for (const doc of docs) {
  const s = doc.segments().next().value;
  s.words[0] = 123;
  doc.replaceWords(s.slot, s.words);
}
assert.deepEqual(docs[0].toBuffer(), docs[1].toBuffer());

// Measure alternating implementations to reduce thermal and host-load bias.
function compare(name, a, b, iterations = 1) {
  const results = [[], []];
  for (let run = 0; run < 16; run++) {
    for (const index of run % 2 ? [1, 0] : [0, 1]) {
      const fn = index ? b : a;
      global.gc();
      const start = performance.now();
      for (let i = 0; i < iterations; i++) fn();
      if (run >= 3) results[index].push((performance.now() - start) / iterations);
    }
  }
  const [before, after] = results.map(times => times.sort((a,b) => a-b)[6]);
  console.log(JSON.stringify({name,beforeMs:before,afterMs:after,ratio:before/after}));
}
compare('faction read', () => baseline.FactionManager.fromBuffer(factions), () => candidate.FactionManager.fromBuffer(factions));
compare('faction repeated encode', () => oldFaction.toBuffer(), () => newFaction.toBuffer(), 10);
compare('faction edit and encode', () => oldFaction.withLastUpdate(42n).toBuffer(), () => newFaction.withLastUpdate(42n).toBuffer());
compare('compact SMD3 read v6', () => new baseline.CompactSmd3Document(v6), () => new candidate.CompactSmd3Document(v6));
compare('compact SMD3 read v7 portable', () => new baseline.CompactSmd3Document(v7), () => new candidate.CompactSmd3Document(v7));
compare('compact SMD3 read v7 native', () => new baseline.CompactSmd3Document(v7,{codec:native[0]}), () => new candidate.CompactSmd3Document(v7,{codec:native[1]}));
compare('compact SMD3 encode one edited slot', () => docs[0].toBuffer(), () => docs[1].toBuffer());
compare('compress SMC1', () => baseline.encodeCompactBatch(frames), () => candidate.encodeCompactBatch(frames));
compare('decompress SMC1', () => baseline.decodeCompactBatch(transfer), () => candidate.decodeCompactBatch(transfer));
console.log(JSON.stringify({transmittedBytes:transfer.length, inputBytes:frames.reduce((n,f)=>n+f.length,0)}));
