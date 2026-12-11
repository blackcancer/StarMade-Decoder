/** @fileoverview Block field introspection and per-field validation for consumers. */
import assert from 'node:assert/strict';
import { BLOCK_DEFINITION_SCHEMA, BlockConfig, BlockDefinition, describeBlockDefinition, validateBlockDefinitionUpdate } from '../../src/index.js';

describe('Block definition editor fields', () => {
  it('preserves lexical XML properties and detaches both projections', () => {
    const xml = '<Config><Element><Block name="Example" icon="0" textureId="0" type="17"><Ext format="a">001</Ext></Block></Element></Config>';
    const block = BlockConfig.fromXml(xml).getById(17)!;
    const record = block.toXmlNode();
    assert.deepEqual(record.Ext, { '#text': '001', '@_format': 'a' });
    (record.Ext as any)['#text'] = 'edited';
    assert.equal((block.toXmlNode().Ext as any)['#text'], '001');
    const data = describeBlockDefinition(block);
    assert.deepEqual(data.extraProperties, block.extraProperties);
    (data.metadata as any).door = true;
    assert.equal(block.metadata.door, false);
    assert.equal(BLOCK_DEFINITION_SCHEMA.hp.max, 2147483647);
    assert.equal(BLOCK_DEFINITION_SCHEMA.name.optional, false);
    assert.equal(BLOCK_DEFINITION_SCHEMA['metadata.collisionDefault'].nullable, true);
  });

  it('validates changed fields and leaves legacy values on unrelated fields intact', () => {
    const block = BlockDefinition.create({ id: 17, name: 'Example' });
    const valid = validateBlockDefinitionUpdate(block, { hp: 100, textureIds: [1], transparent: true, price: undefined,
      metadata: { door: true, collisionDefault: null, effectArmor: { em: 0.1 } } });
    assert.equal(valid.ok, true);
    if (valid.ok) assert.equal(valid.value.metadata.effectArmor.em, 0.1);
    const invalid = validateBlockDefinitionUpdate(block, { hp: -1, mass: Infinity, name: ' ', textureIds: '', metadata: { effectArmor: [], door: 1 },
      extraProperties: null, invalid: 'x' } as any);
    assert.equal(invalid.ok, false);
    if (!invalid.ok) assert.deepEqual(invalid.diagnostics.map(d => d.field),
      ['hp', 'mass', 'name', 'textureIds', 'metadata.effectArmor', 'metadata.door', 'extraProperties', 'invalid']);
    assert.throws(() => validateBlockDefinitionUpdate(block, null as any), { code: 'E_FORMAT' });
    assert.throws(() => validateBlockDefinitionUpdate(block, 'x' as any), { code: 'E_FORMAT' });
    assert.throws(() => validateBlockDefinitionUpdate(block, [] as any), { code: 'E_FORMAT' });
    assert.equal(validateBlockDefinitionUpdate(block, { hp: 3.2 }).ok, false);
    assert.equal(validateBlockDefinitionUpdate(block, { hp: 0x80000000 }).ok, false);
    assert.equal(validateBlockDefinitionUpdate(block, { name: 'New', extraProperties: false } as any).ok, false);
    const collections = validateBlockDefinitionUpdate(block, {
      lightSourceColor: [0, 0, 0, 1], metadata: {
        controlledBy: ['CORE'], consistence: [{ type: 'HULL', count: 1 }],
        collisionDefault: { type: 'CUBE', slab: 0, styleId: 0 },
        detailedCollisionForAstronautMode: { type: 'CUBE', slab: 0, styleId: 0 },
      },
    });
    assert.equal(collections.ok, true);
    const invalidMembers = validateBlockDefinitionUpdate(block, {
      lightSourceColor: [1, 1], textureIds: [1.5], metadata: { consistence: [null, { type: 'HULL', count: 0 }] },
    } as any);
    assert.equal(invalidMembers.ok, false);
    assert.equal(validateBlockDefinitionUpdate(block, { metadata: { collisionDefault: { type: 'CUBE' } } } as any).ok, false);
    for (const ingredient of [{ type: '', count: 1 }, { type: 'x', count: 0.1 }, { type: 'x', count: 0 }, { type: 0, count: 1 }]) {
      assert.equal(validateBlockDefinitionUpdate(block, { metadata: { consistence: [ingredient] } } as any).ok, false);
    }
    for (const patch of [
      { metadata: { controlledBy: [1] } }, { lightSourceColor: [0, Infinity, 0, 0] },
      { lightSourceColor: [0, 'x', 0, 0] }, { description: '\u0000' },
      { extraProperties: { A: Infinity } }, { extraProperties: { A: '\u0000' } },
      { extraProperties: { A: Symbol() } }, { extraProperties: { '@_bad name': 'x' } },
      { extraProperties: { A: Array(5000).fill(0) } },
      { extraProperties: { constructor: 'no' } },
    ]) assert.equal(validateBlockDefinitionUpdate(block, patch as any).ok, false);
    const cycle: Record<string, unknown> = {};
    cycle.Next = cycle;
    assert.equal(validateBlockDefinitionUpdate(block, { extraProperties: cycle }).ok, false);
    assert.equal(validateBlockDefinitionUpdate(block, { extraProperties: { Ext: { '#text': 'x',
      '@_name': 'ƒ', Item: [1, false, null] } } }).ok, true);
  });
});
