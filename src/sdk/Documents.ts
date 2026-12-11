/** @fileoverview Bounded format probing and typed dispatch to existing document codecs. */
import fs from 'node:fs';
import path from 'node:path';
import { boundedInteger, decodeDiagnostic, DecodeError, type DecodeDiagnostic } from '../core/DecodeError.js';
import { formatText, type FormatLimits } from '../core/FormatLimits.js';
import { readTagDocument, type TagReadOptions } from '../core/TagParser.js';
import { createTagFactories } from '../serializable/Factories.js';
import { BlockConfig } from '../config/BlockConfig.js';
import { ServerConfig } from '../config/ServerConfig.js';
import { XmlConfigDocument } from '../config/XmlConfigDocument.js';
import { SubtitleDocument } from '../config/SubtitleDocument.js';
import { SystemNamesDocument } from '../config/SystemNamesDocument.js';
import { WorldSeedDocument } from '../db/WorldSeedDocument.js';
import { PersistentObjectDocument } from '../db/PersistentObjectDocument.js';
import { Catalog } from '../objects/Catalog.js';
import { FactionManager } from '../objects/Factions.js';
import { ChatChannelManager } from '../objects/ChatChannels.js';
import { NPCFactionManager, SimulationState } from '../objects/Simulation.js';
import { TradingManager } from '../objects/Trading.js';
import { FloatingItemsArchive } from '../objects/FloatingItems.js';
import { PlayerStateEntity } from '../objects/entities/PlayerStateEntity.js';
import { PlayerCharacterEntity } from '../objects/entities/PlayerCharacterEntity.js';
import { FloatingRock, Ship, ShopSpaceStation, SpaceStation } from '../objects/entities/Ships.js';
import { BlueprintDocument } from '../smd3/BlueprintDocument.js';
import type { BlueprintParseOptions } from '../smd3/BlueprintReadContext.js';
import { BlueprintModMappings } from '../smd3/BlueprintModMappings.js';
import { Smd3Document } from '../smd3/Smd3Document.js';
import { parseSmbph } from '../smd3/SmentParser.js';
import { parseSmbpl } from '../smd3/SmbplParser.js';
import { parseSmbpm } from '../smd3/SmbpmParser.js';
import { parseSmtpl } from '../smd3/SmtplParser.js';
import { writeSmbph } from '../smd3/SmbphWriter.js';
import { writeSmbpl } from '../smd3/SmbplWriter.js';
import { writeSmbpm } from '../smd3/SmbpmWriter.js';
import { writeSmtpl } from '../smd3/SmtplWriter.js';
import { SkinDocument } from '../skin/SkinDocument.js';

/** Independent limits for dispatch and for the selected format's decoder. */
export interface OpenDocumentOptions<F extends DocumentFormat = DocumentFormat> extends DocumentLimits {
  /** Overrides discovery and narrows the returned document type. */
  format?: F;
}

/** Configuration shared by document codecs after format selection. */
interface DocumentLimits {
  /** Format hint for byte inputs, or an alternate name for path discovery. */
  filename?: string;
  /** File size or aggregate folder size in bytes, default 256 MiB. */
  maxInputBytes?: number;
  /** Resource limits forwarded to codecs using the common format budgets. */
  formats?: FormatLimits;
  /** Tag decoding limits and custom SERIALIZABLE factory extensions. */
  tags?: TagReadOptions;
  /** Archive and folder budgets, plus per-region and metadata options. */
  blueprint?: BlueprintParseOptions;
  /** Name-to-ID mappings for XML configurations with symbolic block types. */
  blockTypes?: Map<string, number>;
}

/** Internal input shared by the format table. */
interface Input {
  bytes: Buffer;
  folder: string;
  options: DocumentLimits;
  tags: TagReadOptions;
  blueprint: BlueprintParseOptions;
}

/** Couples an existing reader and writer without widening its document type. */
function codec<T>(read: (input: Input) => T, write: (document: T) => Buffer) {
  return (input: Input) => {
    const document = read(input);
    return { document, toBuffer: (revision: T = document) => write(revision) };
  };
}

/** Adapts models that already expose their own lossless writer. */
function model<T extends { toBuffer(): Buffer }>(read: (input: Input) => T) {
  return codec(read, document => document.toBuffer());
}

