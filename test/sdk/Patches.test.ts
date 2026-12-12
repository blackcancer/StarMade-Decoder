/** @fileoverview Public patch preview, reference checks and staged write conflicts. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import AdmZip from 'adm-zip';
import {
  BlockConfig, BlockDefinition, BlockState, BlueprintDocument, BlueprintLogic,
  BlueprintHeader, parseSmbph, writeSmbph,
  Inventory, ItemStack, Tags, writeTo, documentRevision, emptySegment, emptySmd3File,
  parseSmbpm, prepareBlueprintPatch, prepareCataloguePatch, prepareInventoryPatch,
  prepareBlueprintBlockRemap, publishDocumentPatch, setBlock, validateBlueprintReferences, writeSmbpl, writeSmbpm, writeSmd3,
} from '../../src/index.js';

/** Independent ZIP fixture with two occupied sectors and dangling references. */
function fixture(includeChild = true) {
  const zip = new AdmZip();
  const first = emptySegment(), second = emptySegment(32);
  setBlock(first, 0, 0, 0, BlockState.create(5).toJSON());
  setBlock(second, 0, 0, 0, BlockState.create(5).toJSON());
  const region = writeSmd3({ ...emptySmd3File(), segments: [first, second] });
  const file = 'Ship/DATA/Ship.0.0.0.smd3';
  const zero = { x: 0, y: 0, z: 0 };
  const logic = new BlueprintLogic({ structureVersion: 0, controllerCount: 0, controllers: [],
    links: [{ fromX: 0, fromY: 0, fromZ: 0, type: 5, targets: [zero] },
      { fromX: 5, fromY: 0, fromZ: 0, type: 5, targets: [{ x: 7, y: 0, z: 0 }] },
      { fromX: 6, fromY: 0, fromZ: 0, type: 0, targets: [{ x: 8, y: 0, z: 0 }] }] });
  const meta = parseSmbpm(Buffer.from([0, 0, 0, 0, 1])).withDockingEntries([
    { name: 'Ship/ATTACHED_2', posX: 0, posY: 0, posZ: 0, sizeX: 0, sizeY: 0, sizeZ: 0, style: 0, orientation: 0, offset: zero },
  ]);
  zip.addFile('Ship/header.smbph', writeSmbph(new BlueprintHeader({
    ...parseSmbph(Buffer.alloc(36)), blockCountByType: [{ type: 6, count: 1 }],
  })));
  if (includeChild) zip.addFile('Ship/ATTACHED_2/header.smbph', Buffer.alloc(36));
  zip.addFile(file, region);
  zip.addFile('Ship/logic.smbpl', writeSmbpl(logic));
  zip.addFile('Ship/meta.smbpm', writeSmbpm(meta));
  zip.addFile('Ship/notes.bin', Buffer.of(21));
  return { bytes: zip.toBuffer(), region, file };
}

