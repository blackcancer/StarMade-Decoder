/**
 * @fileoverview StarMade Decoder Public API
 *
 * Public entry point for the StarMade-Decoder SDK, re-exporting parser, object, configuration, and type modules.
 *
 * @author InitSysRev
 * @version 1.0.0
 */

/**
 * Public entry point for the StarMade-Decoder SDK.
 */

// Core
export { TagType, TAG_TYPE_NAMES } from './core/TagType.js';
export { Tag, FINISH_TAG, NULL_STRING } from './core/Tag.js';
export type { TagValue } from './core/Tag.js';
export { BufferReader } from './core/BufferReader.js';
export { BufferWriter } from './core/BufferWriter.js';
export { readFrom, writeTo, TagDocument, readTagDocument } from './core/TagParser.js';
export type { TagReadOptions } from './core/TagParser.js';
export { DecodeError, decodeDiagnostic } from './core/DecodeError.js';
export type { DecodeDiagnostic, DecodeErrorCode, DecodeErrorDetails } from './core/DecodeError.js';
export { Tags, StructBuilder, ListBuilder } from './core/TagBuilder.js';
export { toObject, toJSON } from './core/TagSerializer.js';
export type { TagObject } from './core/TagSerializer.js';

// Public type exports
export { Vector3b, Vector3i, Vector3f, Vector4f } from './types/Vectors.js';
export { Matrix3f, Matrix4f } from './types/Matrices.js';

// Serializable
export type { SerializableTagElement } from './serializable/SerializableTagElement.js';
export { FACTORY_IDS } from './serializable/SerializableTagElement.js';
export type { SerializableTagFactory } from './serializable/SerializableTagFactory.js';
export { SerializableTagRegister } from './serializable/SerializableTagRegister.js';
export { registerAllFactories, createTagFactories, RawElement } from './serializable/Factories.js';

// Config
export * from './config/index.js';

// Domain object exports
export * from './objects/index.js';

// DB VARBINARY decoders/encoders
export * from './db/index.js';

// Entity parsers
export * from './entity/index.js';

// Smd3 parser
export * from './smd3/index.js';

export type { FormatLimits } from './core/FormatLimits.js';
export * from './skin/index.js';

export { openDocument, tryOpenDocument, probeFormat } from './sdk/Documents.js';
export type { DocumentFormat, OpenDocumentOptions, OpenedDocument, OpenDocumentResult, FormatProbe } from './sdk/Documents.js';
export { walkTags, tagAt, replaceTagAt } from './core/TagPath.js';
export type { TagPath, TagPathEntry } from './core/TagPath.js';
export { documentRevision, publishDocumentPatch, prepareInventoryPatch, prepareCataloguePatch, prepareBlueprintPatch,
  prepareBlueprintBlockRemap } from './sdk/Patches.js';
export type { PreparedPatch, InventorySlotEdit, CatalogueEdit, CatalogueChange, BlueprintBlockEdit,
  BlueprintPatchOptions, PreparedBlueprintPatch } from './sdk/Patches.js';
export { DocumentPool } from './sdk/DocumentPool.js';
export type { DocumentTask, DocumentTaskResult } from './sdk/DocumentPool.js';