/** Format-specific readers remain the sole authority on validation. */
const codecs = {
  tag: model(i => readTagDocument(i.bytes, i.tags)),
  faction: model(i => FactionManager.fromBuffer(i.bytes, i.tags)),
  catalog: model(i => Catalog.fromBuffer(i.bytes, { ...i.options.formats, ...i.tags })),
  trading: model(i => TradingManager.fromBuffer(i.bytes, i.tags)),
  'chat-channels': model(i => ChatChannelManager.fromBuffer(i.bytes, i.tags)),
  'npc-factions': model(i => NPCFactionManager.fromBuffer(i.bytes, i.tags)),
  simulation: model(i => SimulationState.fromBuffer(i.bytes, i.tags)),
  'player-state': model(i => PlayerStateEntity.fromBuffer(i.bytes, i.tags)),
  'player-character': model(i => PlayerCharacterEntity.fromBuffer(i.bytes, i.tags)),
  ship: model(i => Ship.fromBuffer(i.bytes, i.tags)),
  station: model(i => SpaceStation.fromBuffer(i.bytes, i.tags)),
  'shop-station': model(i => ShopSpaceStation.fromBuffer(i.bytes, i.tags)),
  'floating-rock': model(i => FloatingRock.fromBuffer(i.bytes, i.tags)),
  'floating-items': model(i => FloatingItemsArchive.fromBuffer(i.bytes)),
  sment: model(i => BlueprintDocument.fromSment(i.bytes, i.blueprint)),
  'blueprint-folder': model(i => BlueprintDocument.fromFolder(i.folder, i.blueprint)),
  smd3: model(i => new Smd3Document(i.bytes, i.blueprint.segmentOptions)),
  smbph: codec(i => parseSmbph(i.bytes), writeSmbph),
  smbpl: codec(i => parseSmbpl(i.bytes), writeSmbpl),
  smbpm: codec(i => parseSmbpm(i.bytes, i.tags), writeSmbpm),
  smbmm: model(i => BlueprintModMappings.fromBuffer(i.bytes, i.options.formats)),
  smtpl: codec(i => parseSmtpl(i.bytes), writeSmtpl),
  smskin: model(i => SkinDocument.fromBuffer(i.bytes, i.blueprint)),
  seed: model(i => WorldSeedDocument.fromBuffer(i.bytes, i.options.formats)),
  smdat: model(i => PersistentObjectDocument.fromBuffer(i.bytes, i.options.formats)),
  sbv: model(i => SubtitleDocument.fromBuffer(i.bytes, i.options.formats)),
  'system-names': model(i => SystemNamesDocument.fromBuffer(i.bytes, i.options.formats)),
  'server-config': codec(i => ServerConfig.fromString(formatText(i.bytes), i.options.formats), c => Buffer.from(c.toString())),
  'block-config': codec(i => BlockConfig.fromXml(formatText(i.bytes), i.options.blockTypes), c => Buffer.from(c.toXml())),
  xml: codec(i => XmlConfigDocument.fromXml(formatText(i.bytes), i.options.formats), c => Buffer.from(c.toXml())),
};

/** Names accepted by the document dispatcher. */
export type DocumentFormat = keyof typeof codecs;

/** Discriminated result with the exact TypeScript model for each format. */
export type OpenedDocument<F extends DocumentFormat = DocumentFormat> = {
  [K in F]: ReturnType<typeof codecs[K]> & { readonly format: K };
}[F];

/** Stable outcome for opening user-selected inputs or importing batches. */
export type OpenDocumentResult<F extends DocumentFormat = DocumentFormat> =
  | { readonly ok: true; readonly value: OpenedDocument<F> }
  | { readonly ok: false; readonly diagnostic: DecodeDiagnostic };

/** A format hint describes the evidence, including ambiguous byte envelopes. */
export type FormatProbe =
  | { readonly kind: 'format'; readonly format: DocumentFormat; readonly evidence: 'filename' | 'directory' }
  | { readonly kind: 'ambiguous'; readonly envelope: 'zip' | 'gzip'; readonly candidates: readonly DocumentFormat[] }
  | { readonly kind: 'unknown' };

/** File names whose extensions are insufficient to distinguish their formats. */
const filenames: Readonly<Record<string, DocumentFormat>> = Object.freeze({
  'server.cfg': 'server-config', 'systemnames.syl': 'system-names',
  'blockconfig.xml': 'block-config', 'blockconfigimport.xml': 'block-config',
  'trading.tag': 'trading', 'chat.tag': 'chat-channels', 'npcfactions.tag': 'npc-factions',
  'floating_items_archive.ent': 'floating-items',
});

