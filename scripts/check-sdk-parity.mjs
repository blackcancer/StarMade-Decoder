/** @fileoverview Differential checks against a separately compiled 2.3.0 tree. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import AdmZip from 'adm-zip';
import * as current from '../dist/index.js';

const previous = await import(pathToFileURL(resolve(process.argv[2])));
const versions = [previous, current];
for (const sdk of versions) sdk.registerAllFactories();
let seed = 240;
function random(n) {
  seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
  return seed % n;
}
function compare(fn) {
  const values = versions.map(sdk => {
    try { return { value: fn(sdk) }; }
    catch (error) {
      if (!(error instanceof sdk.DecodeError)) throw error;
      return { error: error.code, message: error.message };
    }
  });
  assert.deepEqual(values[1], values[0]);
  return values[0];
}
function stack(sdk, slot, kind) {
  switch (kind) {
    case 0: return null;
    case 1: return sdk.ItemStack.special(slot, { type: -11, subId: -1, id: slot,
      payload: sdk.Tags.string('log', 'log\0🙂') });
    case 2: return sdk.ItemStack.grouped(slot, 'group', [{ type: 1, count: 3 }, { type: 2, count: 9 }]);
    default: return new sdk.ItemStack(slot, kind, kind - 3);
  }
}
let accepted = 0;
for (let run = 0; run < 100; run++) {
  const changes = Array.from({ length: 16 }, () => [random(13), random(9)]);
  const result = compare(sdk => {
    const first = new sdk.Inventory(new Map([[0, stack(sdk, 0, 1)], [3, stack(sdk, 3, 2)]]));
    const input = sdk.Inventory.fromTag(first.toTag(), { maxSlots: run % 2 ? 13 : 6 });
    const edits = changes.map(([slot, kind]) => ({ slot, item: stack(sdk, slot, kind) }));
    const plan = sdk.prepareInventoryPatch(input, edits);
    const out = plan.apply(input);
    return [plan.expectedRevision, plan.changes, out.toJSON(), sdk.writeTo(out.toTag()),
      [1, 2, -11, -32768, 0, 8].map(t => [out.countOf(t), out.byType(t).map(s => s.slot)])];
  });
  if (result.value) accepted++;
}
assert.ok(accepted >= 50 && accepted < 100);
for (let run = 0; run < 24; run++) {
  const changes = Array.from({ length: 12 }, () => [random(10) + 1, random(4)]);
  const result = compare(sdk => {
    const create = id => sdk.BlockDefinition.create({ id, name: 'Block ' + id, extraProperties: { Mod: { Value: 'A & B' } } });
    const config = sdk.BlockConfig.fromBlocks(Array.from({ length: 10 }, (_, i) => create(i + 1)));
    const edits = changes.flatMap(([id, kind]) => kind === 0 ? [{ id, update: null }, { id, update: create(id) }] :
      [{ id, update: { name: 'Edit ' + kind + '-' + id, hp: id * kind } }]);
    const plan = sdk.prepareCataloguePatch(config, edits);
    const output = plan.apply(config);
    return [plan.expectedRevision, plan.changes, output.toXml(), output.toBlockTypesProperties()];
  });
  assert.ok(result.value);
}
const archive = new AdmZip();
for (const name of ['Ship', 'Ship/ATTACHED_2']) archive.addFile(name + '/header.smbph', Buffer.alloc(36));
archive.addFile('Ship/extra.bin', Buffer.of(0, 255));
const bytes = archive.toBuffer();
const now = Date.now;
try {
  Date.now = () => 123456789;
  for (const positions of [[0], [300, -300, 0], [1, 2, 3, 1], [4, -5, -300, 300, 0]]) {
    const result = compare(sdk => {
      const plan = sdk.prepareBlueprintPatch(bytes, positions.map((x, i) => ({
        entityPath: i % 2 ? 'Ship' : 'Ship/ATTACHED_2', position: { x, y: 1, z: 2 },
        block: sdk.BlockState.create(5 + i),
      })), { config: sdk.BlockConfig.fromBlocks([]) });
      return [plan.resources, plan.changes, plan.diagnostics, plan.apply(bytes)];
    });
    assert.ok(result.value);
  }
} finally { Date.now = now; }
for (const path of ['FACTIONS.fac', 'CATALOG.cat', 'TRADING.tag', 'ENTITY_SHIP_Traders Homerl110.ent',
  'ENTITY_PLAYERSTATE_InitSysRev.ent', 'ENTITY_PLAYERCHARACTER_InitSysRev.ent']) {
  const file = 'samples/' + path;
  const result = compare(sdk => sdk.openDocument(file).toBuffer());
  assert.deepEqual(result.value, fs.readFileSync(file));
}
console.log('SDK parity passed for 100 inventory batches (' + accepted + ' accepted), 24 catalogues, 4 nested archives and 6 real files.');
