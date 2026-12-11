/** @fileoverview CLI output, status codes and read-only behavior. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import { SkinDocument, Tags, WorldSeedDocument, writeTo } from '../../src/index.js';
import { runDecoderCli } from '../../src/sdk/Cli.js';

function cli(...args: string[]) {
  let payload: any;
  const code = runDecoderCli(args, text => { payload = JSON.parse(text); });
  return { code, payload };
}

describe('SDK diagnostic CLI', () => {
  it('distinguishes usage, decoder failures and byte differences', function () {
    this.timeout(30000);
    assert.equal(cli('--help').code, 0);
    for (const args of [[], ['bad'], ['inspect'], ['inspect', 'a', 'b'], ['diff', 'a'], ['inspect', 'a', '--bad'],
      ['inspect', 'a', '--format'], ['inspect', 'a', '--format', '--bad'],
      ['inspect', 'a', '--format', 'tag', '--format', 'tag']]) assert.equal(cli(...args).code, 2);
    assert.equal(cli('inspect', 'missing.ent').code, 1);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'decoder-cli-'));
    try {
      const file = path.join(tmp, 'a.seed'), other = path.join(tmp, 'b.seed');
      const bytes = new WorldSeedDocument(19n).toBuffer();
      fs.writeFileSync(file, bytes);
      fs.writeFileSync(other, bytes);
      assert.equal(cli('diff', file, other).payload.equal, true);
      fs.writeFileSync(other, bytes.subarray(0, -1));
      assert.equal(cli('diff', file, other).payload.firstDifference, 7);
      fs.writeFileSync(other, Buffer.alloc(bytes.length));
      assert.equal(cli('diff', file, other).code, 1);
      assert.equal(cli('roundtrip', file).code, 0);
      assert.equal(cli('roundtrip', 'samples/BASE_Warehouse_Station').payload.diagnostic.code, 'E_UNSUPPORTED');
      assert.deepEqual(fs.readFileSync(file), bytes);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });

  it('inspects document-specific details and validates blueprint references', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'decoder-cli-'));
    try {
      function file(name: string, bytes: Uint8Array | string): string {
        const nameOnDisk = path.join(tmp, name); fs.writeFileSync(nameOnDisk, bytes); return nameOnDisk;
      }
      const zip = new AdmZip();
      zip.addFile('Ship/header.smbph', Buffer.alloc(36));
      const archive = file('Ship.sment', zip.toBuffer());
      assert.equal(cli('inspect', archive).payload.detail[0].path, 'Ship');
      assert.equal(cli('validate', archive).code, 0);
      const region = 'samples/ENTITY_SHIP_Isanth Type-Zero B-_1753655196983.0.0.0.smd3';
      zip.addFile('Ship/DATA/Ship.0.0.0.smd3', fs.readFileSync(region));
      assert.equal(cli('validate', file('mismatch.sment', zip.toBuffer())).code, 1);
      assert.equal(cli('inspect', region).payload.format, 'smd3');
      assert.equal(cli('inspect', file('data.ent', writeTo(Tags.long(null, 123n)))).payload.detail.root.value, '123n');
      assert.equal(cli('inspect', file('server.cfg', 'SECTOR_SIZE = 5000')).payload.detail.SECTOR_SIZE, 5000);
      const xml = file('BlockConfig.xml', '<Config/>');
      assert.equal(cli('inspect', xml).payload.detail.blocks, 0);
      assert.equal(cli('inspect', file('world.seed', new WorldSeedDocument(1n).toBuffer())).payload.detail.seed, '1');
      const { payload } = cli('inspect', 'samples/BASE_Warehouse_Station/meta.smbpm');
      assert.equal(payload.format, 'smbpm');
      const factions = cli('inspect', 'samples/FACTIONS.fac');
      assert.equal(factions.code, 0);
      assert.equal(cli('validate', xml).code, 0);
      const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1ioAAAAASUVORK5CYII=', 'base64');
      const skin = SkinDocument.create({ mainDiffuse: png, helmetDiffuse: png, mainEmission: png, helmetEmission: png });
      assert.equal(cli('inspect', file('sample.smskin', skin.toBuffer())).payload.detail.files.length, 4);
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});
