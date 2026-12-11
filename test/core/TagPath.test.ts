/** @fileoverview Ordered Tag inspection and immutable replacement contracts. */
import assert from 'node:assert/strict';
import { Tags, walkTags, tagAt, replaceTagAt } from '../../src/index.js';

describe('Tag paths', () => {
  it('keeps duplicates, anonymous fields, long values and bytes in wire order', () => {
    const root = Tags.struct('root', [Tags.long('same', 9n), Tags.long('same', 10n),
      Tags.list(null, [Tags.byteArray(null, Buffer.of(255)), Tags.byteArray(null, Buffer.of(5))])]);
    assert.deepEqual([...walkTags(root)].map(entry => entry.path), [[], [0], [1], [2], [2, 0], [2, 1]]);
    assert.equal(tagAt(root, [1])!.getLong(), 10n);
    assert.deepEqual([...tagAt(root, [2, 0])!.getByteArray()], [255]);
    assert.equal(tagAt(root, [3]), undefined);
    assert.throws(() => tagAt(root, [-1]), { code: 'E_RANGE' });
    const edited = replaceTagAt(root, [1], Tags.long('different', 20n));
    assert.equal(tagAt(edited, [1])!.name, 'same');
    assert.equal(tagAt(edited, [1])!.getLong(), 20n);
    assert.equal(tagAt(root, [1])!.getLong(), 10n);
    assert.equal(replaceTagAt(Tags.int(null, 3), [], Tags.int(null, 4)).getInt(), 4);
    assert.throws(() => replaceTagAt(root, [3], Tags.int(null, 4)), { code: 'E_RANGE' });
    assert.throws(() => replaceTagAt(root, [1], Tags.int(null, 4)), { code: 'E_FORMAT' });
    assert.throws(() => [...walkTags(root, { maxDepth: 0 })], { code: 'E_LIMIT' });
    assert.throws(() => [...walkTags(root, { maxNodes: 1 })], { code: 'E_LIMIT' });
  });
});
