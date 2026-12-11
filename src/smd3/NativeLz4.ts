/** @fileoverview Explicit Node-API codec selection for SMD3 batches. */
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';

/** A bounded synchronous LZ4 codec operating on batches of raw segment buffers. */
export interface Smd3Lz4Codec {
  /** Compresses complete canonical word buffers. */
  encode(input: readonly Buffer[]): Buffer[];
  /** Inflates a batch into complete canonical word buffers. */
  decode(input: readonly Buffer[]): Buffer[];
}

/** Loads the optional local addon; passing a filename selects a custom build. */
export function loadNativeSmd3Lz4(filename = fileURLToPath(new URL('../native/smd3-lz4.node', import.meta.url))): Smd3Lz4Codec {
  return createRequire(import.meta.url)(filename) as Smd3Lz4Codec;
}