/** Native entity names identify the model while generic .ent files expose their Tag. */
const entityNames: readonly (readonly [RegExp, DocumentFormat])[] = [
  [/^entity_playerstate_.*\.ent$/, 'player-state'],
  [/^entity_playercharacter_.*\.ent$/, 'player-character'],
  [/^entity_ship_.*\.ent$/, 'ship'],
  [/^entity_spacestation_.*\.ent$/, 'station'],
  [/^entity_shop_.*\.ent$/, 'shop-station'],
  [/^entity_(asteroid|floatingrock)_.*\.ent$/, 'floating-rock'],
  [/^npcfactions_.*\.tag$/, 'npc-factions'],
];

/** Extensions with independently meaningful format hints. */
const extensions: Readonly<Record<string, DocumentFormat>> = Object.freeze({
  '.ent': 'tag', '.tag': 'tag', '.fac': 'faction', '.cat': 'catalog', '.sim': 'simulation',
  '.sment': 'sment', '.smd3': 'smd3', '.smbph': 'smbph', '.smbpl': 'smbpl', '.smbpm': 'smbpm',
  '.smbmm': 'smbmm', '.smtpl': 'smtpl', '.smskin': 'smskin', '.seed': 'seed', '.smdat': 'smdat',
  '.sbv': 'sbv', '.xml': 'xml',
});

/** Reads at most the requested prefix, or takes a stable bounded snapshot of a regular file. */
export function readDocumentBytes(filename: string, maximum: number, prefixOnly = false): Buffer {
  const descriptor = fs.openSync(filename, fs.constants.O_RDONLY | fs.constants.O_NOFOLLOW | fs.constants.O_NONBLOCK);
  try {
    const before = fs.fstatSync(descriptor, { bigint: true });
    if (!before.isFile()) throw new DecodeError('E_FORMAT', 'Expected a regular file', { path: filename });
    if (!prefixOnly && before.size > BigInt(maximum)) throw new DecodeError('E_LIMIT', 'Document byte budget exceeded', { path: filename });
    const length = Number(before.size < BigInt(maximum) ? before.size : BigInt(maximum));
    const buffer = Buffer.alloc(length);
    for (let done = 0; done < length;) {
      const count = fs.readSync(descriptor, buffer, done, length - done, done);
      if (count === 0) throw new DecodeError('E_IO', 'Document shortened during read', { path: filename, offset: done });
      done += count;
    }
    const after = fs.fstatSync(descriptor, { bigint: true });
    const current = fs.lstatSync(filename, { bigint: true });
    for (const stat of [after, current]) {
      if (stat.dev !== before.dev || stat.ino !== before.ino || stat.size !== before.size ||
          stat.mtimeNs !== before.mtimeNs || stat.ctimeNs !== before.ctimeNs) {
        throw new DecodeError('E_IO', 'Document changed during read', { path: filename });
      }
    }
    return buffer;
  } finally { fs.closeSync(descriptor); }
}

/**
 * Detects a format hint without inflating archives.
 * @param source - Local path or document bytes. File paths are probed with at most four bytes.
 * @param filename - Optional alternate filename used for dispatch.
 * @returns A format hint, an ambiguous ZIP/GZIP envelope or an unknown result.
 * @throws {Error} If a path cannot be read as a regular file or a directory.
 */
export function probeFormat(source: string | Uint8Array, filename?: string): FormatProbe {
  if (typeof source === 'string') {
    const stat = fs.lstatSync(source);
    if (stat.isDirectory()) {
      const header = path.join(source, 'header.smbph');
      if (fs.lstatSync(header, { throwIfNoEntry: false })?.isFile()) {
        return { kind: 'format', format: 'blueprint-folder', evidence: 'directory' };
      }
      return { kind: 'unknown' };
    }
    if (!stat.isFile()) throw new DecodeError('E_FORMAT', 'Expected a regular document path', { path: source });
    return probeFormat(readDocumentBytes(source, 4, true), filename ?? source);
  }
  const name = path.basename(filename ?? '').toLowerCase();
  const format = (Object.hasOwn(filenames, name) ? filenames[name] : undefined) ??
    entityNames.find(([pattern]) => pattern.test(name))?.[1] ?? extensions[path.extname(name)];
  if (format) return { kind: 'format', format, evidence: 'filename' };
  const signature = Buffer.from(source.buffer, source.byteOffset, Math.min(4, source.byteLength));
  if (signature.equals(Buffer.from([0x50, 0x4b, 3, 4])) || signature.equals(Buffer.from([0x50, 0x4b, 5, 6]))) {
    return { kind: 'ambiguous', envelope: 'zip', candidates: ['sment', 'smskin'] };
  }
  if (signature[0] === 0x1f && signature[1] === 0x8b) {
    return { kind: 'ambiguous', envelope: 'gzip', candidates: ['tag', 'faction', 'trading', 'chat-channels', 'npc-factions'] };
  }
  return { kind: 'unknown' };
}

