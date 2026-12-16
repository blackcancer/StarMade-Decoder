/** @fileoverview Demand-driven, renderer-independent SMD3 scheduling and binary delivery. */
import { checkOrientations, orientationStyles } from './Smd3Orientation.js';
import { createTagFactories } from '../serializable/Factories.js';
import { constants, promises as fs } from 'node:fs';
import path from 'node:path';
import { boundedInteger, DecodeError } from '../core/DecodeError.js';
import { BlueprintReadContext } from './BlueprintReadContext.js';
import { inspectBlueprint } from './BlueprintManifest.js';
import { geometryContext, type BlueprintStreamEvent, type BlueprintStreamOptions } from './BlueprintStream.js';
import { BLOCK_COUNT, HEADER_SIZE, SEGMENT_SECTOR, decodeSmd3RecordWords } from './Smd3Parser.js';
import { readExact, streamDiagnostic } from './Smd3Stream.js';
import { spoolRegion } from './SmentStream.js';
import { ZipStreamIndex } from './ZipStreamIndex.js';
import { normalizeIcoSideNormals } from './IcoGeometry.js';
import type { GeometryPool } from './GeometryPool.js';
import type { SegmentCache } from './SegmentCache.js';

/** Entity-local grid address. Coordinates are absent for unconventional region filenames. */
export interface GeometryTarget {
  readonly entityPath: string;
  readonly regionPath: string;
  readonly slot?: number;
  readonly origin?: { x: number; y: number; z: number };
}

/** Larger finite scores run first. False discards remaining work for this address. */
export type GeometryPriority = (target: GeometryTarget) => number | false;

/** Mutable spatial policy. Replacing it reorders pending jobs and filters prefetched results. */
export class GeometrySelection {
  /** Creates an initial policy, defaulting to stable source order. */
  constructor(public priority: GeometryPriority = () => 0) {}
}

/** Independent budgets for source traversal, decoding and retained cache entries. */
export interface GeometryOptions extends Pick<
  BlueprintStreamOptions,
  | 'signal'
  | 'maxBlocks'
  | 'maxEntryBytes'
  | 'maxTotalBytes'
  | 'maxInputBytes'
  | 'maxEntries'
  | 'maxDepth'
  | 'maxEntities'
  | 'maxTagNodes'
  | 'maxMetadataBytes'
  | 'maxCentralDirectoryBytes'
  | 'tagFactories'
> {
  pool?: GeometryPool;
  cache?: SegmentCache;
  selection?: GeometrySelection;
  /** Bytes reserved for active record/word buffers, 512 KiB per lane. */
  workingBytes?: number;
  segmentOptions?: Pick<
    NonNullable<BlueprintStreamOptions['segmentOptions']>,
    'legacyV7ZlibBigEndian' | 'sideNormals' | 'v2Styles' | 'orientationContext' | 'strictOrientations' | 'onOrientationIssue'
  >;
  onProgress?: (progress: { segments: number; skipped: number; pending: number }) => void;
}

/** One source region with a stable resource address. */
interface Region extends GeometryTarget {
  filename: string;
}
/** Validated table entry. */
interface Job extends Region {
  regionOrigin: GeometryTarget['origin'];
  slot: number;
  offset: number;
  length: number;
  headerVersion: number;
  read: (offset: number, length: number) => Promise<Buffer>;
}

/** Computes an address from the shifted table, leaving stored coordinates authoritative on output. */
function target(entityPath: string, regionPath: string): GeometryTarget {
  const match = /(?:^|\.)(-?\d+)\.(-?\d+)\.(-?\d+)\.smd3$/.exec(regionPath);
  const [x, y, z] = match ? match.slice(1).map((n) => Number(n) * 512 - 256) : [];
  return { entityPath, regionPath, origin: match ? { x, y, z } : undefined };
}

/** Ranks once per policy change. Stable sorting preserves traversal order for ties. */
function rank<T extends GeometryTarget>(items: T[], priority: GeometryPriority): T[] {
  return items
    .map((item) => ({ item, score: priority(item) }))
    .filter(({ score }) => {
      if (score === false) return false;
      if (!Number.isFinite(score)) throw new DecodeError('E_RANGE', 'Non-finite geometry priority');
      return true;
    })
    .sort((a, b) => Number(b.score) - Number(a.score))
    .map(({ item }) => item);
}

