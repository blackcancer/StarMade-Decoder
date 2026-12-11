/** @fileoverview Lightweight hierarchy/resource inspection and deferred region reads. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { emptySegment, emptySmd3File, inspectBlueprint, writeSmd3 } from '../../src/index.js';
import { ZipStreamIndex } from '../../src/smd3/ZipStreamIndex.js';

describe('Blueprint manifest', () => {
  it('lists folders without loading geometry and reads a selected region later', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'decoder-manifest-'));
    try {
      const root = path.join(tmp, 'Ship'), filename = path.join(root, 'DATA', 'region.smd3');
      fs.mkdirSync(path.dirname(filename), { recursive: true });
      fs.mkdirSync(path.join(root, 'ATTACHED_0'));
      fs.writeFileSync(path.join(root, 'ATTACHED_0', 'header.smbph'), Buffer.alloc(36));
      fs.writeFileSync(path.join(root, 'header.smbph'), Buffer.alloc(36));
      fs.writeFileSync(path.join(root, 'notes'), Buffer.of(0xff));
      fs.writeFileSync(filename, Buffer.of(0xff));
      const manifest = await inspectBlueprint(root);
      assert.equal(manifest.end.status, 'complete');
      assert.equal(manifest.end.segments, 0);
      assert.equal(manifest.entities[1].parentPath, 'Ship');
      assert.deepEqual(manifest.entities[0].resources, ['Ship/DATA/region.smd3', 'Ship/header.smbph', 'Ship/notes']);
      const events = [];
      for await (const event of manifest.streamRegion('Ship/DATA/region.smd3')) events.push(event);
      assert.equal(events.at(-1)?.kind, 'end');
      assert.equal((events.at(-1) as any).status, 'error');
      await assert.rejects(manifest.streamRegion('../elsewhere').next(), { code: 'E_FORMAT' });
      const limit = await inspectBlueprint(root, { maxEntries: 1 });
      assert.equal(limit.end.status, 'error');
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });

  it('indexes ZIP metadata, reads only the selected entry and reports its disappearance', async () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'decoder-zip-manifest-'));
    try {
      const filename = path.join(tmp, 'Ship.sment'), entry = 'Ship/DATA/region.smd3';
      const zip = new AdmZip();
      zip.addFile('Ship/header.smbph', Buffer.alloc(36));
      zip.addFile('Ship/ATTACHED_0/header.smbph', Buffer.alloc(36));
      zip.addFile('Ship/ATTACHED_1/', Buffer.alloc(0));
      zip.addFile(entry, writeSmd3({ ...emptySmd3File(), segments: [emptySegment()] }));
      fs.writeFileSync(filename, zip.toBuffer());
      const manifest = await inspectBlueprint(filename, { mode: 'recover' });
      assert.deepEqual(manifest.entities[0].resources, [entry, 'Ship/header.smbph']);
      assert.deepEqual(manifest.entities[1].resources, ['Ship/ATTACHED_0/header.smbph']);
      assert.deepEqual(manifest.entities[2].resources, []);
      assert.equal(manifest.end.status, 'partial');
      const events = [];
      for await (const event of manifest.streamRegion(entry)) events.push(event);
      assert.equal((events.at(-1) as any).status, 'complete');
      const disk = await inspectBlueprint(filename, { format: 'sment', maxBufferedEntryBytes: 0, mode: 'recover' });
      const fromDisk = [];
      for await (const event of disk.streamRegion(entry)) fromDisk.push(event);
      assert.deepEqual(fromDisk, events);
      const stop = new AbortController();
      stop.abort();
      const cancelled = disk.streamRegion(entry, stop.signal);
      assert.equal((await cancelled.next()).value?.status, 'cancelled');
      assert.equal((await cancelled.next()).done, true);
      const interrupt = new AbortController();
      const readChunks = ZipStreamIndex.prototype.readChunks;
      try {
        ZipStreamIndex.prototype.readChunks = async function* () {
          interrupt.abort();
          throw new DOMException('aborted', 'AbortError');
        };
        const interrupted = disk.streamRegion(entry, interrupt.signal);
        assert.equal((await interrupted.next()).value?.status, 'cancelled');
        assert.equal((await interrupted.next()).done, true);
      } finally { ZipStreamIndex.prototype.readChunks = readChunks; }
      zip.deleteFile(entry);
      fs.writeFileSync(filename, zip.toBuffer());
      const missing = [];
      for await (const event of manifest.streamRegion(entry)) missing.push(event);
      assert.equal((missing[0] as any).diagnostics[0].code, 'E_CONFLICT');
      fs.unlinkSync(filename);
      const deleted = [];
      for await (const event of disk.streamRegion(entry)) deleted.push(event);
      assert.equal((deleted[0] as any).diagnostics[0].code, 'E_IO');
      const abort = new AbortController();
      abort.abort();
      assert.equal((await inspectBlueprint(filename, { signal: abort.signal })).end.status, 'cancelled');
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});
