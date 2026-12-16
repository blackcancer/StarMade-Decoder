/**
 * @fileoverview SMD3  Module  Exports
 *
 * Parses or writes StarMade blueprint and segment binary formats.
 *
 * @author InitSysRev
 * @version 1.0.0
 */

/**
 * Public exports for the smd3 module.
 */
export { Smd3OrientationContext, decodeSmd3Orientation, inspectSmd3Orientation } from './Smd3Orientation.js';
export type { Smd3Orientation, Smd3OrientationOptions, Smd3OrientationIssue, Smd3OrientationReason } from './Smd3Orientation.js';
export {
  parseSmd3,
  createSmd3V2Styles,
  decodeSmd3V2Word,
  indexToPos,
  posToIndex,
  getBlock,
  CHUNK_DIM,
  BLOCK_COUNT,
  DATA_AVAILABLE,
  DATA_EMPTY,
  DATA_SINGLE,
  DATA_BITMAP,
  DATA_SINGLE_SIDE_EDGE,
  VERSION_4BYTE,
} from './Smd3Parser.js';

export type { Smd3File, SegmentData, BlockData, Smd3ParseOptions } from './Smd3Parser.js';
export { streamSmd3 } from './Smd3Stream.js';
export type { Smd3StreamOptions, Smd3StreamSegment, Smd3StreamEvent, StreamEnd } from './Smd3Stream.js';
export { streamBlueprintFolder } from './BlueprintStream.js';
export { streamSment } from './SmentStream.js';
export type { BlueprintStreamOptions, BlueprintStreamEntity, BlueprintStreamSegment,
  BlueprintStreamEnd, BlueprintStreamEvent } from './BlueprintStream.js';

export {
  parseSment,
  parseSmbph,
  BLUEPRINT_TYPE,
  BLUEPRINT_CLASSIFICATION,
  BlueprintArchive,
  BlueprintEntity,
  BlueprintHeader,
  BlueprintIndexScore,
  _parseHeaderBuffer,
  blueprintClassificationName,
  blueprintTypeOrdinal,
  defaultBlueprintClassification,
  normalizeBlueprintHeader,
} from './SmentParser.js';
export type {
  SmentFile,
  SmentEntity,
  BlueprintBlockCount,
  BlueprintClassification,
  BlueprintHeaderInput,
  BlueprintIndexScoreInput,
  BlueprintScoreField,
  BlueprintType,
  BoundingBox,
} from './SmentParser.js';

export {
  parseSmtpl,
  BlueprintTemplate,
  normalizeBlueprintTemplate,
  templatePositionFromKey,
  templatePositionKey,
} from './SmtplParser.js';
export type {
  SmtplFile,
  SmtplFileInput,
  TemplateConnection,
  TemplateFilterEntry,
  TemplateInventoryFilter,
  TemplatePiece,
  TemplatePosition,
  TemplateProductionEntry,
  TemplateProductionLimit,
} from './SmtplParser.js';

export { parseBlueprintFolder } from './BlueprintFolderParser.js';

export {
  parseSmbpm,
  BlueprintMeta,
  parseAiConfigTag,
  aiConfigToTag,
  parseRailChildRequestFromTag,
  railChildRequestToTag,
  getRailChildOffsetFromTag,
  getRailChildOffsetFromRequest,
} from './SmbpmParser.js';
export type {
  SmbpmFile,
  AiConfig,
  AiConfigEntry,
  DockingEntry,
  CargoPoint,
  RailDockerPiece,
  RailChildEntry,
  RailChildRequest,
  RailPieceRef,
  Vector3f,
  BlueprintChildOffset,
  BlueprintChildTransform,
} from './SmbpmParser.js';

export { parseSmbpl, BlueprintLogic } from './SmbplParser.js';
export type { SmbplFile, ControlController, ControlGroup, ControlLink } from './SmbplParser.js';

export { parseSmbmm } from './SmbmmParser.js';
export type { SmbmmFile, SmbmmFormat, SmbmmParseOptions, ModMapping } from './SmbmmParser.js';

export { parseSim } from './SimParser.js';
export type { SimFile, SimGroup } from './SimParser.js';

// ── Writers ────────────────────────────────────────────────────────────────
export { writeSmd3, emptySegment, emptySmd3File, setBlock, encodeBlockWord } from './Smd3Writer.js';
export { writeSmtpl } from './SmtplWriter.js';
export { writeSmbpl } from './SmbplWriter.js';
export { writeSmbph } from './SmbphWriter.js';
export { writeSmbpm } from './SmbpmWriter.js';
export { writeSmbmm, emptyModMappings } from './SmbmmWriter.js';
export { writeSim } from './SimWriter.js';

export { readIcoSideNormals, isPointInIcoSide } from './IcoGeometry.js';
export type { IcoNormal, IcoSideNormals } from './IcoGeometry.js';

export type { BlueprintParseOptions } from './BlueprintReadContext.js';

export { Smd3Document } from './Smd3Document.js';
export { BlueprintDocument, readBlueprintDocument, readBlueprintFolderDocument,
  writeSment, writeBlueprintFolder } from './BlueprintDocument.js';
export type { BlueprintFileMap, BlueprintWriteOptions } from './BlueprintDocument.js';

export { BlockState } from './BlockState.js';
export { PlacedBlock } from './PlacedBlock.js';
export { Segment } from './Segment.js';
export { BlockVolume } from './BlockVolume.js';
export type { BlockVolumeOptions } from './BlockVolume.js';
export { validateBlockPosition, segmentOriginOf, localPositionOf, regionCoordinatesOf, blockPositionKey } from './BlockCoordinates.js';
export { BlueprintModel, BlueprintNode } from './BlueprintModel.js';
export type { BlueprintModelOptions } from './BlueprintModel.js';

export { BlueprintModMappings } from './BlueprintModMappings.js';
export type { NamespacedBlockMapping, ModMappingOptions } from './BlueprintModMappings.js';

export { CompactSmd3Document } from './CompactSmd3Document.js';
export type { CompactSmd3Options, CompactSmd3Segment } from './CompactSmd3Document.js';
export { loadNativeSmd3Lz4 } from './NativeLz4.js';
export type { Smd3Lz4Codec } from './NativeLz4.js';
export { encodeCompactBatch, decodeCompactBatch, streamCompactBatches } from './CompactTransfer.js';
export { encodeCompactSegment, decodeCompactSegment } from './CompactTransfer.js';
export type { CompactSegmentFrame } from './CompactTransfer.js';
export { readSmd3SegmentAt } from './Smd3Access.js';
export type { RandomAccessSource } from './Smd3Access.js';
export { inspectBlueprint } from './BlueprintManifest.js';
export type { BlueprintManifest, BlueprintManifestOptions } from './BlueprintManifest.js';
export { validateBlueprintReferences } from './BlueprintValidation.js';
export type { BlueprintReferenceIssue } from './BlueprintValidation.js';
export { planBlockIdRemap } from './BlockRemapping.js';
export type { BlockIdTable, BlockIdResolution } from './BlockRemapping.js';
export { GeometryPool } from './GeometryPool.js';
export { SegmentCache, type SegmentCacheOptions } from './SegmentCache.js';
export * from './GeometryStream.js';
export * from './GeometryRevision.js';
