/** @fileoverview Discoverable block field shapes and validated editor-friendly updates. */
import { DecodeError, type DecodeDiagnostic } from '../core/DecodeError.js';
import { BlockDefinition, type BlockDefinitionFields, type BlockDefinitionUpdate } from './BlockConfig.js';

/** Stable SDK field types, independent of display names and UI widgets. */
export interface BlockFieldSpec {
  readonly kind: 'string' | 'boolean' | 'number' | 'integer' | 'array' | 'object';
  readonly optional: boolean;
  readonly nullable: boolean;
  readonly min?: number;
  readonly max?: number;
  readonly default?: unknown;
  readonly itemKind?: 'string' | 'number' | 'integer' | 'ingredient';
  readonly length?: number;
}

/** Constraints with explicit persisted or catalogue boundaries. */
const bounds: Readonly<Record<string, readonly [number, number]>> = {
  id: [1, 4094], hp: [0, 0x7fffffff], blockStyle: [0, 6], icon: [-32768, 32767],
  price: [0, Number.MAX_SAFE_INTEGER], computerReference: [0, 4094], individualSides: [0, 6],
  lodShapeStyle: [0, 2], slab: [0, 3], chamberRoot: [0, 4094],
};

/** Collection members with persisted primitive or recipe-record shapes. */
const arrayItems: Readonly<Record<string, NonNullable<BlockFieldSpec['itemKind']>>> = {
  textureIds: 'integer', slabIds: 'integer', styleIds: 'integer', lightSourceColor: 'number',
  'metadata.controlledBy': 'string', 'metadata.controlling': 'string',
  'metadata.consistence': 'ingredient', 'metadata.cubatomConsistence': 'ingredient',
  'metadata.recipeBuyResources': 'string', 'metadata.wildcardIds': 'integer',
  'metadata.chamberChildren': 'integer', 'metadata.chamberPrerequisites': 'integer',
  'metadata.chamberMutuallyExclusive': 'integer', 'metadata.chamberConfigGroups': 'string',
};

/** Uses the same default instance the SDK provides for newly created blocks. */
const defaults: BlockDefinitionFields = BlockDefinition.create({ id: 1, name: 'Block' });

/** JSON-facing XML extension nodes must be finite, acyclic, and use safe XML names. */
const extensionName = /^(?:@_)?[A-Za-z_][A-Za-z0-9_.:-]*$/u;
/** XML 1.0 character repertoire. */
const invalidXml = /[^\u0009\u000a\u000d\u0020-\ud7ff\ue000-\ufffd\u{10000}-\u{10ffff}]/u;

/** Validates detached extension values before the model recursively snapshots them. */
function validExtension(value: unknown, depth = 0): boolean {
  if (depth > 24) return false;
  if (typeof value === 'string') return !invalidXml.test(value);
  if (typeof value === 'number') return Number.isFinite(value);
  if (typeof value === 'boolean' || value === null) return true;
  if (Array.isArray(value)) return value.length <= 4096 && value.every(item => validExtension(item, depth + 1));
  if (!value || typeof value !== 'object') return false;
  return Object.entries(value).every(([key, child]) =>
    (key === '#text' || extensionName.test(key)) &&
    !['__proto__', 'constructor', 'prototype'].includes(key) && validExtension(child, depth + 1));
}

/** Builds field metadata from the canonical shape without using XML. */
function fieldSpec(key: string, value: unknown): BlockFieldSpec {
  const limits = Object.hasOwn(bounds, key) ? bounds[key] : undefined;
  const kind = limits ? 'integer' : Array.isArray(value) ? 'array' :
    typeof value as 'string' | 'boolean' | 'number' | 'object';
  const optional = key !== 'id' && key !== 'name';
  return Object.freeze({ kind, optional, nullable: value === null,
    ...(optional && key !== 'xmlTypeName' && { default: value }),
    ...(limits && { min: limits[0], max: limits[1] }),
    ...(Object.hasOwn(arrayItems, key) && { itemKind: arrayItems[key] }),
    ...(key === 'lightSourceColor' && { length: 4 }) });
}

/** Metadata shared by nullable persisted collision shapes. */
const collisionFields = { type: '', slab: 0, styleId: 0 };