/** Opens only the selected region table. Payloads are read on demand against the same revision. */
async function indexRegion(
  region: Region,
  context: BlueprintReadContext,
  jobs: Job[],
  zip?: ZipStreamIndex,
  signal?: AbortSignal,
  temporary?: string[],
): Promise<void> {
  let filename = region.filename;
  if (zip) {
    const entry = zip.get(region.regionPath);
    if (!entry) throw new DecodeError('E_CONFLICT', 'Archive member disappeared');
    context.chargeBytes(entry.size);
    filename = await spoolRegion(zip, entry, signal);
    temporary!.push(path.dirname(filename));
  }
  const stat = await fs.lstat(filename, { bigint: true });
  if (!stat.isFile() || (await fs.realpath(filename)) !== filename)
    throw new DecodeError('E_FORMAT', 'Unsafe region path');
  if (!zip) context.chargeBytes(Number(stat.size));
  if (stat.size > context.maxInputBytes) throw new DecodeError('E_LIMIT', 'Region input exceeds byte limit');
  if (stat.size < HEADER_SIZE) throw new DecodeError('E_TRUNCATED', 'Incomplete region table');
  const read = async (offset: number, length: number) => {
    const file = await fs.open(filename, constants.O_RDONLY | constants.O_NOFOLLOW);
    try {
      const bytes = await readExact(file, offset, length);
      const after = await file.stat({ bigint: true });
      if (after.ino !== stat.ino || after.dev !== stat.dev || after.ctimeNs !== stat.ctimeNs) {
        throw new DecodeError('E_CONFLICT', 'Region changed during load');
      }
      return bytes;
    } finally {
      await file.close();
    }
  };
  const header = await read(0, HEADER_SIZE);
  const sectors = new Set<number>();
  for (let i = 4; i < HEADER_SIZE; i += 4) {
    const sector = header.readInt16BE(i),
      length = header.readUInt16BE(i + 2);
    if (!sector || !length) continue;
    const offset = HEADER_SIZE + (sector - 1) * SEGMENT_SECTOR;
    if (
      sector < 1 ||
      sectors.has(sector) ||
      length < 22 ||
      length > SEGMENT_SECTOR ||
      offset + length > stat.size
    ) {
      throw new DecodeError('E_FORMAT', 'Invalid SMD3 table', { offset: i, path: region.regionPath });
    }
    sectors.add(sector);
    if ((jobs.length + 1) * BLOCK_COUNT > context.maxBlocks)
      throw new DecodeError('E_LIMIT', 'Geometry grid budget exceeded');
    const slot = i / 4 - 1,
      origin = region.origin;
    jobs.push({
      ...region,
      regionOrigin: origin,
      slot,
      offset,
      length,
      read,
      headerVersion: header[0],
      origin: origin && {
        x: origin.x + (slot & 15) * 32,
        y: origin.y + ((slot >> 4) & 15) * 32,
        z: origin.z + (slot >> 8) * 32,
      },
    });
  }
}

