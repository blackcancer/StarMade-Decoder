/** @fileoverview Isolated built-in document codecs for DocumentPool. */
import { parentPort } from 'node:worker_threads';
import { decodeDiagnostic, DecodeError } from '../core/DecodeError.js';
import { openDocument } from './Documents.js';
import type { DocumentTask } from './DocumentPool.js';

parentPort?.on('message', (task: DocumentTask | null) => {
  if (!task) return parentPort!.close();
  const { path, format, maxInputBytes, operation } = task;
  try {
    const opened = openDocument(path, { format, maxInputBytes });
    if (operation === 'validate') {
      parentPort!.postMessage({ ok: true, format: opened.format });
    } else {
      if (operation !== 'roundtrip') throw new DecodeError('E_RANGE', 'Unknown document operation');
      // Transfer only a dedicated backing store, never a shared Buffer pool.
      const output = opened.toBuffer();
      const bytes = output.buffer instanceof ArrayBuffer && output.byteLength === output.buffer.byteLength
        ? new Uint8Array(output.buffer) : new Uint8Array(output);
      parentPort!.postMessage({ ok: true, format: opened.format, bytes }, [bytes.buffer]);
    }
  } catch (error) {
    parentPort!.postMessage({ ok: false, diagnostic: decodeDiagnostic(error, { path, format }) });
  }
});
