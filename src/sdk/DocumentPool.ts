/** @fileoverview Bounded worker pool for independent file validation and serialization. */
import { once } from 'node:events';
import { Worker } from 'node:worker_threads';
import { boundedInteger, DecodeError, type DecodeDiagnostic } from '../core/DecodeError.js';
import type { DocumentFormat } from './Documents.js';

/** A filesystem task. Workers open their own inputs and use built-in factories. */
export interface DocumentTask {
  readonly path: string;
  readonly format?: DocumentFormat;
  readonly maxInputBytes?: number;
  readonly operation: 'validate' | 'roundtrip';
}

/** Validation returns the selected format. Round trips additionally return detached serialized bytes. */
export type DocumentTaskResult =
  | { ok: true; format: DocumentFormat; bytes?: Uint8Array }
  | { ok: false; diagnostic: DecodeDiagnostic };

/** A single worker owns at most one outstanding request. */
interface Slot {
  worker: Worker;
  pending?: { resolve: (value: DocumentTaskResult) => void; reject: (error: Error) => void };
}

/** Reusable file workers with explicit backpressure. Close after the final batch. */
export class DocumentPool {
  private readonly slots = new Set<Slot>();
  private closing?: Promise<void>;

  /** Allocates workers lazily, up to 32 simultaneous files. */
  constructor(readonly concurrency = 2) {
    if (!boundedInteger(concurrency, 'concurrency', 32)) throw new DecodeError('E_RANGE', 'At least one worker is required');
  }

  /** Starts one ESM worker and releases its slot on failure or shutdown. */
  private start(): Slot {
    const worker = new Worker(new URL(import.meta.resolve('./DocumentWorker.js')), {
      execArgv: process.execArgv.filter(arg => arg.startsWith('--import=')),
    });
    const slot: Slot = { worker };
    this.slots.add(slot);
    worker.on('message', (result: DocumentTaskResult) => {
      slot.pending!.resolve(result);
      slot.pending = undefined;
    });
    worker.on('error', (error: Error) => {
      this.slots.delete(slot);
      slot.pending?.reject(error);
      slot.pending = undefined;
    });
    worker.on('exit', () => {
      this.slots.delete(slot);
      slot.pending?.reject(new DecodeError('E_IO', 'Document worker stopped'));
    });
    return slot;
  }

  /** Submits one file. Await completion before exceeding concurrency. Codec errors are returned as diagnostics. */
  async run(task: DocumentTask): Promise<DocumentTaskResult> {
    if (this.closing) throw new DecodeError('E_CONFLICT', 'Document pool is closed');
    let slot = [...this.slots].find(item => !item.pending);
    if (!slot) {
      if (this.slots.size >= this.concurrency) throw new DecodeError('E_LIMIT', 'All document workers are busy');
      slot = this.start();
    }
    const { path, format, maxInputBytes, operation } = task;
    return new Promise((resolve, reject) => {
      slot.worker.postMessage({ path, format, maxInputBytes, operation });
      slot.pending = { resolve, reject };
    });
  }

  /** Stops all threads. In-flight requests that cannot finish reject with E_IO. */
  async close(): Promise<void> {
    this.closing ??= Promise.all([...this.slots].map(async slot => {
      if (slot.pending) await slot.worker.terminate();
      else {
        const exited = once(slot.worker, 'exit');
        slot.worker.postMessage(null);
        await exited;
      }
    })).then(() => undefined);
    return this.closing;
  }
}