describe('SDK prepared patches', () => {
  it('previews inventory updates and preserves immutable originals', () => {
    const original = Inventory.EMPTY.set(new ItemStack(1, 2, 4));
    const patch = prepareInventoryPatch(original, [
      { slot: 1, item: new ItemStack(1, 2, 5) }, { slot: 0, item: new ItemStack(0, 6, 2) },
      { slot: 0, item: null }, { slot: 2, item: new ItemStack(2, 3, 5) },
    ]);
    assert.deepEqual(patch.changes.map(c => [c.slot, c.before?.count, c.after?.count]), [[1, 4, 5], [2, undefined, 5]]);
    assert.equal(patch.apply(original).get(1)?.count, 5);
    assert.equal(original.get(1)?.count, 4);
    assert.throws(() => patch.apply(Inventory.EMPTY), { code: 'E_CONFLICT' });
    assert.throws(() => prepareInventoryPatch(original, [{ slot: 1, item: null }], 0), { code: 'E_LIMIT' });
    assert.throws(() => prepareInventoryPatch(original, [{ slot: 2, item: new ItemStack(1, 2, 1) }]), { code: 'E_FORMAT' });
  });

  it('validates catalogue updates and emits detached field previews', () => {
    const config = BlockConfig.fromBlocks([BlockDefinition.create({ id: 5, name: 'A' }), BlockDefinition.create({ id: 6, name: 'B' })]);
    const patch = prepareCataloguePatch(config, [{ id: 5, update: { name: 'Renamed' } }, { id: 6, update: null }]);
    assert.deepEqual(patch.changes.map(c => [c.before?.name, c.after?.name]), [['A', 'Renamed'], ['B', undefined]]);
    assert.equal(patch.apply(config).size, 1);
    assert.throws(() => prepareCataloguePatch(config, [{ id: 9, update: null }]), { code: 'E_RANGE' });
    assert.throws(() => prepareCataloguePatch(config, [{ id: 5, update: { id: 6 } }]), { code: 'E_RANGE' });
    assert.throws(() => prepareCataloguePatch(config, [{ id: 5, update: { hp: -1 } }]), { field: 'hp' });
    assert.throws(() => prepareCataloguePatch(config, [{ id: 5, update: null }], 0), { code: 'E_LIMIT' });
    const newBlock = BlockDefinition.create({ id: 10, name: 'C' });
    const addition = prepareCataloguePatch(config, [{ id: 10, update: newBlock }]);
    assert.equal(addition.changes[0].before, null);
    assert.equal(addition.apply(config).getById(10), newBlock);
  });

  it('previews changed resources and bad references while retaining untouched sectors', () => {
    const { bytes, region, file } = fixture();
    const position = { x: 0, y: 0, z: 0 };
    const catalogue = BlockConfig.fromBlocks([]);
    const issues = validateBlueprintReferences(BlueprintDocument.fromSment(bytes), { config: catalogue });
    assert.ok(issues.some(issue => issue.code === 'header-count' && issue.actual === 2));
    assert.ok(issues.some(issue => issue.code === 'unknown-block'));
    assert.ok(issues.some(issue => issue.code === 'control-source'));
    assert.ok(validateBlueprintReferences(BlueprintDocument.fromSment(fixture(false).bytes))
      .some(issue => issue.code === 'docking-target'));
    assert.throws(() => validateBlueprintReferences(BlueprintDocument.fromSment(bytes), { maxIssues: 0 }), { code: 'E_LIMIT' });
    const edit = { entityPath: 'Ship', position, block: BlockState.create(6) };
    const patch = prepareBlueprintPatch(bytes, [edit]);
    assert.deepEqual([...patch.resources].sort(), [file, 'Ship/header.smbph']);
    assert.equal(patch.changes[0].before & 8191, 5);
    assert.equal(patch.changes[0].after & 8191, 6);
    assert.ok(patch.diagnostics.some(issue => issue.code === 'control-target' && issue.actual === 6));
    const applied = patch.apply(bytes);
    assert.notDeepEqual(applied, bytes);
    const changed = BlueprintDocument.fromSment(applied).files;
    assert.deepEqual(changed.get('Ship/notes.bin'), Buffer.of(21));
    assert.deepEqual(changed.get(file)!.subarray(-48 * 1024), region.subarray(-48 * 1024));
    assert.throws(() => patch.apply(applied), { code: 'E_CONFLICT' });
    assert.throws(() => prepareBlueprintPatch(bytes, [{ ...edit, entityPath: 'Missing' }]), { code: 'E_RANGE' });
    assert.throws(() => prepareBlueprintPatch(bytes, [edit], { maxEdits: 0 }), { code: 'E_LIMIT' });
    assert.deepEqual(prepareBlueprintPatch(bytes, [edit, { ...edit, block: BlockState.create(5) },
      { ...edit, block: BlockState.create(5) }]).apply(bytes), bytes);
  });

  it('checks on-disk revision under a lock and preserves permissions and no-ops', () => {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'decoder-patch-'));
    const filename = path.join(tmp, 'Ship.sment');
    try {
      const { bytes } = fixture();
      fs.writeFileSync(filename, bytes, { mode: 0o640 });
      const patch = prepareBlueprintPatch(bytes, [{ entityPath: 'Ship', position: { x: 0, y: 0, z: 0 }, block: BlockState.create(6) }]);
      fs.mkdirSync(filename + '.lock');
      assert.throws(() => publishDocumentPatch(filename, patch), { code: 'E_CONFLICT' });
      fs.rmdirSync(filename + '.lock');
      const originalInode = fs.statSync(filename).ino;
      publishDocumentPatch(filename, prepareBlueprintPatch(bytes, []));
      assert.equal(fs.statSync(filename).ino, originalInode);
      assert.throws(() => publishDocumentPatch(filename, { expectedRevision: documentRevision(bytes), changes: [],
        apply: () => Buffer.alloc(bytes.length + 1) }, bytes.length), { code: 'E_LIMIT' });
      assert.throws(() => publishDocumentPatch(filename, { expectedRevision: documentRevision(bytes), changes: [],
        apply: () => { fs.writeFileSync(filename, Buffer.of(2)); return Buffer.of(1); } }), { code: 'E_CONFLICT' });
      fs.writeFileSync(filename, bytes);
      publishDocumentPatch(filename, patch);
      assert.deepEqual(fs.readFileSync(filename), patch.apply(bytes));
      assert.equal(fs.statSync(filename).mode & 0o777, 0o640);
      assert.throws(() => publishDocumentPatch(filename, patch), { code: 'E_CONFLICT' });
      assert.throws(() => publishDocumentPatch(path.join(tmp, 'missing', 'file'), patch), { code: 'ENOENT' });
      const alias = path.join(tmp, 'alias');
      fs.symlinkSync(tmp, alias);
      assert.throws(() => publishDocumentPatch(path.join(alias, 'Ship.sment'), patch), { code: 'E_IO' });
      const mkdir = fs.mkdirSync;
      try {
        fs.mkdirSync = (() => { throw Object.assign(new Error('permission'), { code: 'EACCES' }); }) as typeof fs.mkdirSync;
        assert.throws(() => publishDocumentPatch(filename, patch), { code: 'EACCES' });
      } finally { fs.mkdirSync = mkdir; }
    } finally { fs.rmSync(tmp, { recursive: true, force: true }); }
  });

  it('applies only approved in-range mappings and exposes references needing review', () => {
    const { bytes } = fixture();
    const matched = (sourceId: number, targetId: number) => ({ status: 'matched' as const, sourceId, targetId, name: 'Hull' });
    const patch = prepareBlueprintBlockRemap(bytes, [matched(5, 6), matched(7, 8)]);
    assert.equal(patch.changes.length, 2);
    assert.equal(patch.changes[0].after & 8191, 6);
    assert.ok(patch.diagnostics.some(issue => issue.code === 'control-target'));
    assert.deepEqual(prepareBlueprintBlockRemap(bytes, [matched(5, 5)]).apply(bytes), bytes);
    assert.throws(() => prepareBlueprintBlockRemap(bytes, [{ status: 'missing-target', name: 'x', sourceId: 5 }]), { code: 'E_CONFLICT' });
    for (const plan of [[matched(0, 6)], [matched(5, 0)], [matched(5, 6), matched(5, 7)], [matched(5, 6), matched(7, 6)]]) {
      assert.throws(() => prepareBlueprintBlockRemap(bytes, plan), { code: 'E_CONFLICT' });
    }
  });
});

