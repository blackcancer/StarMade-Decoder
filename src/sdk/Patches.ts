/** @fileoverview Prepared format edits with byte revisions, previews and conflict checks. */
import { createHash } from 'node:crypto';
import { isDeepStrictEqual } from 'node:util';
import fs from 'node:fs';
import path from 'node:path';
import { boundedInteger, DecodeError } from '../core/DecodeError.js';
import { BlockConfig, BlockDefinition, type BlockDefinitionUpdate } from '../config/BlockConfig.js';
import { Inventory, ItemStack, type ItemStackJSON } from '../objects/components/Inventory.js';
import { writeTo } from '../core/TagParser.js';
import type { BlockPosition } from '../objects/ElementPosition.js';
import { BlueprintDocument } from '../smd3/BlueprintDocument.js';
import type { BlueprintNode } from '../smd3/BlueprintModel.js';
import type { BlueprintParseOptions } from '../smd3/BlueprintReadContext.js';
import type { BlockData } from '../smd3/Smd3Parser.js';
import { BlockState } from '../smd3/BlockState.js';
import { validateBlueprintReferences, type BlueprintReferenceIssue } from '../smd3/BlueprintValidation.js';
import { describeBlockDefinition, validateBlockDefinitionUpdate } from '../config/BlockDefinitionFields.js';
import type { BlockDefinitionFields } from '../config/BlockConfig.js';
import { readDocumentBytes } from './Documents.js';
import type { BlockIdResolution } from '../smd3/BlockRemapping.js';

/** Checks the actual storage read by the caller before returning an independent prepared output. */
export interface PreparedPatch<T, C> {
  /** Hex SHA-256 of the bytes representing the source revision. */
  readonly expectedRevision: string;
  /** Detached before/after preview for the effective changes. */
  readonly changes: readonly C[];
  /**
   * Applies the prepared revision if the supplied source still matches.
   * @param current - Latest source bytes or immutable model.
   * @returns Prepared output. Byte-backed output is a detached copy.
   * @throws {DecodeError} With `E_CONFLICT` if the revision changed.
   */
  apply(current: T): T;
}

/** Hex SHA-256 identity for compare-and-swap storage adapters. */
export function documentRevision(bytes: Uint8Array): string {
  return createHash('sha256').update(bytes).digest('hex');
}

/**
 * Replaces one existing file after checking its revision under a cooperative SDK writer lock.
 * @param filename - Destination file. The enclosing path must resolve without symbolic links.
 * @param patch - Prepared byte patch carrying the expected source revision.
 * @param maxBytes - Maximum input and output size, default 256 MiB.
 * @throws {DecodeError} For revision conflicts, unsupported paths or resource limits.
 * @throws {Error} For filesystem errors. The lock coordinates SDK writers.
 */
export function publishDocumentPatch(filename: string, patch: PreparedPatch<Uint8Array, unknown>,
  maxBytes = 256 * 1024 * 1024): void {
  const maximum = boundedInteger(maxBytes, 'maxBytes');
  const target = path.resolve(filename), directory = path.dirname(target);
  if (fs.realpathSync(directory) !== directory) throw new DecodeError('E_IO', 'Patch directory must not use symbolic links', { path: directory });
  const lock = `${target}.lock`, temporary = path.join(lock, 'output');
  try { fs.mkdirSync(lock, { mode: 0o700 }); }
  catch (error) {
    if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw new DecodeError('E_CONFLICT', 'Another writer is preparing this file', { path: target });
    throw error;
  }
  try {
    const source = readDocumentBytes(target, maximum);
    const mode = fs.lstatSync(target).mode & 0o777;
    const output = patch.apply(source);
    if (output.byteLength > maximum) throw new DecodeError('E_LIMIT', 'Patch output byte budget exceeded', { path: target });
    if (Buffer.from(output).equals(source)) return;
    const descriptor = fs.openSync(temporary, 'wx', mode);
    try {
      fs.fchmodSync(descriptor, mode);
      fs.writeFileSync(descriptor, output);
      fs.fsyncSync(descriptor);
    } finally { fs.closeSync(descriptor); }
    if (documentRevision(readDocumentBytes(target, maximum)) !== patch.expectedRevision) {
      throw new DecodeError('E_CONFLICT', 'File changed during patch publication', { path: target });
    }
    fs.renameSync(temporary, target);
  } finally { fs.rmSync(lock, { recursive: true, force: true }); }
}

