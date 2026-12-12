/** @fileoverview One bounded record in, one transferable grid out. */
import { parentPort } from 'node:worker_threads';
import { decodeSmd3RecordWords, type Smd3ParseOptions } from './Smd3Parser.js';
import { decodeDiagnostic } from '../core/DecodeError.js';

parentPort?.on('message', ({ bytes, options }: { bytes: ArrayBuffer; options: Smd3ParseOptions }) => {
  try {
    const value = decodeSmd3RecordWords(Buffer.from(bytes), options);
    parentPort!.postMessage({ value }, [value.words.buffer as ArrayBuffer]);
  } catch (error) {
    parentPort!.postMessage({ error: decodeDiagnostic(error) });
  }
});
