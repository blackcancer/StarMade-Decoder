/** @fileoverview Public format routing, per-read factories and bounded file reads. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { gzipSync } from 'node:zlib';
import {
  BlockConfig, BlockDefinition, BlueprintModMappings, ChatChannelManager, RawElement, Tag, Tags, TagType,
  WorldSeedDocument, PersistentObjectDocument, SubtitleDocument, SystemNamesDocument, SkinDocument,
  SerializableTagRegister, createTagFactories, decodeDiagnostic, DecodeError,
  openDocument, probeFormat, tryOpenDocument, writeTo,
} from '../../src/index.js';
import { readDocumentBytes } from '../../src/sdk/Documents.js';
import type { DocumentFormat } from '../../src/index.js';

const sample = (name: string) => fs.readFileSync(path.join('samples', name));
const house = 'BASE_Warehouse_Station';
const texture = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a1ioAAAAASUVORK5CYII=', 'base64');

describe('SDK document entry points', () => {
  it('distinguishes hints, signatures and unknown input without parsing', () => {
    assert.deepEqual(probeFormat(Buffer.alloc(0), 'SERVER.CFG'), { kind: 'format', format: 'server-config', evidence: 'filename' });
    assert.equal(probeFormat(Buffer.alloc(0), 'x.smd3').kind, 'format');
    assert.deepEqual(probeFormat(Buffer.alloc(0), 'ENTITY_SHIP_Synthetic.ent'), { kind: 'format', format: 'ship', evidence: 'filename' });
    assert.equal(probeFormat(Buffer.of(80, 75, 3, 4)).kind, 'ambiguous');
    assert.equal(probeFormat(Buffer.of(80, 75, 5, 6)).kind, 'ambiguous');
    assert.equal(probeFormat(Buffer.of(31, 139)).kind, 'ambiguous');
    assert.equal(probeFormat(Buffer.of(31)).kind, 'unknown');
    assert.equal(probeFormat('samples').kind, 'unknown');
    assert.equal(probeFormat('samples/' + house).kind, 'format');
    assert.equal(probeFormat('samples/FACTIONS.fac').kind, 'format');
    assert.deepEqual(probeFormat('samples/FACTIONS.fac', 'renamed.xml'), { kind: 'format', format: 'xml', evidence: 'filename' });
  });

  it('uses the native and independent per-call Tag registries', () => {
    const native = createTagFactories();
    assert.equal(native.size, 7);
    const bytes = writeTo(Tags.struct(null, [new Tag(TagType.SERIALIZABLE, null, new RawElement(42, Buffer.of(19)))]));
    const factory = { create: (r: import('../../src/index.js').BufferReader) => new RawElement(42, r.readBytes(1)) };
    SerializableTagRegister.set(42, factory);
    try {
      assert.throws(() => openDocument(bytes, { format: 'tag' }), { code: 'E_UNSUPPORTED', field: 'factoryId', offset: 4 });
      const opened = openDocument(bytes, { format: 'tag', tags: { factories: new Map([[42, factory]]) } });
      assert.equal(opened.document.root.getStruct()[0].type, TagType.SERIALIZABLE);
      assert.deepEqual(opened.toBuffer(), bytes);
      assert.equal(createTagFactories(new Map([[0, factory]])).get(0), factory);
    } finally { SerializableTagRegister.register[42] = null; }
    const zipped = gzipSync(writeTo(Tags.int(null, 2)).subarray(2));
    assert.deepEqual(openDocument(zipped, { format: 'tag' }).toBuffer(), zipped);
  });

  it('returns structured errors for unsupported, invalid, missing and over-budget input', () => {
    assert.throws(() => openDocument(Buffer.alloc(0)), { code: 'E_UNSUPPORTED' });
    assert.throws(() => openDocument(Buffer.of(31, 139)), { code: 'E_UNSUPPORTED' });
    assert.throws(() => openDocument(Buffer.alloc(0), { format: 'constructor' as any }), { code: 'E_UNSUPPORTED' });
    assert.throws(() => openDocument(Buffer.alloc(0), { format: 'blueprint-folder' }), { code: 'E_FORMAT' });
    assert.throws(() => openDocument(Buffer.alloc(1), { format: 'seed', maxInputBytes: 0 }), { code: 'E_LIMIT' });
    assert.throws(() => openDocument('samples/FACTIONS.fac', { maxInputBytes: 2 }), { code: 'E_LIMIT' });
    const missing = tryOpenDocument('missing-file.ent');
    assert.equal(missing.ok, false);
    if (!missing.ok) assert.equal(missing.diagnostic.code, 'E_IO');
    const invalid = tryOpenDocument(Buffer.of(0xff), { filename: 'server.cfg' });
    assert.equal(invalid.ok, false);
    if (!invalid.ok) assert.equal(invalid.diagnostic.path, 'server.cfg');
    const badPlainTag = tryOpenDocument(Buffer.from([0, 0, 0x7f]), { filename: 'bad.ent' });
    assert.equal(badPlainTag.ok, false);
    assert.deepEqual(tryOpenDocument(Buffer.from('SECTOR_SIZE = 3000'), { format: 'server-config' }).ok, true);
    const config = openDocument(Buffer.from('SECTOR_SIZE = 3000'), { format: 'server-config' });
    assert.match(config.toBuffer(config.document.set('SECTOR_SIZE', 6000)).toString(), /6000/);
    assert.throws(() => openDocument(Buffer.alloc(1), { format: 'tag' }), { code: 'E_TRUNCATED', offset: 0 });
    assert.throws(() => openDocument(Buffer.from([0, 0, 0, 99]), { format: 'smbph' }),
      { code: 'E_UNSUPPORTED', field: 'headerVersion', version: 99, offset: 0 });
    assert.equal(decodeDiagnostic(Object.assign(new RangeError('x'), { code: 'E_TRUNCATED' })).code, 'E_FORMAT');
    assert.deepEqual(decodeDiagnostic(1).message, '1');
    assert.deepEqual(decodeDiagnostic(new DecodeError('E_FORMAT', 'x', { version: 5, path: 'a', format: 'smd3', offset: 0, field: 'word' })),
      { code: 'E_FORMAT', message: 'x', version: 5, path: 'a', format: 'smd3', offset: 0, field: 'word' });
  });

  it('routes native document families to their codecs', function () {
    this.timeout(60000);
    const binary = (type: DocumentFormat, name: string) => openDocument(sample(name), { format: type });
    for (const [type, name] of [
      ['catalog', 'CATALOG.cat'], ['trading', 'TRADING.tag'], ['faction', 'FACTIONS.fac'],
      ['simulation', 'SIMULATION_STATE.sim'], ['floating-items', 'FLOATING_ITEMS_ARCHIVE.ent'], ['npc-factions', 'NPCFACTIONS_0_0_0.tag'],
      ['player-state', 'ENTITY_PLAYERSTATE_InitSysRev.ent'], ['player-character', 'ENTITY_PLAYERCHARACTER_InitSysRev.ent'],
      ['ship', 'ENTITY_SHIP_Traders Homerl110.ent'], ['station', 'ENTITY_SPACESTATION_NPC-HOMEBASE_4_4_4.ent'],
      ['shop-station', 'ENTITY_SHOP_1749949195316.ent'],
    ] as const) {
      const opened = binary(type, name);
      assert.equal(opened.format, type);
      assert.deepEqual(opened.toBuffer(), sample(name));
    }
    assert.equal(binary('floating-rock', 'ENTITY_SHIP_Traders Homerl110.ent').format, 'floating-rock');
    const sky = new ChatChannelManager(0, []).toBuffer();
    assert.deepEqual(openDocument(sky, { format: 'chat-channels' }).toBuffer(), sky);
    for (const ext of ['smbph', 'smbpl', 'smbpm', 'smbmm'] as const) {
      const resource = ext === 'smbmm' ? 'modmappings' : ext === 'smbph' ? 'header' : ext === 'smbpl' ? 'logic' : 'meta';
      assert.equal(binary(ext, `${house}/${resource}.${ext}`).format, ext);
    }
    const template = binary('smtpl', '8-Bit-4-Wide-NOR Gate RAM Module-12x12x16-00.smtpl');
    assert.ok(template.toBuffer().length);
    const region = fs.readdirSync('samples/' + house + '/DATA')[0];
    assert.deepEqual(binary('smd3', `${house}/DATA/${region}`).toBuffer(), sample(`${house}/DATA/${region}`));
    const skin = SkinDocument.create({ mainDiffuse: texture, helmetDiffuse: texture, mainEmission: texture, helmetEmission: texture }).toBuffer();
    assert.deepEqual(openDocument(skin, { format: 'smskin' }).toBuffer(), skin);
    const files = [
      ['seed', new WorldSeedDocument(-2n).toBuffer()], ['smdat', new PersistentObjectDocument([]).toBuffer()],
      ['sbv', new SubtitleDocument([{ startMs: 0, endMs: 1, lines: ['test'] }]).toBuffer()], ['system-names', new SystemNamesDocument([]).toBuffer()],
      ['smbmm', new BlueprintModMappings([]).toBuffer()], ['xml', Buffer.from('<Config/>')],
      ['server-config', Buffer.from('SECTOR_SIZE = 5000\n')],
    ] as const;
    for (const [format, bytes] of files) assert.deepEqual(openDocument(bytes, { format }).toBuffer(), bytes, format);
    const xml = BlockConfig.fromBlocks([BlockDefinition.create({ id: 8, name: 'Test' })]).toXml();
    assert.equal(openDocument(Buffer.from(xml), { format: 'block-config', blockTypes: new Map([['CUSTOM_BLOCK_8', 8]]) }).document.size, 1);
    assert.ok(openDocument(Buffer.from(xml), { format: 'block-config' }).toBuffer().length);
  });

  it('checks local file identity, bounds, symlinks and folder routing', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'decoder-open-'));
    try {
      const root = path.join(tmp, 'Ship');
      fs.mkdirSync(root);
      fs.writeFileSync(path.join(root, 'header.smbph'), Buffer.alloc(36));
      const opened = openDocument(root);
      assert.equal(opened.format, 'blueprint-folder');
      const archive = opened.toBuffer();
      assert.deepEqual(openDocument(archive, { format: 'sment' }).toBuffer(), archive);
      assert.throws(() => openDocument(root, { blueprint: { maxTotalBytes: 1 } }), { code: 'E_LIMIT' });
      const filename = path.join(root, 'value.seed'), link = path.join(root, 'link.seed');
      fs.writeFileSync(filename, new WorldSeedDocument(7n).toBuffer());
      fs.symlinkSync(filename, link);
      assert.throws(() => probeFormat(link), { code: 'E_FORMAT' });
      assert.throws(() => readDocumentBytes(root, 100), { code: 'E_FORMAT' });
      const read = fs.readSync;
      try {
        fs.readSync = (() => 0) as typeof fs.readSync;
        assert.throws(() => readDocumentBytes(filename, 100), { code: 'E_IO' });
        fs.readSync = ((...args: any[]) => {
          const count = (read as any)(...args);
          fs.appendFileSync(filename, Buffer.of(1));
          return count;
        }) as typeof fs.readSync;
        assert.throws(() => readDocumentBytes(filename, 100), { code: 'E_IO' });
      } finally { fs.readSync = read; }
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });
});
