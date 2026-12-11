/** @fileoverview Compact transport round trips, validation and backpressure. */
import assert from 'node:assert/strict';
import { gzipSync } from 'node:zlib';
import { decodeCompactBatch, encodeCompactBatch, streamCompactBatches } from '../../src/smd3/CompactTransfer.js';

function wire(count: number, raw: Buffer, size = raw.length): Buffer {
  const header = Buffer.alloc(13);
  header.write('SMC1'); header[4] = count;
  header.writeUInt32LE(size, 5);
  const gzip = gzipSync(raw);
  header.writeUInt32LE(gzip.length, 9);
  return Buffer.concat([header, gzip]);
}
const frames = [Buffer.from('metadata'), Buffer.alloc(0), Buffer.alloc(131072, 7)];
async function* source(list: Buffer[]) { yield* list; }

describe('CompactTransfer', () => {
  it('round-trips exact bytes from arbitrary typed-array offsets', () => {
    const encoded = encodeCompactBatch(frames);
    const raw = Buffer.concat(frames.flatMap(frame => {
      const length = Buffer.alloc(4);
      length.writeUInt32LE(frame.length);
      return [length, frame];
    }));
    // Retain the codec settings and the exact existing SMC1 wire representation.
    const compressed = gzipSync(raw, { level: 1 });
    const header = wire(frames.length, raw).subarray(0, 13);
    header.writeUInt32LE(compressed.length, 9);
    assert.deepEqual(encoded, Buffer.concat([header, compressed]));
    const padded = Buffer.concat([Buffer.alloc(7), encoded, Buffer.alloc(2)]);
    assert.deepEqual(decodeCompactBatch(padded.subarray(7, -2)), frames);
    assert.ok(encoded.length < 1500);
    assert.throws(() => encodeCompactBatch([]), /count/);
    assert.throws(() => encodeCompactBatch(Array(9).fill(frames[0])), /count/);
    assert.throws(() => encodeCompactBatch([Buffer.alloc(2097153)]), /2 MiB/);
  });

  it('rejects invalid headers, bounds, compressed content and framing', () => {
    const valid = encodeCompactBatch(frames);
    for (const bytes of [Buffer.alloc(3), Buffer.alloc(20), valid.subarray(0,-1),
      wire(0, Buffer.alloc(4)), wire(9, Buffer.alloc(36)), wire(1, Buffer.alloc(2)),
      wire(1, Buffer.alloc(4), 18000000), wire(1, Buffer.alloc(4), 5),
      wire(2, Buffer.from([4,0,0,0,0,0,0,0])), wire(1, Buffer.from([9,0,0,0])),
      wire(1, Buffer.from([1,0,32,0])), wire(1, Buffer.alloc(5))]) assert.throws(() => decodeCompactBatch(bytes));
    const crc = Buffer.from(valid); crc[crc.length - 8] ^= 1;
    assert.throws(() => decodeCompactBatch(crc), /gzip/);
    const huge = Buffer.alloc(17*1024*1024); valid.copy(huge,0,0,13); huge.writeUInt32LE(huge.length-13,9);
    assert.throws(() => decodeCompactBatch(huge), /bounds/);
  });

  it('batches with backpressure, no trailing empty chunk and cancellation', async () => {
    let read = 0;
    const input = async function* () { for (let index = 0; index < 9; index++) { read++; yield frames[0]; } };
    const iter = streamCompactBatches(input());
    assert.equal(decodeCompactBatch((await iter.next()).value!).length, 8);
    assert.equal(read,8);
    assert.equal(decodeCompactBatch((await iter.next()).value!).length,1);
    assert.equal((await iter.next()).done,true);
    assert.equal((await streamCompactBatches(source([])).next()).done,true);
    await assert.rejects(streamCompactBatches(source([Buffer.alloc(2097153)])).next(), /2 MiB/);
    const controller = new AbortController();
    const stopped = streamCompactBatches(input(), controller.signal);
    await stopped.next(); controller.abort();
    await assert.rejects(stopped.next(), {name:'AbortError'});
    await assert.rejects(streamCompactBatches(source(frames), controller.signal).next(), {name:'AbortError'});
    const closing = new AbortController();
    const closingSource = async function* () { closing.abort(); };
    await assert.rejects(streamCompactBatches(closingSource(), closing.signal).next(), {name:'AbortError'});
    const receiving = new AbortController();
    const receivingSource = async function* () { receiving.abort(); yield frames[0]; };
    await assert.rejects(streamCompactBatches(receivingSource(), receiving.signal).next(), {name:'AbortError'});
  });
});

import os from 'node:os';
import { encodeCompactSegment, decodeCompactSegment } from '../../src/smd3/CompactTransfer.js';

describe('Compact segment frames', () => {
  it('preserves metadata, word bits and the signed int64 timestamp', () => {
    const words = new Uint32Array(32768);
    words[0] = 0xfedcba98;
    const input = {slot:4095, version:7, x:-32,y:0,z:64,lastChanged:-(1n << 63n),words};
    const frame = encodeCompactSegment(input);
    for (const x of [1.5, -2147483649, 2147483648]) assert.throws(() => encodeCompactSegment({...input,x}), /int32/);
    assert.equal(frame.readUInt32LE(23),words[0]);
    assert.deepEqual(decodeCompactSegment(decodeCompactBatch(encodeCompactBatch([frame]))[0]),input);
    assert.throws(() => decodeCompactSegment(frame.subarray(1)), /length/);
    assert.throws(() => encodeCompactSegment({...input,words:new Uint32Array(2)}), /32768/);
    const endian = os.endianness;
    try {
      os.endianness = () => 'BE';
      // Simulate the byte order of a big-endian typed array by swapping the host array.
      const swapped = new Uint32Array(words.length);
      Buffer.from(swapped.buffer).writeUInt32BE(words[0]);
      assert.deepEqual(encodeCompactSegment({...input,words:swapped}),frame);
      assert.deepEqual(decodeCompactSegment(frame).words,swapped);
    } finally { os.endianness = endian; }
  });
});
