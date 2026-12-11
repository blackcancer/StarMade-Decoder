/** @fileoverview Lightweight blueprint manifests and targeted region reads. */
import path from 'node:path';
import fs from 'node:fs/promises';
import { boundedInteger, DecodeError, decodeDiagnostic } from '../core/DecodeError.js';
import { createTagFactories } from '../serializable/Factories.js';
import { streamBlueprintFolder, type BlueprintStreamEnd, type BlueprintStreamEntity, type BlueprintStreamOptions } from './BlueprintStream.js';
import { spoolRegion, streamSment } from './SmentStream.js';
import { streamSmd3, type Smd3StreamEvent } from './Smd3Stream.js';
import { ZipStreamIndex } from './ZipStreamIndex.js';

/** Source kind is explicit for paths with unconventional names. */
export interface BlueprintManifestOptions extends BlueprintStreamOptions {
  format?: 'folder' | 'sment';
}

/** Catalogue of entity metadata and source resources with an explicit outcome. */
export interface BlueprintManifest {
  /** Entities in traversal order with full paths and parent references. */
  readonly entities: readonly BlueprintStreamEntity[];
  /** Completion of the metadata scan, before any geometry reads. */
  readonly end: BlueprintStreamEnd;
  /**
   * Reads a listed SMD3 region on demand, with an independent terminal status.
   * @param resource - Exact region path from the manifest.
   * @param signal - Overrides the manifest's cancellation signal for this read.
   * @throws {DecodeError} If the requested region was not listed.
   */
  streamRegion(resource: string, signal?: AbortSignal): AsyncGenerator<Smd3StreamEvent>;
}

/**
 * Scans metadata and resource names without inflating or decoding geometry.
 * @param filename - Blueprint folder or .sment archive path.
 * @param options - Traversal budgets, optional source kind, factories and cancellation.
 * @returns A manifest whose terminal event describes the metadata scan.
 */
export async function inspectBlueprint(filename: string, options: BlueprintManifestOptions = {}): Promise<BlueprintManifest> {
  const source = path.resolve(filename);
  const archive = (options.format ?? (source.toLowerCase().endsWith('.sment') ? 'sment' : 'folder')) === 'sment';
  const settings = { ...options, metadataOnly: true, tagFactories: createTagFactories(options.tagFactories) };
  const events = archive ? streamSment(source, settings) : streamBlueprintFolder(source, settings);
  const entities: BlueprintStreamEntity[] = [];
  const regions = new Set<string>();
  let end: BlueprintStreamEnd = { kind: 'end', status: 'error', diagnostics: [
    { code: 'E_INCOMPLETE', message: 'Blueprint manifest stream ended without a status' },
  ], entities: 0, segments: 0 };
  for await (const event of events) {
    if (event.kind === 'entity') {
      entities.push(event);
      for (const resource of event.resources!) if (resource.endsWith('.smd3')) regions.add(resource);
    } else {
      end = event as BlueprintStreamEnd;
    }
  }
  return {
    entities, end,
    async *streamRegion(resource, signal = settings.signal) {
      if (!regions.has(resource)) throw new DecodeError('E_FORMAT', 'Region is absent from blueprint manifest', { path: resource });
      if (signal?.aborted) {
        yield { kind: 'end', segments: 0, status: 'cancelled', diagnostics: [] };
        return;
      }
      const readOptions = { ...settings.segmentOptions, maxBlocks: settings.maxBlocks, mode: settings.mode, signal };
      if (!archive) {
        yield* streamSmd3(path.join(source, ...resource.split('/').slice(1)), readOptions);
        return;
      }
      // ZIP deflate and CRC require reading the complete selected member.
      let zip: ZipStreamIndex | undefined;
      let temporary: string | undefined;
      try {
        zip = await ZipStreamIndex.open(source, settings);
        const entry = zip.get(resource);
        if (!entry) throw new DecodeError('E_CONFLICT', 'Region disappeared from archive', { path: resource });
        const maxBuffered = boundedInteger(settings.maxBufferedEntryBytes ?? 4 * 1024 * 1024, 'maxBufferedEntryBytes');
        const region = entry.size > maxBuffered ? (temporary = await spoolRegion(zip, entry, signal)) : (await zip.read(resource))!;
        yield* streamSmd3(region, readOptions);
      } catch (error) {
        const status = signal?.aborted ? 'cancelled' : 'error';
        const diagnostics = status === 'error' ? [decodeDiagnostic(error, { path: resource, format: 'smd3' }, 'E_IO')] : [];
        yield { kind: 'end', segments: 0, status, diagnostics };
      } finally {
        await zip?.close();
        if (temporary) await fs.rm(path.dirname(temporary), { recursive: true, force: true });
      }
    },
  };
}
