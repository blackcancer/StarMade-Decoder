/** @fileoverview Custom block publication, conflict and failure recovery. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { customBlockPath, readCustomBlockFile, writeCustomBlockFile } from '../../src/config/CustomBlockFile.js';

const withTarget = (run: (file: string, root: string) => void): void => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'custom-block-'));
  try { run(customBlockPath(path.join(root, 'customBlockConfig')), root); }
  finally { fs.rmSync(root, { recursive: true, force: true }); }
};
const conflict = { code: 'E_CONFLICT' };

describe('CustomBlockFile', () => {
  it('creates and atomically replaces XML, preserving existing mode and rejecting stale edits', () => withTarget(file => {
    assert.equal(readCustomBlockFile(file).revision, null);
    const revision = writeCustomBlockFile(file, '<Config/>', null);
    fs.chmodSync(file, 0o640);
    assert.throws(() => writeCustomBlockFile(file, '<Old/>', null), conflict);
    assert.equal(fs.readFileSync(file, 'utf8'), '<Config/>');
    const next = writeCustomBlockFile(file, '<Blocks/>', revision);
    assert.equal(readCustomBlockFile(file).revision, next);
    assert.equal(fs.statSync(file).mode & 0o777, 0o640);
    assert.deepEqual(fs.readdirSync(path.dirname(file)), ['BlockConfigImport.xml']);
  }));

  it('rejects file and directory redirects and an active writer lock', () => withTarget((file, root) => {
    const directory = path.dirname(file);
    fs.symlinkSync(root, directory);
    assert.throws(() => readCustomBlockFile(file), /directory/);
    fs.unlinkSync(directory);
    fs.mkdirSync(directory);
    fs.symlinkSync(path.join(root, 'missing'), file);
    assert.throws(() => writeCustomBlockFile(file, '', null), /regular file/);
    fs.unlinkSync(file);
    fs.mkdirSync(`${file}.lock`);
    assert.throws(() => writeCustomBlockFile(file, '', null), conflict);
    assert.ok(fs.existsSync(`${file}.lock`));
  }));

  it('aborts on concurrent changes and cleans staged data after an I/O failure', () => withTarget(file => {
    const before = writeCustomBlockFile(file, 'old', null);
    const sync = fs.fsyncSync;
    try {
      fs.fsyncSync = fd => { sync(fd); fs.writeFileSync(file, 'outside'); };
      assert.throws(() => writeCustomBlockFile(file, 'new', before), conflict);
      assert.equal(fs.readFileSync(file, 'utf8'), 'outside');
      fs.fsyncSync = () => { throw new Error('injected sync failure'); };
      assert.throws(() => writeCustomBlockFile(file, 'new', readCustomBlockFile(file).revision), /sync failure/);
      assert.equal(fs.readFileSync(file, 'utf8'), 'outside');
      assert.deepEqual(fs.readdirSync(path.dirname(file)), ['BlockConfigImport.xml']);
    } finally { fs.fsyncSync = sync; }
  }));

  it('rejects a creation race and propagates other link and lock errors', () => withTarget(file => {
    const link = fs.linkSync;
    const mkdir = fs.mkdirSync;
    try {
      fs.linkSync = (from, to) => { fs.writeFileSync(to, 'outside'); link(from, to); };
      assert.throws(() => writeCustomBlockFile(file, 'new', null), conflict);
      assert.equal(fs.readFileSync(file, 'utf8'), 'outside');
      fs.unlinkSync(file);
      fs.linkSync = () => { throw new Error('link unavailable'); };
      assert.throws(() => writeCustomBlockFile(file, 'new', null), /link unavailable/);
      fs.mkdirSync = ((name, options) => {
        if (String(name).endsWith('.lock')) throw new Error('lock unavailable');
        return mkdir(name, options);
      }) as typeof fs.mkdirSync;
      assert.throws(() => writeCustomBlockFile(file, 'new', null), /lock unavailable/);
    } finally { fs.linkSync = link; fs.mkdirSync = mkdir; }
  }));

  it('does not trust content changed while its descriptor is being read', () => withTarget(file => {
    writeCustomBlockFile(file, 'old', null);
    const read = fs.readFileSync;
    try {
      fs.readFileSync = ((input, options) => {
        const bytes = read(input, options);
        if (typeof input === 'number') fs.writeFileSync(file, 'different length');
        return bytes;
      }) as typeof fs.readFileSync;
      assert.throws(() => readCustomBlockFile(file), conflict);
    } finally { fs.readFileSync = read; }
  }));
});
