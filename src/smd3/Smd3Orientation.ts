/** @fileoverview Catalogue-aware SMD3 orientation migration and per-cell diagnostics. */
import { BlockConfig } from '../config/BlockConfig.js';
import type { SMToolConfig } from '../config/SMToolConfig.js';
import { boundedInteger, DecodeError } from '../core/DecodeError.js';

/** Styles outside the known stock range are not safe to migrate. */
const UNSUPPORTED = 254;
/** Distinct from a normal block, whose style is zero. */
const UNKNOWN = 255;

/** Compact, immutable snapshot of the source catalogue. No installation paths reach workers. */
export class Smd3OrientationContext {
  readonly #styles = new Uint8Array(2048).fill(UNKNOWN);

  /** Captures only IDs representable by the 11-bit historical format. */
  private constructor(catalogue: Iterable<{ id: number; blockStyle: number }>) {
    for (const { id, blockStyle } of catalogue) {
      if (Number.isInteger(id) && id > 0 && id < 2048)
        this.#styles[id] =
          Number.isInteger(blockStyle) && blockStyle >= 0 && blockStyle <= 6 ? blockStyle : UNSUPPORTED;
    }
  }

  /** Reads the installed definitions, custom overrides and optional historical backup once. */
  static load(config: SMToolConfig): Smd3OrientationContext {
    return this.fromCatalogue(BlockConfig.loadWithHistory(config));
  }

  /** Uses a caller-supplied catalogue, including custom or historical definitions. */
  static fromCatalogue(catalogue: Iterable<{ id: number; blockStyle: number }>): Smd3OrientationContext {
    return new Smd3OrientationContext(catalogue);
  }

  /** Reads one style code without copying the entire table for single-word inspection. */
  styleAt(type: number): number | undefined {
    return this.#styles[type];
  }

  /** Detached migration table for compact workers and cache keys. */
  snapshot(): Uint8Array {
    return this.#styles.slice();
  }
}

/** Why an inactive v2 cell cannot be migrated unambiguously. */
export type Smd3OrientationReason = 'missing-catalogue' | 'unknown-type' | 'unsupported-style';

/** Raw and canonical orientations for a single source cell. */
export interface Smd3Orientation {
  version: number;
  type: number;
  active: boolean;
  rawOrientation: number;
  orientation: number;
  reason?: Smd3OrientationReason;
}

/** One ambiguous cell at entity-relative coordinates, with its x-fastest segment index. */
export interface Smd3OrientationIssue extends Smd3Orientation {
  reason: Smd3OrientationReason;
  regionPath?: string;
  index: number;
  x: number;
  y: number;
  z: number;
}

/** Strictness and diagnostics are independent of structural recovery. */
export interface Smd3OrientationOptions {
  orientationContext?: Smd3OrientationContext;
  strictOrientations?: boolean;
  onOrientationIssue?: (issue: Smd3OrientationIssue) => void;
  /** Optional relative path to identify this region in diagnostic callbacks. */
  regionPath?: string;
  /** Legacy migration table. Zero cannot distinguish an unlisted ID from style zero. */
  v2Styles?: Uint8Array;
}

/** Select the richer snapshot when both the new context and a legacy table are supplied. */
export function orientationStyles(options: Smd3OrientationOptions): Uint8Array | undefined {
  return options.orientationContext?.snapshot() ?? options.v2Styles;
}

/** Historical shape tables have 24 entries plus the icon; other styles use the stored nibble. */
export function usesComplement(style: number | undefined): boolean {
  return style === 2 || style === 4 || style === 5 || style === 6;
}

/** Determine whether the catalogue can change this particular cell's orientation. */
function ambiguity(
  type: number,
  active: boolean,
  style: number | undefined,
  options: Smd3OrientationOptions,
): Smd3OrientationReason | undefined {
  if (!type || active) return;
  if (!options.orientationContext && !options.v2Styles) return 'missing-catalogue';
  if (style === undefined || style === UNKNOWN || (!options.orientationContext && style === 0))
    return 'unknown-type';
  if (style > 6) return 'unsupported-style';
}