/** Binds a preview and the final serialization to the same source revision. */
function patch<T, C>(source: T, output: () => T, encode: (value: T) => Uint8Array, changes: readonly C[]): PreparedPatch<T, C> {
  const expectedRevision = documentRevision(encode(source));
  return {
    expectedRevision, changes,
    apply(current) {
      if (documentRevision(encode(current)) !== expectedRevision) throw new DecodeError('E_CONFLICT', 'Source revision changed after patch preparation');
      return output();
    },
  };
}

/** A slot replacement or removal, preserving metadata payloads in the resulting inventory. */
export interface InventorySlotEdit {
  readonly slot: number;
  readonly item: ItemStack | null;
}

/** Validates and stages a batch of immutable slot replacements. */
export function prepareInventoryPatch(inventory: Inventory, edits: Iterable<InventorySlotEdit>,
  maxEdits = 10000): PreparedPatch<Inventory, { slot: number; before: ItemStackJSON | null; after: ItemStackJSON | null }> {
  type Change = { slot: number; before: ItemStackJSON | null; after: ItemStackJSON | null };
  const limit = boundedInteger(maxEdits, 'maxEdits');
  const changes = new Map<number, Change>();
  let updated = inventory, operations = 0;
  for (const { slot, item } of edits) {
    if (++operations > limit) throw new DecodeError('E_LIMIT', 'Inventory edit budget exceeded');
    boundedInteger(slot, 'slot', 0x7fffffff);
    if (item && item.slot !== slot) throw new DecodeError('E_FORMAT', 'Patch item slot does not match its target');
    updated = item ? updated.set(item) : updated.remove(slot);
    changes.set(slot, { slot, before: inventory.get(slot)?.toJSON() ?? null, after: updated.get(slot)?.toJSON() ?? null });
  }
  return patch(inventory, () => updated, value => writeTo(value.toTag()),
    [...changes.values()].filter(change => !isDeepStrictEqual(change.before, change.after)));
}

/** Update, insert or remove a block definition by stable ID. */
export interface CatalogueEdit {
  readonly id: number;
  readonly update: BlockDefinitionUpdate | BlockDefinition | null;
}

/** Detached before/after fields for one catalogue entry. */
export interface CatalogueChange {
  readonly id: number;
  readonly before: BlockDefinitionFields | null;
  readonly after: BlockDefinitionFields | null;
}

/** Stages catalogue changes through the existing immutable model and duplicate checks. */
export function prepareCataloguePatch(catalogue: BlockConfig, edits: Iterable<CatalogueEdit>,
  maxEdits = 10000): PreparedPatch<BlockConfig, CatalogueChange> {
  const limit = boundedInteger(maxEdits, 'maxEdits');
  const changes = new Map<number, CatalogueChange>();
  const describe = (config: BlockConfig, id: number) => {
    const block = config.getById(id);
    return block ? describeBlockDefinition(block) : null;
  };
  let updated = catalogue, operations = 0;
  for (const { id, update } of edits) {
    if (++operations > limit) throw new DecodeError('E_LIMIT', 'Catalogue edit budget exceeded');
    const block = updated.getById(id);
    if (update?.id !== undefined && update.id !== id) throw new DecodeError('E_RANGE', 'Catalogue patch requires a stable ID');
    if (update instanceof BlockDefinition) {
      updated = updated.set(update);
    } else if (!block) throw new DecodeError('E_RANGE', 'Catalogue patch requires an existing block definition');
    else if (update) {
      const validated = validateBlockDefinitionUpdate(block, update);
      if (!validated.ok) {
        const detail = validated.diagnostics[0];
        throw new DecodeError(detail.code, detail.message, detail);
      }
      updated = updated.set(validated.value);
    } else updated = updated.delete(id);
    changes.set(id, { id, before: describe(catalogue, id), after: describe(updated, id) });
  }
  return patch(catalogue, () => updated, value => Buffer.from(value.toXml()),
    [...changes.values()].filter(change => !isDeepStrictEqual(change.before, change.after)));
}

/** Explicit entity-local cell replacement. */
export interface BlueprintBlockEdit {
  readonly entityPath: string;
  readonly position: BlockPosition;
  readonly block: BlockData;
}

/** Buffer patch with changed resources and a preview of the resulting cross-references. */
export interface PreparedBlueprintPatch extends PreparedPatch<Uint8Array,
  { entityPath: string; position: BlockPosition; before: number; after: number }> {
  readonly resources: readonly string[];
  readonly diagnostics: readonly BlueprintReferenceIssue[];
}

