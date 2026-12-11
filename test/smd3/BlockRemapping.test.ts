/** @fileoverview Stable block identities across installations with explicit collisions. */
import assert from 'node:assert/strict';
import { BlockDefinition, BlockConfig, BlueprintModMappings, planBlockIdRemap } from '../../src/index.js';

describe('Block ID remap planning', () => {
  it('resolves namespaces and catalogue names, keeps every collision and reports missing sides', () => {
    const config = (id: number, xmlTypeName: string) => BlockDefinition.create({ id, name: xmlTypeName, xmlTypeName });
    const mod = (id: number, blockName: string) => ({ id, blockName, modName: 'mod' });
    const source = { config: BlockConfig.fromBlocks([config(1, 'CORE'), config(2, 'HULL'), config(4, 'ABSENT')]),
      mods: new BlueprintModMappings([mod(3, 'Extra'), mod(7, 'Unique'), mod(8, 'Outside'), mod(9, 'Invalid')]) };
    const target = { config: BlockConfig.fromBlocks([config(10, 'CORE'), config(11, 'HULL')]),
      mods: new BlueprintModMappings([mod(10, 'Extra'), mod(19, 'Unique'), mod(8192, 'Outside'), mod(-1, 'Invalid')]) };
    assert.deepEqual(planBlockIdRemap([1, 1, 2, 3, 4, 5, 7, 8, 9], source, target).map(v => [v.sourceId, v.status]), [
      [1, 'collision'], [2, 'matched'], [3, 'collision'], [4, 'missing-target'], [5, 'missing-source'], [7, 'matched'],
      [8, 'missing-target'], [9, 'missing-target'],
    ]);
    assert.deepEqual(planBlockIdRemap([1], {}, {}), [{ sourceId: 1, name: null, status: 'missing-source' }]);
    assert.deepEqual(planBlockIdRemap([1, 3], source, {}).map(v => v.status), ['missing-target', 'missing-target']);
    assert.throws(() => planBlockIdRemap([8192], {}, {}), { code: 'E_RANGE' });
  });
});
