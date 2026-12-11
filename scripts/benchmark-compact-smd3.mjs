/** @fileoverview Measures native SMD3 region editing and compressed transport using real segments. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CompactSmd3Document, Smd3Document, loadNativeSmd3Lz4,
  parseSmd3, encodeBlockWord, encodeCompactSegment, encodeCompactBatch,
  decodeCompactBatch, decodeCompactSegment } from '../dist/index.js';

const dir = 'samples/BASE_Warehouse_Station/DATA';
const input = fs.readFileSync(path.join(dir, fs.readdirSync(dir).find(name => name.endsWith('.smd3'))));
const codec = loadNativeSmd3Lz4();
const legacy = new Smd3Document(input);
const compact = new CompactSmd3Document(input, { codec });
const portable = new CompactSmd3Document(input);
const segments = [...compact.segments()];
assert.deepEqual(segments, [...portable.segments()]);
for (const doc of [legacy, compact, portable]) assert.deepEqual(doc.toBuffer(), input);
const time = (label, run) => {
  const elapsed = [];
  for (let index = 0; index < 12; index++) {
    global.gc();
    const start = performance.now();
    run();
    if (index >= 3) elapsed.push(performance.now() - start);
  }
  console.log(label, elapsed.sort((a,b) => a-b)[4].toFixed(3));
};
console.log({ input:input.length, segments:segments.length, versions:[...new Set(segments.map(s=>s.version))] });
time('Read original / objects (ms)', () => new Smd3Document(input));
time('Read original / compact (ms)', () => new CompactSmd3Document(input, {codec}));
time('Save no-op / objects (ms)', () => legacy.toBuffer());
time('Save no-op / compact (ms)', () => compact.toBuffer());
for (const [index, segment] of segments.entries()) {
  segment.words[0] = 123;
  legacy.file.segments[index].blocks[0] = {type:123,hp:0,active:false,orientation:0};
  for (const doc of [compact,portable]) doc.replaceWords(segment.slot,segment.words);
}
const output = compact.toBuffer();
for (const [index,s] of parseSmd3(output).segments.entries()) assert.deepEqual(s.blocks.map(encodeBlockWord),Array.from(segments[index].words));
for (const [label,doc] of [['objects',legacy],['compact JS',portable],['compact native',compact]]) {
  time(`Save edited region / ${label} (ms)`, () => doc.toBuffer());
  time(`Read v7 edits / ${label} (ms)`, () => label === 'objects' ? new Smd3Document(output) :
    new CompactSmd3Document(output,doc === compact ? {codec} : {}));
}
const frames = segments.map(encodeCompactSegment), batches = [];
for (let index = 0; index < frames.length; index += 8) batches.push(frames.slice(index,index+8));
const packed = batches.map(encodeCompactBatch);
assert.deepEqual(packed.flatMap(decodeCompactBatch).map(decodeCompactSegment),segments.map(({blockCount,...s})=>s));
console.log({ rawBytes:frames.reduce((n,b)=>n+b.length,0), compressedBytes:packed.reduce((n,b)=>n+b.length,0) });
time('Encode transport batches (ms)',()=>batches.map(encodeCompactBatch));
time('Decode transport to words (ms)',()=>packed.flatMap(decodeCompactBatch).map(decodeCompactSegment));
