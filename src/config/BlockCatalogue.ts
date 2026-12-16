/** @fileoverview Read-only identification of installed and retired StarMade block definitions. */
import type { BlockConfig, BlockDefinition, BlockElementInfo, BlockReference } from './BlockConfig.js';

/** Classification relative to the installed catalogue, independent of stored geometry. */
export interface BlockResolution extends BlockReference {
  readonly status: 'active' | 'deprecated' | 'retired' | 'unknown';
}

/** Only confirmed historical spelling changes are equivalent. */
const aliases = [
  [416, 'DAMAGE_PULSE_COMPUTER_0', 'DAMAGE_PULSE_COMPUTER'],
  [417, 'DAMAGE_PULSE_MODULE_0', 'DAMAGE_PULSE_MODULE'],
  [422, 'PUNCH-THROUGH_EFFECT_COMPUTER', 'PUNCH_THROUGH_EFFECT_COMPUTER'],
  [423, 'PUNCH-THROUGH_EFFECT_MODULE', 'PUNCH_THROUGH_EFFECT_MODULE'],
] as const;

/** Builds a separate index for named backup nodes using the installed ID assignments. */
export function historicalKeys(types: Map<string, number>): Map<string, number> {
  const keys = new Map(types);
  for (const [id, old, key] of aliases) {
    if (types.get(key) === id && !types.has(old)) keys.set(old, id);
  }
  return keys;
}

/** Display-only catalogue. Iteration includes each usable definition exactly once. */
export class BlockCatalogue implements Iterable<BlockDefinition> {
  readonly #byId = new Map<number, BlockDefinition>();
  readonly #byKey = new Map<string, BlockDefinition>();
  readonly #names = new Map<number, string>();
  readonly #ids = new Map<string, number>();
  readonly #current: BlockConfig;

  /** Combines two explicit catalogues without changing either source or its write targets. */
  constructor(current: BlockConfig, previous: BlockConfig, types: ReadonlyMap<string, number> = new Map()) {
    this.#current = current;
    for (const [key, id] of types) {
      this.#names.set(id, key);
      this.#ids.set(key.toUpperCase(), id);
    }
    for (const block of current) {
      this.#byId.set(block.id, block);
      this.#byKey.set(block.xmlTypeName.trim().toUpperCase(), block);
    }
    for (const block of previous) {
      const key = block.xmlTypeName.trim().toUpperCase();
      const alias = aliases.find(([id, old, modern]) => id === block.id && (old === key || modern === key));
      const names = alias ? [alias[1], alias[2]] : [key];
      if (
        this.#byId.has(block.id) ||
        names.some((name) => this.#byKey.has(name) || (this.#ids.has(name) && this.#ids.get(name) !== block.id))
      )
        continue;
      this.#byId.set(block.id, block);
      for (const name of names) this.#byKey.set(name, block);
    }
  }

  /** Supplies current and historical definitions to style tables and renderers. */
  [Symbol.iterator](): IterableIterator<BlockDefinition> {
    return this.#byId.values();
  }

  /** Resolves a stored ID without synthesizing geometry for missing definitions. */
  getById(id: number): BlockDefinition | undefined {
    return this.#byId.get(id);
  }

  /** Resolves a current XML key or one of its confirmed historical spellings. */
  getByTypeName(key: string): BlockDefinition | undefined {
    return this.#byKey.get(key.trim().toUpperCase());
  }

  /** Returns display metadata while resolving relationships against the current installation. */
  getElementInfoById(id: number): BlockElementInfo | undefined {
    return this.getById(id)?.toElementInfo(this.#current);
  }

  /** Resolves an ID or key. A properties-only hint never creates a block definition. */
  resolveReference(value: number | string): BlockResolution {
    const key = String(value).trim().toUpperCase();
    const numeric = typeof value === 'number' || /^\d+$/.test(key);
    const block = numeric ? this.getById(Number(value)) : this.getByTypeName(key);
    if (block) {
      const status = !this.#current.getById(block.id) ? 'retired' : block.isDeprecated ? 'deprecated' : 'active';
      return {
        id: block.id,
        typeName: status === 'retired' ? (this.#names.get(block.id) ?? block.xmlTypeName) : block.xmlTypeName,
        name: block.name,
        block,
        status,
      };
    }
    const id = numeric ? Number(value) : this.#ids.get(key);
    if (id === undefined || !Number.isSafeInteger(id) || this.#byId.has(id)) {
      return { id: null, typeName: key, name: key, block: null, status: 'unknown' };
    }
    return { id, typeName: this.#names.get(id) ?? key, name: `block#${id}`, block: null, status: 'unknown' };
  }
}
