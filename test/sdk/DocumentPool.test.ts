/** @fileoverview Real ESM worker lifecycle, bounded dispatch and binary parity. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DocumentPool, openDocument } from '../../src/index.js';

describe('DocumentPool', function () {
  this.timeout(60000);
  const task = { path: 'samples/FACTIONS.fac', operation: 'roundtrip' } as const;
  const args = process.execArgv;
  before(() => {
    // Node workers need a synchronous loader registration before the TS entrypoint.
    process.execArgv = ['--import=data:text/javascript,import {register} from ' +
      JSON.stringify(import.meta.resolve('tsx/esm/api')) + ';register()'];
  });
  after(() => { process.execArgv = args; });
  it('reuses workers, transfers independent bytes and reports codec failures', async () => {
    const pool = new DocumentPool();
    try {
      const first = pool.run(task);
      const second = pool.run({ path: 'samples/CATALOG.cat', operation: 'validate' });
      await assert.rejects(pool.run(task), { code: 'E_LIMIT' });
      const [a, b] = await Promise.all([first, second]);
      assert.deepEqual(b, { ok: true, format: 'catalog' });
      assert.ok(a.ok && a.bytes);
      assert.deepEqual(Buffer.from(a.bytes), openDocument(task.path).toBuffer());
      a.bytes.fill(0);
      const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pool-'));
      try {
        const small = path.join(dir, 'small.tag');
        const input = Buffer.of(0, 0, 0);
        fs.writeFileSync(small, input);
        const tiny = await pool.run({ ...task, format: 'tag', path: small });
        assert.ok(tiny.ok && tiny.bytes);
        assert.deepEqual(Buffer.from(tiny.bytes), input);
        assert.equal(tiny.bytes.buffer.byteLength, input.length);
      } finally { fs.rmSync(dir, { recursive: true, force: true }); }
      for (let i = 0; i < 2; i++) {
        const invalid = await pool.run({ ...task, maxInputBytes: 1 });
        assert.ok(!invalid.ok && invalid.diagnostic.code === 'E_LIMIT');
        const bad = await pool.run({ ...task, operation: 'unsupported' as never });
        assert.ok(!bad.ok && bad.diagnostic.code === 'E_RANGE');
      }
      const result = await pool.run(task);
      assert.ok(result.ok && result.bytes);
      assert.deepEqual(Buffer.from(result.bytes), openDocument(task.path).toBuffer());
    } finally { await Promise.all([pool.close(), pool.close()]); }
    await assert.rejects(pool.run(task), { code: 'E_CONFLICT' });
    await pool.close();
  });
  it('rejects invalid limits, worker startup failures and shutdown during a request', async () => {
    for (const n of [0, 33, 1.5]) assert.throws(() => new DocumentPool(n), { code: 'E_RANGE' });
    const pool = new DocumentPool(1);
    const saved = process.execArgv;
    try {
      process.execArgv = ['--import=data:text/javascript,throw Error("worker startup failure")'];
      await assert.rejects(pool.run(task), /worker startup failure/);
      process.execArgv = saved;
      const pending = assert.rejects(pool.run(task), { code: 'E_IO' });
      await pool.close();
      await pending;
    } finally { process.execArgv = saved; await pool.close(); }
  });
});
