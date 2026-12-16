/** @fileoverview Reusable bounded workers with exclusive stream ownership. */
import { checkOrientations, orientationStyles } from './Smd3Orientation.js';
import { Worker } from 'node:worker_threads';
import { DecodeError, boundedInteger, type DecodeDiagnostic } from '../core/DecodeError.js';
import type { decodeSmd3RecordWords, Smd3ParseOptions } from './Smd3Parser.js';

/** Decoded record prior to attaching the owning table slot. */
type Grid = ReturnType<typeof decodeSmd3RecordWords>;

/** One stream at a time. Workers are started lazily and retained until close(). */
export class GeometryPool {
  private readonly threads = new Map<number, Worker>();
  private busy = false;
  private closed = false;

  /** Sets the maximum parallel decoders (1–32) and optional Node worker arguments. */
  constructor(
    readonly size: number,
    private readonly execArgv: string[] = [],
  ) {
    if (!boundedInteger(size, 'workers', 32)) throw new DecodeError('E_RANGE', 'At least one worker required');
  }

  /** Reserves all lanes until the stream drains or returns. */
  acquire(): void {
    if (this.busy || this.closed) throw new DecodeError('E_CONFLICT', 'Pool busy or closed');
    this.busy = true;
  }

  /** Releases a drained stream. */
  release(): void {
    this.busy = false;
  }

  /** Consumes an exclusively owned input buffer on an idle lane. */
  async decode(lane: number, bytes: ArrayBuffer, options: Smd3ParseOptions): Promise<Grid> {
    if (this.closed) throw new DecodeError('E_CONFLICT', 'Pool closed');
    boundedInteger(lane, 'worker lane', this.size - 1);
    let worker = this.threads.get(lane);
    if (!worker) {
      worker = new Worker(new URL('./GeometryWorker.js', import.meta.url), { execArgv: this.execArgv });
      this.threads.set(lane, worker);
    }
    const thread = worker;
    if (thread.listenerCount('message')) throw new DecodeError('E_CONFLICT', 'Worker lane busy');
    const wire = {
      v2Styles: orientationStyles(options), sideNormals: options.sideNormals,
      legacyV7ZlibBigEndian: options.legacyV7ZlibBigEndian,
    };
    const grid = await new Promise<Grid>((resolve, reject) => {
      const cleanup = () => {
        thread.off('message', receive);
        thread.off('error', fail);
        thread.off('exit', fail);
      };
      const fail = (reason: unknown) => {
        cleanup();
        this.threads.delete(lane);
        reject(new DecodeError('E_IO', 'SMD3 worker stopped', { cause: reason }));
      };
      const receive = (response: { value: Grid; error?: DecodeDiagnostic }) => {
        cleanup();
        const d = response.error;
        if (d) reject(new DecodeError(d.code, d.message, d));
        else resolve(response.value);
      };
      thread.once('message', receive);
      thread.once('error', fail);
      thread.once('exit', fail);
      thread.postMessage({ bytes, options: wire }, [bytes]);
    });
    checkOrientations(grid, options);
    return grid;
  }

  /** Terminates all workers, rejecting outstanding requests. */
  async close(): Promise<void> {
    this.closed = true;
    await Promise.all([...this.threads.values()].map((worker) => worker.terminate()));
    this.threads.clear();
  }
}
