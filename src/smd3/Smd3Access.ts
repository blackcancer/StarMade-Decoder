/** @fileoverview Bounded random access to individual SMD3 slots from caller-provided sources. */
import { boundedInteger, DecodeError } from '../core/DecodeError.js';
import { BLOCK_COUNT, HEADER_SIZE, HEADER_SLOT_COUNT, OFFSET_SHIFT, SEGMENT_SECTOR, decodeSmd3RecordWords } from './Smd3Parser.js';
import type { Smd3StreamOptions, Smd3StreamSegment } from './Smd3Stream.js';

/** Stable, immutable revision addressable by byte range for the duration of a read. */
export interface RandomAccessSource {
  /** Length in bytes of the fixed revision represented by this source. */
  readonly size: number;
  /**
   * Returns exactly the requested bytes or rejects. Requests never exceed size.
   * @param offset - File-relative byte offset.
   * @param length - Requested byte count.
   * @param signal - Optional cancellation signal, forwarded to the adapter.
   */
  readAt(offset: number, length: number, signal?: AbortSignal): Promise<Uint8Array>;
}

/** Checks cancellation and exact range length at the adapter boundary. */
export async function readSmd3Range(source: RandomAccessSource, offset: number, length: number,
  signal?: AbortSignal): Promise<Buffer> {
  signal?.throwIfAborted();
  const bytes = await source.readAt(offset, length, signal);
  signal?.throwIfAborted();
  if (bytes.byteLength !== length) throw new DecodeError('E_TRUNCATED', 'Incomplete range returned by SMD3 source', { offset, format: 'smd3' });
  return Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
}

/**
 * Opens only the table and selected record.
 * @param source - Adapter for one fixed region revision.
 * @param slot - Zero-based slot in the 4,096-entry region table.
 * @param options - Resource limits, record options and cancellation signal.
 * @returns A compact segment with detached block words, or null for an empty slot.
 * @throws {Error} On cancellation, an incomplete adapter read, invalid data or exceeded limits.
 */
export async function readSmd3SegmentAt(source: RandomAccessSource, slot: number,
  options: Smd3StreamOptions = {}): Promise<Smd3StreamSegment | null> {
  boundedInteger(slot, 'slot', HEADER_SLOT_COUNT - 1);
  const size = boundedInteger(source.size, 'source size');
  const maximum = boundedInteger(options.maxInputBytes ?? 256 * 1024 * 1024, 'maxInputBytes');
  if (size > maximum) throw new DecodeError('E_LIMIT', 'SMD3 input byte budget exceeded');
  if (size < HEADER_SIZE) throw new DecodeError('E_TRUNCATED', 'Truncated SMD3 region header');
  const flags = await readSmd3Range(source, 0, HEADER_SIZE, options.signal);
  const entry = 4 + slot * 4;
  const sector = flags.readInt16BE(entry);
  const length = flags.readUInt16BE(entry + 2);
  if (sector === 0 || length === 0) return null;
  if (sector < 1 || length < 22 || length > SEGMENT_SECTOR) {
    throw new DecodeError('E_FORMAT', 'Invalid SMD3 slot', { offset: entry, format: 'smd3', version: flags[0] });
  }
  for (let index = 4; index < HEADER_SIZE; index += 4) {
    if (index !== entry && flags.readInt16BE(index) === sector && flags.readUInt16BE(index + 2) !== 0) {
      throw new DecodeError('E_FORMAT', 'Duplicate SMD3 sector', { offset: index, format: 'smd3', version: flags[0] });
    }
  }
  if (boundedInteger(options.maxBlocks ?? BLOCK_COUNT, 'maxBlocks') < BLOCK_COUNT ||
      boundedInteger(options.maxSegments ?? 1, 'maxSegments', HEADER_SLOT_COUNT) === 0) {
    throw new DecodeError('E_LIMIT', 'SMD3 segment/block budget exceeded');
  }
  const offset = HEADER_SIZE + (sector - OFFSET_SHIFT) * SEGMENT_SECTOR;
  if (offset + length > size) throw new DecodeError('E_TRUNCATED', 'Truncated SMD3 segment', { offset, format: 'smd3' });
  const record = await readSmd3Range(source, offset, length, options.signal);
  return { kind: 'segment', slot, headerVersion: flags[0], ...decodeSmd3RecordWords(record, options) };
}