/** Streams all metadata before ordered geometry. Partial selections never claim full completion. */
export async function* streamGeometry(
  source: string,
  options: GeometryOptions = {},
): AsyncGenerator<BlueprintStreamEvent> {
  const { signal, pool, cache, selection = new GeometrySelection() } = options;
  const temporary: string[] = [];
  let zip: ZipStreamIndex | undefined;
  let entities = 0,
    segments = 0,
    skipped = 0,
    acquired = false;
  try {
    signal?.throwIfAborted();
    const lanes = Math.min(
      pool?.size ?? 1,
      Math.floor(boundedInteger(options.workingBytes ?? 8388608, 'workingBytes') / 524288),
    );
    if (!lanes) throw new DecodeError('E_LIMIT', 'Insufficient geometry working memory');
    pool?.acquire();
    acquired = !!pool;
    const normals = options.segmentOptions?.sideNormals;
    const decode = {
      sideNormals: normals && normalizeIcoSideNormals(normals),
      legacyV7ZlibBigEndian: options.segmentOptions?.legacyV7ZlibBigEndian === true,
    };
    const settings = JSON.stringify(decode);
    const policyOptions = { ...options.segmentOptions };
    const v2Styles = orientationStyles(policyOptions)?.slice(0, 2048);
    policyOptions.v2Styles = v2Styles;
    const legacy = { ...decode, v2Styles };
    const legacySettings = settings + ':v2:' + Buffer.from(v2Styles ?? []).toString('base64');
    const filename = path.resolve(source);
    const archive = /\.sment$/i.test(filename);
    const context = new BlueprintReadContext({
      ...options,
      tagFactories: createTagFactories(options.tagFactories),
      maxEntryBytes: options.maxEntryBytes ?? (archive ? 33554432 : 134217728),
    });
    const regions: Region[] = [];
    if (/\.smd3$/i.test(filename)) {
      regions.push({ ...target('', path.basename(filename)), filename });
    } else {
      const manifest = await inspectBlueprint(filename, { ...options, [geometryContext]: context });
      if (manifest.end.status !== 'complete') {
        yield manifest.end;
        return;
      }
      for (const entity of manifest.entities) {
        signal?.throwIfAborted();
        for (const resource of entity.resources!) {
          if (!resource.startsWith(entity.path + '/DATA/')) continue;
          if (/\.smd[0-2]$/.test(resource))
            throw new DecodeError('E_UNSUPPORTED', 'Legacy geometry requires migration');
          if (resource.endsWith('.smd3'))
            regions.push({
              ...target(entity.path, resource),
              filename: path.join(filename, ...resource.split('/').slice(1)),
            });
        }
        entities++;
        yield { ...entity, resources: entity.resources!.filter((name) => !name.endsWith('/')) };
      }
      if (archive) zip = await ZipStreamIndex.open(filename, options);
    }
    let policy = selection.priority;
    const selected = rank(regions, policy);
    skipped += regions.length - selected.length;
    const jobs: Job[] = [];
    for (const region of selected) {
      signal?.throwIfAborted();
      if (selection.priority(region) === false) {
        skipped++;
        continue;
      }
      await indexRegion(region, context, jobs, zip, signal, temporary);
    }
    const load = async (job: Job, lane: number) => {
      const record = await job.read(job.offset, job.length);
      signal?.throwIfAborted();
      const recordOptions = record[0] === 2 ? legacy : decode;
      const key = cache?.key(record, (record[0] === 2 ? legacySettings : settings) + ':' + job.headerVersion);
      const saved = await cache?.lookup(key!, record);
      if (saved) return saved;
      signal?.throwIfAborted();
      const value = pool
        ? await pool.decode(lane, record.buffer as ArrayBuffer, recordOptions)
        : decodeSmd3RecordWords(record, recordOptions);
      await cache?.store(key!, value);
      return value;
    };
    let pending = rank(jobs, policy);
    skipped += jobs.length - pending.length;
    let cursor = 0;
    while (cursor < pending.length) {
      signal?.throwIfAborted();
      if (policy !== selection.priority) {
        policy = selection.priority;
        const remaining = pending.slice(cursor);
        pending = rank(
          remaining.filter(
            (job) =>
              policy({ entityPath: job.entityPath, regionPath: job.regionPath, origin: job.regionOrigin }) !==
              false,
          ),
          policy,
        );
        skipped += remaining.length - pending.length;
        cursor = 0;
      }
      const batch = pending.slice(cursor, cursor + lanes);
      cursor += batch.length;
      const results = await Promise.allSettled(batch.map(load));
      for (const [index, job] of batch.entries()) {
        signal?.throwIfAborted();
        if (
          selection.priority(job) === false ||
          selection.priority({
            entityPath: job.entityPath,
            regionPath: job.regionPath,
            origin: job.regionOrigin,
          }) === false
        ) {
          skipped++;
          continue;
        }
        const result = results[index];
        if (result.status === 'rejected') throw result.reason;
        const { slot, headerVersion, entityPath, regionPath } = job;
        checkOrientations(result.value, { ...policyOptions, regionPath });
        segments++;
        options.onProgress?.({ segments, skipped, pending: pending.length - cursor + batch.length - index - 1 });
        yield { kind: 'segment', slot, headerVersion, entityPath, regionPath, ...result.value };
      }
    }
    signal?.throwIfAborted();
    yield {
      kind: 'end',
      status: skipped ? 'partial' : 'complete',
      entities,
      segments,
      diagnostics: skipped ? [{ code: 'E_INCOMPLETE', message: `Skipped ${skipped} regions or segments` }] : [],
    };
  } catch (error) {
    const cancelled = signal?.aborted;
    yield {
      kind: 'end',
      status: cancelled ? 'cancelled' : 'error',
      entities,
      segments,
      diagnostics: cancelled ? [] : [streamDiagnostic(error)],
    };
  } finally {
    if (acquired) pool!.release();
    await zip?.close();
    for (const folder of temporary) await fs.rm(folder, { recursive: true, force: true });
  }
}
