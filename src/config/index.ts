/**
 * @fileoverview Config  Module  Exports
 *
 * Handles StarMade configuration data with typed accessors, immutable updates, and serialization helpers.
 *
 * @author InitSysRev
 * @version 1.0.0
 */

/**
 * index.ts — public exports for the config module
 */
export { BlockCatalogue } from './BlockCatalogue.js';
export type { BlockResolution } from './BlockCatalogue.js';
export { SMToolConfig }         from './SMToolConfig.js';
export type { SMToolConfigData, StarMadePaths } from './SMToolConfig.js';

export { ServerConfig, SERVER_CONFIG_SCHEMA, SERVER_CONFIG_SCHEMA_SOURCE } from './ServerConfig.js';
export type { ConfigEntryMeta, ConfigValueType, ConfigValueKind, ConfigCategory, ConfigValue } from './ServerConfig.js';

export {
  BlockConfig,
  BlockDefinition,
  getBlockStyleDescriptor,
  getResourceInjectionDescriptor,
} from './BlockConfig.js';
export type {
  BlockClassificationView,
  BlockChamberView,
  BlockCollisionShape,
  BlockCollisionView,
  BlockDefinitionMetadata,
  BlockDefinitionMetadataInput,
  BlockDefinitionFields,
  BlockDefinitionOptions,
  BlockDefinitionUpdate,
  BlockEffectArmor,
  BlockFactoryView,
  BlockElementInfo,
  BlockIdentityView,
  BlockIngredient,
  BlockIngredientReference,
  BlockLogicView,
  BlockRecipeView,
  BlockReference,
  BlockRenderView,
  BlockStyleDescriptor,
  ResourceInjectionDescriptor,
} from './BlockConfig.js';

export { BlockBehaviorConfig } from './BlockBehaviorConfig.js';
export type { BehaviorValue } from './BlockBehaviorConfig.js';

export { FactionConfig } from './FactionConfig.js';
export type { FactionConfigValue } from './FactionConfig.js';
export { BlockRegistry } from './BlockRegistry.js';

export {
  parseSystemNames,
  writeSystemNames,
} from './SystemNames.js';
export type { SystemNamesFile, SystemNameSyllable } from './SystemNames.js';

export {
  formatSbvTimeCode,
  parseSbvSubtitles,
  parseSbvTimeCode,
  writeSbvSubtitles,
} from './SbvSubtitles.js';
export type { SbvSubtitleCue, SbvSubtitleFile } from './SbvSubtitles.js';

export { SubtitleDocument } from './SubtitleDocument.js';
export { SystemNamesDocument } from './SystemNamesDocument.js';
export { XmlConfigDocument } from './XmlConfigDocument.js';
export type { XmlConfigValue } from './XmlConfigDocument.js';

export { BLOCK_DEFINITION_SCHEMA, describeBlockDefinition, validateBlockDefinitionUpdate } from './BlockDefinitionFields.js';
export type { BlockFieldSpec } from './BlockDefinitionFields.js';
