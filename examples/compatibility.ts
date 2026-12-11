/** @fileoverview Small synthetic Decoder fixtures and a consumer-side compatibility check. */
import assert from 'node:assert/strict';
import {
  BlockState, BlueprintArchive, BlueprintDocument, BlueprintEntity, Inventory, ItemStack,
  Tags, describeMetaObject, emptySegment, emptySmd3File, openDocument, parseSmbph, parseSmbpm, prepareInventoryPatch,
  setBlock, streamSmd3, tryOpenDocument, writeSmd3, writeTo,
} from 'starmade-decoder';

/** Stable expectations consumers can use when upgrading their Decoder dependency. */
export const expected = {
  serverSectorSize: 5000,
  tagLong: 9223372036854775807n,
  inventoryCount: 2,
  journalText: 'Synthetic logbook',
  segmentBlockType: 5,
  parent: 'Fixture',
  child: 'ATTACHED_0',
} as const;

/** Builds reproducible compact fixtures without a StarMade installation. */
export function createFixtures() {
  const seg = emptySegment();
  seg.lastChanged = 42n;
  setBlock(seg, 0, 0, 0, BlockState.create(expected.segmentBlockType).toJSON());
  const region = writeSmd3({ ...emptySmd3File(), segments: [seg] });
  const point = { x: 0, y: 0, z: 0 };
  const makeEntity = (name: string) => new BlueprintEntity({
    name, header: parseSmbph(Buffer.alloc(36)), meta: null, logic: null,
    offset: point, worldOffset: point, segments: [], children: [],
  });
  const root = makeEntity(expected.parent);
  root.children.push(makeEntity(expected.child));
  root.meta = parseSmbpm(Buffer.from([0, 0, 0, 0, 1])).withDockingEntries([{
    name: `${expected.parent}/${expected.child}`, posX: 0, posY: 0, posZ: 0,
    sizeX: 0, sizeY: 0, sizeZ: 0, style: 0, orientation: 0, offset: point,
  }]);
  root.segments.push({ ...emptySmd3File(), segments: [seg] });
  const blueprint = BlueprintDocument.fromArchive(new BlueprintArchive(root)).toBuffer();
  const entity = writeTo(Tags.struct('fixture', [Tags.long('identity', expected.tagLong)]));
  const config = Buffer.from('SECTOR_SIZE = 5000\n');
  const inventory = Inventory.EMPTY.set(new ItemStack(3, expected.segmentBlockType, expected.inventoryCount))
    .set(ItemStack.special(4, { id: 21, type: -11, subId: -1, payload: Tags.string(null, expected.journalText) }));
  return { region, blueprint, entity, config, inventory };
}

/** Exercises high-level SDK behaviors against the installed package and its declarations. */
export async function assertDecoderCompatibility() {
  const fixture = createFixtures();
  const config = openDocument(fixture.config, { format: 'server-config' });
  assert.equal(config.document.getNumber('SECTOR_SIZE'), expected.serverSectorSize);
  assert.deepEqual(config.toBuffer(), fixture.config);
  const entity = openDocument(fixture.entity, { format: 'tag', filename: 'fixture.ent' });
  assert.equal(entity.document.root.getStruct()[0].getLong(), expected.tagLong);
  assert.deepEqual(entity.toBuffer(), fixture.entity);
  const archive = openDocument(fixture.blueprint, { format: 'sment' });
  assert.equal(archive.document.root.children[0].name, expected.child);
  assert.deepEqual(archive.toBuffer(), fixture.blueprint);
  const invalid = tryOpenDocument(fixture.entity.subarray(0, 1), { filename: 'truncated.ent' });
  assert.equal(invalid.ok, false);
  if (!invalid.ok) assert.equal(invalid.diagnostic.path, 'truncated.ent');

  const patch = prepareInventoryPatch(fixture.inventory, [{ slot: 3, item: new ItemStack(3, 5, 3) }]);
  assert.equal(patch.changes[0].before?.count, expected.inventoryCount);
  assert.equal(patch.apply(fixture.inventory).get(3)?.count, 3);
  const journal = describeMetaObject(fixture.inventory.get(4)!);
  assert.equal(journal?.category, 'logbook');
  assert.equal(journal?.status, 'ready');
  assert.equal(journal?.properties.text, expected.journalText);
  const geometry = [];
  for await (const event of streamSmd3(fixture.region)) geometry.push(event);
  const [segment, end] = geometry;
  assert.ok(segment?.kind === 'segment');
  assert.equal(segment.words[0] & 8191, expected.segmentBlockType);
  assert.ok(end?.kind === 'end');
  assert.equal(end.status, 'complete');
}
