/** @fileoverview Preview namespace-based block ID translation between installations. */
import type { BlockConfig } from '../config/BlockConfig.js';
import { boundedInteger } from '../core/DecodeError.js';
import type { BlueprintModMappings } from './BlueprintModMappings.js';

/** Inputs describe one installation's numeric IDs and stable names. */
export interface BlockIdTable {
  readonly mods?: BlueprintModMappings;
  readonly config?: Pick<BlockConfig, 'getById' | 'getByTypeName'>;
}

/** Each source ID has a proposed destination or an explicit unresolved reason. */
export type BlockIdResolution = {
  readonly sourceId: number;
  readonly name: string | null;
} & (
  | { readonly status: 'matched'; readonly targetId: number }
  | { readonly status: 'collision'; readonly targetId: number }
  | { readonly status: 'missing-source' | 'missing-target' }
);

/** Proposes mappings without applying them or falling back to an equal numeric ID. */
export function planBlockIdRemap(ids: Iterable<number>, source: BlockIdTable, target: BlockIdTable): BlockIdResolution[] {
  const entries = new Map<number, BlockIdResolution>();
  const destinations = new Map<number, number>();
  for (const id of ids) {
    boundedInteger(id, 'source block ID', 8191);
    if (entries.has(id)) continue;
    const mod = source.mods?.get(id);
    const typeName = source.config?.getById(id)?.xmlTypeName;
    const name = mod ? `${mod.modName}:${mod.blockName}` : typeName ?? null;
    const candidate = mod ? target.mods?.idOf(mod.modName, mod.blockName) : typeName ? target.config?.getByTypeName(typeName)?.id : undefined;
    if (name === null) {
      entries.set(id, { sourceId: id, name, status: 'missing-source' });
    } else if (candidate === undefined || candidate <= 0 || candidate > 8191) {
      entries.set(id, { sourceId: id, name, status: 'missing-target' });
    } else {
      const previous = destinations.get(candidate);
      if (previous !== undefined) {
        const first = entries.get(previous)!;
        entries.set(previous, { ...first, status: 'collision', targetId: candidate });
      }
      entries.set(id, { sourceId: id, name, status: previous === undefined ? 'matched' : 'collision', targetId: candidate });
      destinations.set(candidate, id);
    }
  }
  return [...entries.values()];
}