/** All first-level persisted fields and the individual metadata fields. */
export const BLOCK_DEFINITION_SCHEMA: Readonly<Record<string, BlockFieldSpec>> = Object.freeze(Object.fromEntries([
  ...Object.entries(defaults).map(([field, value]) => [field, fieldSpec(field, value)]),
  ...Object.entries(defaults.metadata).map(([field, value]) => {
    const key = `metadata.${field}`;
    return [key, fieldSpec(key, value)];
  }),
  ...Object.entries(defaults.metadata.effectArmor).map(([field, value]) => {
    const key = `metadata.effectArmor.${field}`;
    return [key, fieldSpec(key, value)];
  }),
  ...['collisionDefault', 'detailedCollisionForAstronautMode'].flatMap(container =>
    Object.entries(collisionFields).map(([field, value]) => {
      const key = `metadata.${container}.${field}`;
      return [key, fieldSpec(key, value)];
    })),
]));

/** Full detached SDK-facing block values, including unknown lexical XML properties. */
export function describeBlockDefinition(block: BlockDefinition): BlockDefinitionFields {
  return structuredClone({ ...block });
}

/** Checks one member without coercing previously loaded lexical data. */
function validMember(value: unknown, kind: BlockFieldSpec['itemKind']): boolean {
  switch (kind) {
    case 'string': return typeof value === 'string';
    case 'number': return typeof value === 'number' && Number.isFinite(value);
    case 'integer': return Number.isSafeInteger(value);
    default: {
      if (!value || typeof value !== 'object') return false;
      const ingredient = value as { type?: unknown; count?: unknown };
      return typeof ingredient.type === 'string' && ingredient.type.length > 0 &&
        Number.isSafeInteger(ingredient.count) && Number(ingredient.count) > 0;
    }
  }
}

/** Builds a patch result or returns diagnostics for the supplied fields. */
export function validateBlockDefinitionUpdate(block: BlockDefinition, patch: BlockDefinitionUpdate):
  { readonly ok: true; readonly value: BlockDefinition } | { readonly ok: false; readonly diagnostics: readonly DecodeDiagnostic[] } {
  const diagnostics: DecodeDiagnostic[] = [];
  function visit(values: object, prefix: string) {
    for (const [key, value] of Object.entries(values)) {
      const field = prefix + key, spec = Object.hasOwn(BLOCK_DEFINITION_SCHEMA, field) ? BLOCK_DEFINITION_SCHEMA[field] : undefined;
      let code: 'E_FORMAT' | 'E_RANGE' | undefined;
      if (!spec) code = 'E_FORMAT';
      else if (value === undefined || (value === null && spec.nullable)) continue;
      else if (spec.kind === 'integer') {
        if (!Number.isSafeInteger(value) || value < spec.min! || value > spec.max!) code = 'E_RANGE';
      } else if (spec.kind === 'array') {
        if (!Array.isArray(value)) code = 'E_FORMAT';
        else if ((spec.length !== undefined && value.length !== spec.length) ||
            [...value].some(item => !validMember(item, spec.itemKind))) code = 'E_RANGE';
      } else if (spec.kind === 'object') {
        if (value === null || typeof value !== 'object' || Array.isArray(value)) code = 'E_FORMAT';
        else if (field === 'metadata' || field === 'metadata.effectArmor') visit(value, field + '.');
        else if (field === 'metadata.collisionDefault' || field === 'metadata.detailedCollisionForAstronautMode') {
          visit(value, field + '.');
          if (Object.keys(collisionFields).some(key => (value as Record<string, unknown>)[key] === undefined)) code = 'E_FORMAT';
        } else if (field === 'extraProperties' && !validExtension(value)) code = 'E_FORMAT';
      } else if (typeof value !== spec.kind || (typeof value === 'number' && !Number.isFinite(value)) ||
          (typeof value === 'string' && (invalidXml.test(value) || (field === 'name' && !value.trim())))) code = 'E_FORMAT';
      if (code) diagnostics.push({ code, message: `Invalid block field ${field}`, field, format: 'block-config' });
    }
  }
  if (!patch || typeof patch !== 'object' || Array.isArray(patch)) {
    throw new DecodeError('E_FORMAT', 'Expected a block definition patch', { format: 'block-config' });
  }
  visit(patch, '');
  return diagnostics.length ? { ok: false, diagnostics } : { ok: true, value: block.with(patch) };
}