/** Limits for staged blueprint archive edits and their cross-reference report. */
export interface BlueprintPatchOptions extends BlueprintParseOptions {
  maxEdits?: number;
  config?: Pick<BlockConfig, 'getById'>;
}

/**
 * Stages a complete archive update through the sector- and ZIP-preserving writers.
 * @param source - Original .sment bytes.
 * @param edits - Entity-local block replacements, processed in iteration order.
 * @param options - Archive limits, an edit limit and an optional block catalogue.
 * @returns A byte patch with its resource, block and cross-reference previews.
 */
export function prepareBlueprintPatch(source: Uint8Array, edits: Iterable<BlueprintBlockEdit>,
  options: BlueprintPatchOptions = {}): PreparedBlueprintPatch {
  const doc = BlueprintDocument.fromSment(source, options);
  return stageBlueprintPatch(source, doc, doc.model().nodes(), edits, options);
}

/** Renders one prepared revision from the same parsed archive used to plan changes. */
function stageBlueprintPatch(source: Uint8Array, doc: BlueprintDocument, hierarchy: readonly BlueprintNode[],
  edits: Iterable<BlueprintBlockEdit>, options: BlueprintPatchOptions): PreparedBlueprintPatch {
  const limit = boundedInteger(options.maxEdits ?? 10000, 'maxEdits');
  const original = doc.toFiles();
  const nodes = new Map(hierarchy.map(node => [node.path, node]));
  const changes = new Map<string, PreparedBlueprintPatch['changes'][number]>();
  let operations = 0;
  for (const { entityPath, position, block } of edits) {
    if (++operations > limit) throw new DecodeError('E_LIMIT', 'Blueprint edit budget exceeded');
    const node = nodes.get(entityPath);
    if (!node) throw new DecodeError('E_RANGE', 'Unknown blueprint entity', { path: entityPath });
    const key = JSON.stringify([entityPath, position.x, position.y, position.z]);
    const before = changes.get(key)?.before ?? node.blocks.get(position).toWord(), after = new BlockState(block).toWord();
    changes.set(key, { entityPath, position: { ...position }, before, after });
  }
  const effective = [...changes.values()].filter(change => change.before !== change.after);
  for (const change of effective) nodes.get(change.entityPath)!.blocks.set(change.position, BlockState.fromWord(change.after));
  const output = doc.toBuffer();
  const written = BlueprintDocument.fromSment(output, options);
  const files = written.toFiles();
  const resources = [...new Set([...original.keys(), ...files.keys()])]
    .filter(name => !isDeepStrictEqual(original.get(name), files.get(name)));
  return {
    ...patch(source, () => Buffer.from(output), value => value, effective),
    resources,
    diagnostics: validateBlueprintReferences(written, { config: options.config }),
  };
}

/**
 * Stages explicitly approved mappings for occupied blueprint cells.
 * @param source - Original .sment bytes.
 * @param approved - Resolved, unique mappings returned by block ID planning.
 * @param options - Archive limits, an edit limit and an optional destination catalogue.
 * @returns A geometry patch. Changed control references are reported in its diagnostics.
 */
export function prepareBlueprintBlockRemap(source: Uint8Array, approved: Iterable<BlockIdResolution>,
  options: BlueprintPatchOptions = {}): PreparedBlueprintPatch {
  const translation = new Map<number, number>();
  const destinations = new Set<number>();
  for (const entry of approved) {
    if (entry.status !== 'matched') throw new DecodeError('E_CONFLICT', 'Only resolved block mappings can be applied');
    const from = boundedInteger(entry.sourceId, 'source block ID', 8191);
    const to = boundedInteger(entry.targetId, 'target block ID', 8191);
    if (!from || !to || translation.has(from) || destinations.has(to)) {
      throw new DecodeError('E_CONFLICT', 'Block remap requires unique non-air source and destination IDs');
    }
    translation.set(from, to);
    destinations.add(to);
  }
  const doc = BlueprintDocument.fromSment(source, options);
  const hierarchy = doc.model().nodes();
  function* edits(): Generator<BlueprintBlockEdit> {
    for (const node of hierarchy) for (const placed of node.blocks.entries()) {
      const target = translation.get(placed.state.type);
      if (target !== undefined && target !== placed.state.type) {
        yield { entityPath: node.path, position: placed.position, block: placed.state.with({ type: target }) };
      }
    }
  }
  return stageBlueprintPatch(source, doc, hierarchy, edits(), options);
}
