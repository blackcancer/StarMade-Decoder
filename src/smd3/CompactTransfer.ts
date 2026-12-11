/** @fileoverview Bounded independent gzip batches for compact SMD3 transport. */
import { gzipSync, gunzipSync } from 'node:zlib';
import os from 'node:os';
import { DecodeError, boundedInteger } from '../core/DecodeError.js';

/** Largest individual transport frame. */
const MAX_FRAME = 2 * 1024 * 1024;
/** Maximum frames per gzip unit. */
const MAX_BATCH = 8;
/** Total uncompressed bytes including frame lengths. */
const MAX_RAW = MAX_BATCH * (MAX_FRAME + 4);
/** Versioned wire signature. */
const MAGIC = Buffer.from('SMC1');

/** Encodes up to eight opaque binary frames, keeping metadata and payload bytes exact. */
export function encodeCompactBatch(frames: readonly Uint8Array[]): Buffer {
  if (frames.length < 1 || frames.length > MAX_BATCH) throw new DecodeError('E_LIMIT', 'Invalid compact batch frame count');
  const parts: Buffer[] = [];
  for (const frame of frames) {
    if (frame.byteLength > MAX_FRAME) throw new DecodeError('E_LIMIT', 'Compact frame exceeds 2 MiB');
    const prefix = Buffer.alloc(4);
    prefix.writeUInt32LE(frame.byteLength);
    parts.push(prefix, Buffer.from(frame.buffer, frame.byteOffset, frame.byteLength));
  }
  const raw = Buffer.concat(parts);
  const header = Buffer.alloc(13);
  MAGIC.copy(header);
  header[4] = frames.length;
  header.writeUInt32LE(raw.length, 5);
  const compressed = gzipSync(raw, { level: 1 });
  header.writeUInt32LE(compressed.length, 9);
  return Buffer.concat([header, compressed]);
}

/** Checks one complete batch and returns detached views of its exact original frames. */
export function decodeCompactBatch(input: Uint8Array): Buffer[] {
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  if (bytes.length < 13 || !bytes.subarray(0, 4).equals(MAGIC)) throw new DecodeError('E_FORMAT', 'Invalid compact batch header');
  const count = bytes[4], size = bytes.readUInt32LE(5), compressed = bytes.readUInt32LE(9);
  if (count < 1 || count > MAX_BATCH || size < count * 4 || size > MAX_RAW ||
      compressed > MAX_RAW + 65536 || compressed !== bytes.length - 13) {
    throw new DecodeError('E_LIMIT', 'Invalid compact batch bounds');
  }
  let raw: Buffer;
  try { raw = gunzipSync(bytes.subarray(13), { maxOutputLength: size }); }
  catch (cause) { throw new DecodeError('E_FORMAT', 'Invalid compact gzip payload', { cause }); }
  if (raw.length !== size) throw new DecodeError('E_FORMAT', 'Compact decoded length mismatch');
  const frames: Buffer[] = [];
  let offset = 0;
  for (let index = 0; index < count; index++) {
    if (offset + 4 > raw.length) throw new DecodeError('E_TRUNCATED', 'Truncated compact frame header');
    const length = raw.readUInt32LE(offset);
    offset += 4;
    if (length > MAX_FRAME || offset + length > raw.length) throw new DecodeError('E_FORMAT', 'Invalid compact frame length');
    frames.push(raw.subarray(offset, offset + length));
    offset += length;
  }
  if (offset !== size) throw new DecodeError('E_FORMAT', 'Trailing compact frame bytes');
  return frames;
}

/** Groups an async stream into bounded gzip messages with backpressure and cancellation. */
export async function* streamCompactBatches(source: AsyncIterable<Uint8Array>, signal?: AbortSignal): AsyncGenerator<Buffer> {
  signal?.throwIfAborted();
  let batch: Uint8Array[] = [];
  for await (const frame of source) {
    signal?.throwIfAborted();
    if (frame.byteLength > MAX_FRAME) throw new DecodeError('E_LIMIT', 'Compact frame exceeds 2 MiB');
    batch.push(Buffer.from(frame));
    if (batch.length === MAX_BATCH) {
      yield encodeCompactBatch(batch);
      batch = [];
      signal?.throwIfAborted();
    }
  }
  signal?.throwIfAborted();
  if (batch.length) yield encodeCompactBatch(batch);
}

/** A compact segment wire frame, independent of renderer objects. */
export interface CompactSegmentFrame {
  readonly slot: number;
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly version: number;
  readonly lastChanged: bigint;
  readonly words: Uint32Array;
}

/** Size of a compact segment prefix, including its original cell and timestamp. */
const SEGMENT_PREFIX = 23;

/** Encodes compact words directly with their segment identity and original metadata. */
export function encodeCompactSegment(segment: CompactSegmentFrame): Buffer {
  if (!(segment.words instanceof Uint32Array) || segment.words.length !== 32768) {
    throw new DecodeError('E_RANGE', 'Expected 32768 compact segment words');
  }
  const out = Buffer.allocUnsafe(SEGMENT_PREFIX + 131072);
  out.writeUInt16LE(boundedInteger(segment.slot, 'segment slot', 4095), 0);
  out.writeUInt8(boundedInteger(segment.version, 'segment version', 255), 2);
  out.writeInt32LE(int32(segment.x), 3); out.writeInt32LE(int32(segment.y), 7); out.writeInt32LE(int32(segment.z), 11);
  out.writeBigInt64LE(segment.lastChanged, 15);
  copyWordsToLE(segment.words, out, SEGMENT_PREFIX);
  return out;
}

/** Parses a complete segment frame and returns detached compact numeric words. */
export function decodeCompactSegment(input: Uint8Array): CompactSegmentFrame {
  if (input.length !== SEGMENT_PREFIX + 131072) throw new DecodeError('E_FORMAT', 'Invalid compact segment length');
  const bytes = Buffer.from(input.buffer, input.byteOffset, input.byteLength);
  const slot = boundedInteger(bytes.readUInt16LE(0), 'segment slot', 4095);
  const words = new Uint32Array(32768);
  const target = Buffer.from(words.buffer);
  bytes.copy(target, 0, SEGMENT_PREFIX);
  if (os.endianness() === 'BE') target.swap32();
  return { slot, version: bytes[2], x: bytes.readInt32LE(3), y: bytes.readInt32LE(7),
    z: bytes.readInt32LE(11), lastChanged: bytes.readBigInt64LE(15), words };
}

/** Copies a word array into a little-endian wire destination without mutating the source. */
function copyWordsToLE(words: Uint32Array, out: Buffer, offset: number): void {
  Buffer.from(words.buffer, words.byteOffset, words.byteLength).copy(out, offset);
  if (os.endianness() === 'BE') out.subarray(offset).swap32();
}

/** Validates coordinates before Buffer can coerce fractional or invalid values. */
function int32(value: number): number {
  if (!Number.isInteger(value) || value < -0x80000000 || value > 0x7fffffff) {
    throw new DecodeError('E_RANGE', 'Compact coordinate must fit int32');
  }
  return value;
}
