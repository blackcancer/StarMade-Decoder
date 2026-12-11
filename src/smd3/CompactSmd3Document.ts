/** @fileoverview Compact SMD3 region editor preserving untouched sectors verbatim. */
import os from 'node:os';
import { DecodeError, boundedInteger } from '../core/DecodeError.js';
import { BLOCK_COUNT, DATA_AVAILABLE, DATA_EMPTY, HEADER_SIZE, HEADER_SLOT_COUNT,
  SEGMENT_SECTOR, decodeSmd3RecordWords } from './Smd3Parser.js';
import type { Smd3ParseOptions } from './Smd3Parser.js';
import { encodeLz4Block } from './Lz4Block.js';
import type { Smd3Lz4Codec } from './NativeLz4.js';

/** One detached compact segment and its original region slot. */
export type CompactSmd3Segment = ReturnType<typeof decodeSmd3RecordWords> & { readonly slot: number };
/** Strict reader settings and optional native batch codec. */
export interface CompactSmd3Options extends Omit<Smd3ParseOptions, 'mode'> {
  codec?: Smd3Lz4Codec;
  batchSize?: number;
}
/** A slot and its exact original byte range. */
interface RecordInfo { slot: number; offset: number; record: Buffer; }
/** A complete segment holds 32,768 four-byte words. */
const WORD_BYTES = BLOCK_COUNT * 4;

/** Encodes native-order numeric words in the format's fixed little-endian order. */
function littleEndian(words: Uint32Array): Buffer {
  const bytes = Buffer.from(new Uint8Array(words.buffer, words.byteOffset, WORD_BYTES));
  return os.endianness() === 'LE' ? bytes : bytes.swap32();
}

/** Processes bounded batches without splitting individual records. */
function* batches<T>(items: readonly T[], size: number): Generator<T[]> {
  for (let start = 0; start < items.length; start += size) yield items.slice(start, start + size);
}

/** Edits existing SMD3 cells without materializing BlockData arrays. */
export class CompactSmd3Document {
  private readonly original: Buffer;
  private readonly entries = new Map<number, { info: RecordInfo; segment: CompactSmd3Segment }>();
  private readonly edits = new Map<number, Buffer>();
  private readonly batchSize: number;
  private readonly maxBytes: number;
  private readonly codec?: Smd3Lz4Codec;
  private encodedRevision?: Buffer;

  /** Strictly decodes a bounded region, using native batches for ordinary v7 LZ4 records when selected. */
  constructor(input: Uint8Array, options: CompactSmd3Options = {}) {
    this.batchSize = boundedInteger(options.batchSize ?? 32, 'batchSize', 64);
    if (!this.batchSize) throw new DecodeError('E_RANGE', 'batchSize must be positive');
    this.maxBytes = boundedInteger(options.maxInputBytes ?? 256 * 1024 * 1024, 'maxInputBytes');
    const maxBlocks = boundedInteger(options.maxBlocks ?? 16 * 1024 * 1024, 'maxBlocks');
    this.codec = options.codec;
    if (input.length > this.maxBytes) throw new DecodeError('E_LIMIT', 'Compact region input budget exceeded');
    if (input.length < HEADER_SIZE) throw new DecodeError('E_TRUNCATED', 'Truncated SMD3 header');
    this.original = Buffer.from(input);
    const records: RecordInfo[] = [], allocated = new Set<number>();
    for (let slot = 0; slot < HEADER_SLOT_COUNT; slot++) {
      const sector = this.original.readInt16BE(4 + slot * 4);
      const length = this.original.readUInt16BE(6 + slot * 4);
      if (sector < 0 || (sector > 0 && allocated.has(sector))) throw new DecodeError('E_FORMAT', 'Ambiguous SMD3 sector allocation');
      if (sector > 0) allocated.add(sector);
      if (!sector || !length) continue;
      if (length < 22 || length > SEGMENT_SECTOR) throw new DecodeError('E_FORMAT', 'Invalid SMD3 record size');
      const offset = HEADER_SIZE + (sector - 1) * SEGMENT_SECTOR;
      if (offset + length > input.length) throw new DecodeError('E_TRUNCATED', 'Truncated SMD3 segment');
      if ((records.length + 1) * BLOCK_COUNT > maxBlocks) throw new DecodeError('E_LIMIT', 'Compact region block budget exceeded');
      records.push({ slot, offset, record: this.original.subarray(offset, offset + length) });
    }
    for (const batch of batches(records, this.batchSize)) {
      const inflated = new Map<number, Buffer>();
      if (this.codec && !options.legacyV7ZlibBigEndian) {
        const native = batch.filter(({ record }) => record[0] === 7 && record[21] === DATA_AVAILABLE && record.length >= 26);
        if (native.length) {
          try {
            this.codec.decode(native.map(({record}) => record.subarray(26))).forEach((words, index) => {
              inflated.set(native[index].slot, words);
            });
          } catch (cause) { throw new DecodeError('E_FORMAT', 'Invalid native SMD3 LZ4 batch', { cause }); }
        }
      }
      for (const info of batch) {
        const decoded = decodeSmd3RecordWords(info.record, options, inflated.get(info.slot));
        this.entries.set(info.slot, { info, segment: { slot: info.slot, ...decoded } });
      }
    }
  }

