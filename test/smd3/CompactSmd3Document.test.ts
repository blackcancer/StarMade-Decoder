/** @fileoverview Compact editing, sector preservation and codec-batch contracts. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { CompactSmd3Document, type CompactSmd3Options } from '../../src/smd3/CompactSmd3Document.js';
import { HEADER_SIZE, SEGMENT_SECTOR, BLOCK_COUNT, parseSmd3 } from '../../src/smd3/Smd3Parser.js';
import { emptySegment, emptySmd3File, setBlock, writeSmd3 } from '../../src/smd3/Smd3Writer.js';
import { encodeLz4Block, decodeLz4Block } from '../../src/smd3/Lz4Block.js';
import { loadNativeSmd3Lz4 } from '../../src/smd3/NativeLz4.js';

const sample = () => {
  const segments = [emptySegment(), emptySegment(32)];
  for (const segment of segments) setBlock(segment, 0, 0, 0, {type: 5, hp: 100, active: true, orientation: 0});
  return writeSmd3({...emptySmd3File(), segments});
};
const portable = { encode: (input: readonly Buffer[]) => input.map(encodeLz4Block),
  decode: (input: readonly Buffer[]) => input.map(bytes => decodeLz4Block(bytes, BLOCK_COUNT * 4)) };
const cell = 8 + 8 * 16 + 8 * 256;

describe('CompactSmd3Document', () => {
  for (const codec of [undefined, portable]) it('preserves untouched sectors, padding, table and exact reverts', () => {
    const bytes = Buffer.concat([sample(), Buffer.from('trailer')]);
    const original = Buffer.from(bytes);
    const doc = new CompactSmd3Document(bytes, { codec, batchSize: 1 });
    assert.deepEqual([...doc.segments()].map(segment => segment.slot), [cell, cell + 1]);
    bytes.fill(0);
    assert.deepEqual(doc.toBuffer(), original);
    const words = doc.segment(cell).words;
    const old = words[0];
    words[0] = 0xfe000015;
    doc.replaceWords(cell, words);
    assert.equal(doc.segment(cell).words[0], 0xfe000015);
    assert.equal(doc.segment(cell).blockCount, 1);
    words[0] = old;
    const edited = doc.toBuffer();
    const detached = doc.toBuffer();
    assert.deepEqual(detached, edited);
    detached.fill(0);
    assert.deepEqual(doc.toBuffer(), edited);
    assert.deepEqual(edited.subarray(HEADER_SIZE + SEGMENT_SECTOR), original.subarray(HEADER_SIZE + SEGMENT_SECTOR));
    assert.equal(parseSmd3(edited).segments[0].blocks[0].type, 21);
    doc.replaceWords(cell, new Uint32Array(BLOCK_COUNT));
    assert.equal(parseSmd3(doc.toBuffer()).segments[0].blockCount, 0);
    doc.replaceWords(cell, words);
    assert.deepEqual(doc.toBuffer(), original);
    assert.throws(() => doc.segment(0), /Unknown/);
    assert.throws(() => doc.replaceWords(cell, new Uint32Array(2)), /32768/);
  });

  it('validates input sizing, allocation and output budgets', () => {
    const bytes = sample();
    const rejected: CompactSmd3Options[] = [{batchSize:0}, {maxInputBytes:0}, {maxBlocks:0}];
    for (const opts of rejected) assert.throws(() => new CompactSmd3Document(bytes, opts));
    assert.throws(() => new CompactSmd3Document(Buffer.alloc(2)), /header/);
    const malformed = Buffer.from(bytes);
    malformed.writeInt16BE(1, 4 + (cell + 1)*4);
    assert.throws(() => new CompactSmd3Document(malformed), /Ambiguous/);
    malformed.writeInt16BE(2, 4 + (cell + 1)*4);
    malformed.writeUInt16BE(21, 6 + cell*4);
    assert.throws(() => new CompactSmd3Document(malformed), /record size/);
    assert.throws(() => new CompactSmd3Document(bytes.subarray(0, HEADER_SIZE)), /Truncated SMD3 segment/);
    const end = HEADER_SIZE + SEGMENT_SECTOR + bytes.readUInt16BE(6 + (cell + 1)*4);
    const truncated = bytes.subarray(0, end);
    const doc = new CompactSmd3Document(truncated, {maxInputBytes:end, codec:{...portable, encode: input => input.map(() => Buffer.alloc(8000))}});
    const words = doc.segment(cell + 1).words;
    words[0] = 42;
    doc.replaceWords(cell + 1, words);
    assert.throws(() => doc.toBuffer(), /output budget/);
    const oversized = new CompactSmd3Document(bytes, {codec:{...portable, encode: input => input.map(() => Buffer.alloc(SEGMENT_SECTOR))}});
    oversized.replaceWords(cell, words);
    assert.throws(() => oversized.toBuffer(), /sector/);
  });

  it('uses the JS parser for special records and reports native failures', () => {
    const bytes = sample();
    const broken = { ...portable, decode: () => { throw Error('bad'); } };
    assert.throws(() => new CompactSmd3Document(bytes, {codec:broken}), /Invalid native/);
    assert.throws(() => new CompactSmd3Document(bytes, {codec:broken, legacyV7ZlibBigEndian:true}));
    bytes[HEADER_SIZE + 21] = 2;
    bytes[HEADER_SIZE + SEGMENT_SECTOR + 21] = 2;
    assert.equal(new CompactSmd3Document(bytes, {codec:broken}).segment(cell).blockCount, 0);
  });

  it('selects either the default or an explicit local addon', () => {
    assert.throws(() => loadNativeSmd3Lz4('/non-existent-decoder-addon.node'), {code:'MODULE_NOT_FOUND'});
    const filename = path.resolve('dist/native/smd3-lz4.node');
    if (!fs.existsSync(filename)) {
      assert.throws(() => loadNativeSmd3Lz4(), {code:'MODULE_NOT_FOUND'});
      return;
    }
    assert.throws(() => loadNativeSmd3Lz4(), {code:'MODULE_NOT_FOUND'});
    const codec = loadNativeSmd3Lz4(filename);
    const bytes = sample();
    const doc = new CompactSmd3Document(bytes, {codec});
    assert.deepEqual(doc.toBuffer(), bytes);
    const words = doc.segment(cell).words;
    words[400] = 0xf0000012;
    doc.replaceWords(cell, words);
    const edited = new CompactSmd3Document(doc.toBuffer(), {codec});
    assert.deepEqual(edited.segment(cell).words, words);
    assert.throws(() => codec.decode([Buffer.from([1])]), /Invalid LZ4/);
  });
});

import os from 'node:os';

describe('Compact SMD3 endian portability', () => {
  it('uses numeric decoding when the host representation is big-endian', () => {
    const bytes = sample();
    const baseline = new CompactSmd3Document(bytes);
    const endian = os.endianness;
    try {
      os.endianness = () => 'BE';
      const doc = new CompactSmd3Document(bytes, {codec:portable});
      assert.deepEqual(doc.segment(cell),baseline.segment(cell));
      const words = new Uint32Array(BLOCK_COUNT);
      Buffer.from(words.buffer).writeUInt32BE(42);
      doc.replaceWords(cell, words);
      assert.equal(parseSmd3(doc.toBuffer()).segments[0].blocks[0].type,42);
    } finally { os.endianness = endian; }
  });
});