describe('Transaction parity', () => {
  it('orders edits, validates intermediate capacity and preserves opaque bytes', () => {
    const group = ItemStack.grouped(1, 'test', [{ type: 4, count: 2 }, { type: 5, count: 3 }]);
    const special = ItemStack.special(2, { type: -9, id: 1, subId: -1, payload: Tags.byteArray(null, Buffer.of(0, 255)) });
    const first = new Inventory(new Map([[1, group], [2, special]]), 2);
    const original = Inventory.fromTag(first.toTag(), { maxSlots: 2 });
    assert.equal(prepareInventoryPatch(original, []).apply(original), original);
    const extra = new ItemStack(3, 5, 6);
    assert.throws(() => prepareInventoryPatch(original, [{ slot: 3, item: extra }, { slot: 1, item: null }]), { code: 'E_LIMIT' });
    assert.throws(() => original.withEdits([{ slot: 3, item: { slot: 3 } as ItemStack }]), { code: 'E_FORMAT' });
    const patch = prepareInventoryPatch(original, [{ slot: 1, item: new ItemStack(1, 4, 0) },
      { slot: 3, item: extra }, { slot: 2, item: special }]);
    const changed = patch.apply(original);
    assert.deepEqual(writeTo(changed.toTag()), writeTo(original.remove(1).set(extra).set(special).toTag()));
    assert.deepEqual(patch.changes.map(c => c.slot), [1, 3]);
    assert.deepEqual(original.byType(42), []);
    original.byType(4).pop();
    assert.deepEqual(original.byType(4).map(stack => stack.slot), [1]);
    assert.equal(changed.countOf(5), 6);
    assert.equal(original.countOf(5), 3);
    const updated = original.withEdits([{ slot: 1, item: new ItemStack(1, 4, 1) }]);
    assert.equal(updated.countOf(4), 1);
    assert.throws(() => patch.apply(updated), { code: 'E_CONFLICT' });
  });
  it('retains the first catalogue value and rebuilds indexes in final order', () => {
    const a = BlockDefinition.create({ id: 1, name: 'A' });
    const b = BlockDefinition.create({ id: 2, name: 'B' });
    const config = BlockConfig.fromBlocks([a, b]);
    assert.equal(prepareCataloguePatch(config, []).apply(config), config);
    const edits = [{ id: 1, update: null }, { id: 1, update: a }, { id: 1, update: { name: 'Last' } }];
    const patch = prepareCataloguePatch(config, edits);
    const final = patch.apply(config);
    assert.equal(patch.changes[0].before?.name, 'A');
    assert.equal(patch.changes[0].after?.name, 'Last');
    assert.equal(final.getByName('last')?.id, 1);
    assert.equal(final.toXml(), config.delete(1).set(a.with({ name: 'Last' })).toXml());
    assert.equal(patch.expectedRevision, documentRevision(Buffer.from(config.toXml())));
    assert.throws(() => patch.apply(final), { code: 'E_CONFLICT' });
  });
  it('agrees with a full archive reload for additions, removals and changed headers', () => {
    const { bytes } = fixture();
    const edits = [{ entityPath: 'Ship', position: { x: 0, y: 0, z: 0 }, block: BlockState.create(0) },
      { entityPath: 'Ship/ATTACHED_2', position: { x: -300, y: 2, z: 0 }, block: BlockState.create(42) },
      { entityPath: 'Ship', position: { x: 300, y: 2, z: 0 }, block: BlockState.create(43) }];
    // Allocating a new segment records the wall clock in its native int64 timestamp.
    const now = Date.now;
    const prepare = () => {
      Date.now = () => 123456789;
      try { return [prepareBlueprintPatch(bytes, edits), prepareBlueprintPatch(bytes, edits, { segmentOptions: {} })]; }
      finally { Date.now = now; }
    };
    const [plan, strict] = prepare();
    assert.deepEqual(plan.apply(bytes), strict.apply(bytes));
    assert.deepEqual(plan.resources, strict.resources);
    const before = BlueprintDocument.fromSment(bytes).toFiles();
    const after = BlueprintDocument.fromSment(plan.apply(bytes)).toFiles();
    assert.deepEqual(plan.resources, [...new Set([...before.keys(), ...after.keys()])].filter(name =>
      !before.get(name)?.equals(after.get(name)!)));
    assert.deepEqual(plan.diagnostics, validateBlueprintReferences(BlueprintDocument.fromSment(plan.apply(bytes))));
    assert.throws(() => prepareBlueprintPatch(bytes, edits, { maxBlocks: 65536 }), { code: 'E_LIMIT' });
  });
});
