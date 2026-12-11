/** @fileoverview Qualifies the actual Node-API bridge and compares it with the portable codec. */
import assert from 'node:assert/strict';
import { loadNativeSmd3Lz4 } from '../dist/index.js';
import { decodeLz4Block, encodeLz4Block } from '../dist/smd3/Lz4Block.js';
const codec = loadNativeSmd3Lz4();
const words = Buffer.alloc(131072);
for (let index = 0; index < 32768; index++) words.writeUInt32LE((index % 19) * 317, index * 4);
const original = [words, Buffer.alloc(words.length, 255)];
assert.deepEqual(codec.decode(codec.encode(original)), original);
assert.deepEqual(codec.decode(original.map(encodeLz4Block)), original);
assert.deepEqual(codec.encode(original).map(block => decodeLz4Block(block, words.length)), original);
assert.deepEqual(codec.encode([]), []);
assert.throws(() => codec.encode(), /batch/);
assert.throws(() => codec.encode('bad'), /batch/);
assert.throws(() => codec.encode(Array(65).fill(words)), /batch/);
assert.throws(() => codec.encode([Buffer.alloc(10)]), /131072/);
assert.throws(() => codec.encode([{}]));
assert.throws(() => codec.decode([Buffer.alloc(0)]), /input size/);
assert.throws(() => codec.decode([Buffer.alloc(140000)]), /input size/);
const valid = codec.encode([words])[0];
for (const bad of [Buffer.from([0xf0]), Buffer.from([0xa0, 0]), Buffer.from([0, 0, 0]),
  Buffer.from([0x10, 5, 2, 0]), Buffer.from([0x10, 5]), valid.subarray(0, -1),
  Buffer.concat([valid, Buffer.from([0, 0, 0])])]) assert.throws(() => codec.decode([bad]), /Invalid LZ4/);
console.log('Native LZ4 batches match JS on both sides, with strict malformed input and size rejection.');