  /** Returns a detached segment, reflecting any staged word replacement. */
  segment(slot: number): CompactSmd3Segment {
    const { segment } = this.requireSlot(slot);
    const edit = this.edits.get(slot);
    if (!edit) return { ...segment, words: segment.words.slice() };
    const words = new Uint32Array(BLOCK_COUNT);
    let blockCount = 0;
    for (let index = 0; index < words.length; index++) {
      const word = edit.readUInt32LE(index * 4);
      words[index] = word;
      blockCount += Number((word & 0x1fff) !== 0);
    }
    return { ...segment, version: 7, words, blockCount };
  }

  /** Yields detached segments in region-table order. */
  *segments(): Generator<CompactSmd3Segment> {
    for (const slot of this.entries.keys()) yield this.segment(slot);
  }

  /** Stages a detached replacement; restoring the original words cancels the edit. */
  replaceWords(slot: number, words: Uint32Array): void {
    const { segment } = this.requireSlot(slot);
    if (!(words instanceof Uint32Array) || words.length !== BLOCK_COUNT) throw new DecodeError('E_RANGE', 'Expected 32768 block words');
    this.encodedRevision = undefined;
    if (words.every((word, index) => word === segment.words[index])) this.edits.delete(slot);
    else this.edits.set(slot, littleEndian(words));
  }

  /** Publishes only changed records, using v7 LZ4 and retaining every untouched byte. */
  toBuffer(): Buffer {
    if (!this.edits.size) return Buffer.from(this.original);
    if (this.encodedRevision) return Buffer.from(this.encodedRevision);
    let length = this.original.length;
    const updates: { info: RecordInfo; record: Buffer }[] = [];
    for (const batch of batches([...this.edits], this.batchSize)) {
      const nonempty = batch.filter(([, words]) => words.some(Boolean));
      const input = nonempty.map(([, words]) => words);
      const compressed = this.codec ? this.codec.encode(input) : input.map(encodeLz4Block);
      const payloads = new Map(nonempty.map(([slot], index) => [slot, compressed[index]]));
      for (const [slot] of batch) {
        const { info } = this.requireSlot(slot);
        const payload = payloads.get(slot);
        const size = payload ? 26 + payload.length : 22;
        if (size > SEGMENT_SECTOR) throw new DecodeError('E_LIMIT', 'Compressed compact segment does not fit its sector');
        const record = Buffer.alloc(size);
        info.record.copy(record, 0, 0, 22);
        record[0] = 7;
        record[21] = payload ? DATA_AVAILABLE : DATA_EMPTY;
        if (payload) {
          record.writeInt32BE(22, 22);
          payload.copy(record, 26);
        }
        length = Math.max(length, info.offset + size);
        if (length > this.maxBytes) throw new DecodeError('E_LIMIT', 'Compact region output budget exceeded');
        updates.push({ info, record });
      }
    }
    const output = Buffer.alloc(length);
    this.original.copy(output);
    for (const { info, record } of updates) {
      output.writeUInt16BE(record.length, 6 + info.slot * 4);
      record.copy(output, info.offset);
    }
    if (!this.codec) {
      // Only the built-in encoder is guaranteed deterministic across calls.
      this.encodedRevision = output;
      return Buffer.from(output);
    }
    return output;
  }

  /** Rejects edits that refer to unused or absent cells. */
  private requireSlot(slot: number): { info: RecordInfo; segment: CompactSmd3Segment } {
    const entry = this.entries.get(slot);
    if (!entry) throw new DecodeError('E_RANGE', 'Unknown compact SMD3 slot');
    return entry;
  }
}