/**
 * Opens bytes or a local path using the selected codec and built-in Tag factories.
 * @param source - A regular file, a blueprint folder path, or document bytes.
 * @param options - Explicit format and any resource or factory overrides.
 * @returns The typed model and its serializer. The model's codec defines byte preservation.
 * @throws {DecodeError} If the source cannot be opened, parsed or identified.
 */
export function openDocument<F extends DocumentFormat>(source: string | Uint8Array,
  options: OpenDocumentOptions<F> & { format: F }): OpenedDocument<F>;
/** Opens a document selected from filename hints, exposing a discriminated model union. */
export function openDocument(source: string | Uint8Array, options?: OpenDocumentOptions): OpenedDocument;
/** Reads the selected document and attaches source context to decoder failures. */
export function openDocument(source: string | Uint8Array, options: OpenDocumentOptions = {}): OpenedDocument {
  let format: DocumentFormat | undefined = options.format;
  const filename = typeof source === 'string' ? source : options.filename;
  let stage: 'E_IO' | 'E_FORMAT' = 'E_IO';
  try {
    if (format === undefined) {
      const probe = probeFormat(source, options.filename);
      if (probe.kind !== 'format') throw new DecodeError('E_UNSUPPORTED', `Document format is ${probe.kind}; specify format explicitly`);
      format = probe.format;
    }
    if (!Object.hasOwn(codecs, format)) throw new DecodeError('E_UNSUPPORTED', 'Unsupported document format');
    const maximum = boundedInteger(options.maxInputBytes ?? 256 * 1024 * 1024, 'maxInputBytes');
    const folder = format === 'blueprint-folder';
    if (folder && typeof source !== 'string') throw new DecodeError('E_FORMAT', 'A blueprint folder requires a local path');
    const bytes = typeof source === 'string'
      ? (folder ? Buffer.alloc(0) : readDocumentBytes(source, maximum))
      : Buffer.from(source.buffer, source.byteOffset, source.byteLength);
    if (bytes.length > maximum) throw new DecodeError('E_LIMIT', 'Document byte budget exceeded');
    const tags = { ...options.tags, factories: createTagFactories(options.tags?.factories) };
    const blueprint = { ...options.blueprint,
      tagFactories: createTagFactories(options.blueprint?.tagFactories ?? options.tags?.factories) };
    if (folder) blueprint.maxTotalBytes = Math.min(maximum, blueprint.maxTotalBytes ?? 512 * 1024 * 1024);
    stage = 'E_FORMAT';
    const result = codecs[format]({ bytes, folder: typeof source === 'string' ? source : '', options, tags, blueprint });
    return { format, ...result } as OpenedDocument;
  } catch (error) {
    const fallback = error instanceof Error && 'errno' in error ? 'E_IO' : stage;
    const diagnostic = decodeDiagnostic(error, { path: filename, format }, fallback);
    throw new DecodeError(diagnostic.code, diagnostic.message, { ...diagnostic, cause: error });
  }
}

/**
 * Opens a document and returns a diagnostic for malformed input or ordinary I/O failures.
 * @param source - A local document path or bytes.
 * @param options - Explicit format and any resource or factory overrides.
 * @returns A success result with the selected model, or a structured diagnostic.
 */
export function tryOpenDocument<F extends DocumentFormat>(source: string | Uint8Array,
  options: OpenDocumentOptions<F> & { format: F }): OpenDocumentResult<F>;
/** Reports success or a structured error for a document selected from filename hints. */
export function tryOpenDocument(source: string | Uint8Array, options?: OpenDocumentOptions): OpenDocumentResult;
/** Runs the same dispatcher and converts exceptions to a diagnostic result. */
export function tryOpenDocument(source: string | Uint8Array, options: OpenDocumentOptions = {}): OpenDocumentResult {
  try { return { ok: true, value: openDocument(source, options) }; }
  catch (error) { return { ok: false, diagnostic: decodeDiagnostic(error) }; }
}