/** Inspect one unsigned source word, after reading its version-specific byte order. */
export function decodeSmd3Orientation(
  raw: number,
  version: number,
  options: Smd3OrientationOptions = {},
): Smd3Orientation {
  if (boundedInteger(version, 'segment version', 7) < 2)
    throw new DecodeError('E_UNSUPPORTED', 'Unsupported SMD3 orientation version');
  boundedInteger(raw, 'source word', version === 7 ? 0xffffffff : 0xffffff);
  const type = raw & (version === 7 ? 8191 : 2047);
  if (version !== 2) {
    const shift = version === 7 ? 21 : 19;
    const orientation = (raw >>> shift) & 31;
    return { version, type, active: Boolean(raw & (1 << (shift - 1))), rawOrientation: orientation, orientation };
  }
  const style = options.orientationContext?.styleAt(type) ?? options.v2Styles?.[type];
  const active = !(raw & 0x80000),
    rawOrientation = raw >>> 20;
  const orientation = !active && usesComplement(style) ? (rawOrientation + 16) % 24 : rawOrientation;
  const reason = ambiguity(type, active, style, options);
  if (reason && options.strictOrientations) throw failure(type, reason, '');
  return { version, type, active, rawOrientation, orientation, reason };
}

/** Retain the identity and location even across serialized worker errors. */
function failure(type: number, reason: Smd3OrientationReason, location: string, path?: string): DecodeError {
  return new DecodeError(
    'E_UNSUPPORTED',
    `Ambiguous SMD3 v2 orientation for block ${type}${location}: ${reason}`,
    { format: 'smd3', version: 2, field: 'orientation', path },
  );
}

/** Check canonical grids after cache lookup and before delivery. No allocation for known cells. */
export function checkOrientations(
  grid: { version: number; x: number; y: number; z: number; words: Uint32Array },
  options: Smd3OrientationOptions,
): void {
  if (grid.version !== 2 || (!options.strictOrientations && !options.onOrientationIssue)) return;
  const styles = orientationStyles(options);
  for (let index = 0; index < grid.words.length; index++) {
    const word = grid.words[index],
      type = word & 8191;
    const reason = ambiguity(type, !!(word & 0x100000), styles?.[type], options);
    if (!reason) continue;
    const x = grid.x + (index & 31) - 16,
      y = grid.y + ((index >> 5) & 31) - 16,
      z = grid.z + (index >> 10) - 16;
    const orientation = word >>> 21;
    options.onOrientationIssue?.({
      version: 2,
      type,
      active: false,
      index,
      x,
      y,
      z,
      regionPath: options.regionPath,
      reason,
      rawOrientation: orientation,
      orientation,
    });
    if (options.strictOrientations) throw failure(type, reason, ` at (${x},${y},${z})`, options.regionPath);
  }
}

/**
 * Inspect a canonical SDK word using its original segment version and the same
 * catalogue used during decoding. Invert only the v2 inactive complement.
 */
export function inspectSmd3Orientation(
  word: number,
  version: number,
  options: Smd3OrientationOptions = {},
): Smd3Orientation {
  boundedInteger(word, 'canonical word', 0xffffffff);
  if (version === 7) return decodeSmd3Orientation(word, 7, options);
  const type = word & 8191,
    orientation = (word >>> 21) & 31,
    active = !!(word & 0x100000);
  if (type > 2047 || word >>> 26 !== 0)
    throw new DecodeError('E_RANGE', 'Unexpected high fields for legacy block');
  if (version !== 2) return decodeSmd3Orientation(type + ((word >>> 20) & 63) * 262144, version, options);
  const style = options.orientationContext?.styleAt(type) ?? options.v2Styles?.[type];
  const rawOrientation = !active && usesComplement(style) ? (orientation + 8) % 24 : orientation;
  if (rawOrientation > 15 || orientation > 23)
    throw new DecodeError('E_RANGE', 'Orientation incompatible with v2 style');
  return decodeSmd3Orientation(type + (active ? 0 : 524288) + rawOrientation * 1048576, 2, options);
}
