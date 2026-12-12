/** @fileoverview Content-addressed SMD3 grids with independent RAM and disk limits. */
import { createHash, randomUUID } from 'node:crypto';
import { endianness } from 'node:os';
import { join } from 'node:path';
import { constants, promises as fs } from 'node:fs';
import { boundedInteger } from '../core/DecodeError.js';
import { BLOCK_COUNT, type decodeSmd3RecordWords } from './Smd3Parser.js';

/** Private cache directory with a single writer. Zero disables a tier. */
export interface SegmentCacheOptions {
  directory: string;
  memoryBytes: number;
  diskBytes: number;
}

/** One canonical word array plus block count and SHA-256 integrity field. */
const SIZE = BLOCK_COUNT * 4 + 36;
/** Versioned namespace including native typed-array byte order. */
const FORMAT = 'grid-1-' + endianness();
/** Compact record fields reconstructed directly from the validated source header. */
type Grid = ReturnType<typeof decodeSmd3RecordWords>;

/** Reusable cache. Each hit yields a new transferable array independent of cache storage. */
export class SegmentCache {
  private readonly memory = new Map<string, Grid>();
  private readonly disk = new Map<string, number>();
  private readonly ramSlots: number;
  private readonly diskLimit: number;
  private used = 0;
  private ready?: Promise<void>;
  private writes = Promise.resolve();
  private readonly directory: string;
  hits = 0;
  misses = 0;

  /** Budgets cover resident word bytes and on-disk file lengths respectively. */
  constructor(options: SegmentCacheOptions) {
    this.ramSlots = Math.floor(boundedInteger(options.memoryBytes, 'memoryBytes') / (SIZE - 36));
    this.diskLimit = boundedInteger(options.diskBytes, 'diskBytes');
    this.directory = options.directory;
  }

  /** Hashes every source byte, independently of filename, timestamp or sector padding. */
  key(record: Buffer, settings: string): string {
    return createHash('sha256').update(FORMAT).update(settings).update(record).digest('hex') + '.sgrid';
  }

  /** Removes oldest entries before committing a new file. */
  private async evict(required: number): Promise<void> {
    for (const [name, size] of this.disk) {
      if (this.used + required <= this.diskLimit) break;
      await fs.rm(join(this.directory, name), { force: true });
      this.disk.delete(name);
      this.used -= size;
    }
  }

  /** Indexes only regular SDK cache files, never following an entry symlink. */
  private async init(): Promise<void> {
    await fs.mkdir(this.directory, { recursive: true, mode: 0o700 });
    for (const name of await fs.readdir(this.directory)) {
      if (!/^[a-f0-9]{64}\.sgrid$/.test(name)) continue;
      const stat = await fs.lstat(join(this.directory, name));
      if (!stat.isFile()) continue;
      this.disk.set(name, stat.size);
      this.used += stat.size;
    }
    await this.evict(0);
  }

  /** Retains a private snapshot in access order. */
  private remember(key: string, value: Grid): void {
    if (!this.ramSlots) return;
    this.memory.delete(key);
    this.memory.set(key, { ...value, words: value.words.slice() });
    if (this.memory.size > this.ramSlots) this.memory.delete(this.memory.keys().next().value!);
  }

  /** Validates the exact size and keyed checksum before exposing any cached words. */
  async lookup(key: string, record: Buffer): Promise<Grid | undefined> {
    const item = this.memory.get(key);
    if (item) {
      this.memory.delete(key);
      this.memory.set(key, item);
      this.hits++;
      return { ...item, words: item.words.slice() };
    }
    if (this.diskLimit) {
      await (this.ready ??= this.init());
      if (this.disk.get(key) === SIZE) {
        const file = await fs
          .open(join(this.directory, key), constants.O_RDONLY | constants.O_NOFOLLOW)
          .catch(() => undefined);
        if (file) {
          const words = new Uint32Array(BLOCK_COUNT);
          const data = Buffer.from(words.buffer);
          const head = Buffer.alloc(36);
          const read = await file.readv([head, data]).finally(() => file.close());
          const digest = createHash('sha256').update(key).update(head.subarray(32)).update(data).digest();
          if (read.bytesRead === SIZE && digest.equals(head.subarray(0, 32))) {
            const value = {
              words,
              blockCount: head.readUInt32LE(32),
              version: record[0],
              lastChanged: record.readBigInt64BE(1),
              x: record.readInt32BE(9),
              y: record.readInt32BE(13),
              z: record.readInt32BE(17),
            };
            this.disk.delete(key);
            this.disk.set(key, SIZE);
            this.remember(key, value);
            this.hits++;
            return value;
          }
        }
      }
    }
    this.misses++;
    return undefined;
  }

  /** Persists a validated grid atomically before handing its buffer to a consumer. */
  async store(key: string, value: Grid): Promise<void> {
    if (!/^[a-f0-9]{64}\.sgrid$/.test(key)) throw new RangeError('Invalid cache key');
    this.remember(key, value);
    if (this.diskLimit < SIZE) return;
    const write = async () => {
      this.used -= this.disk.get(key) ?? 0;
      this.disk.delete(key);
      await this.evict(SIZE);
      const data = Buffer.from(value.words.buffer);
      const head = Buffer.alloc(36);
      head.writeUInt32LE(value.blockCount, 32);
      createHash('sha256').update(key).update(head.subarray(32)).update(data).digest().copy(head);
      const temp = join(this.directory, randomUUID() + '.tmp');
      try {
        await fs.writeFile(temp, Buffer.concat([head, data]), { flag: 'wx', mode: 0o600 });
        await fs.rename(temp, join(this.directory, key));
      } finally {
        await fs.rm(temp, { force: true });
      }
      this.disk.set(key, SIZE);
      this.used += SIZE;
    };
    this.writes = this.writes.then(write, write);
    await this.writes;
  }
}
