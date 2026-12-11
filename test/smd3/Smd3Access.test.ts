/** @fileoverview Range adapters read only the SMD3 table and selected segment. */
import assert from 'node:assert/strict';
import { readSmd3SegmentAt, streamSmd3, writeSmd3, emptySmd3File, emptySegment, setBlock } from '../../src/index.js';
import { HEADER_SIZE } from '../../src/smd3/Smd3Parser.js';

function region(): Buffer {
  const seg = emptySegment();
  setBlock(seg, 0, 0, 0, { type: 11, active: false, hp: 127, orientation: 0 });
  return writeSmd3({ ...emptySmd3File(), segments: [seg] });
}
function usedSlot(bytes: Buffer): number {
  for (let i = 0; i < 4096; i++) if (bytes.readUInt16BE(4 + i * 4)) return i;
  throw new Error('Empty fixture');
}

describe('SMD3 range access', () => {
  it('decodes an individual slot and streams the same records from the same source', async () => {
    const bytes = region(), slot = usedSlot(bytes);
    const reads: [number, number][] = [];
    const source = { size: bytes.length, async readAt(offset: number, length: number) {
      reads.push([offset, length]);
      return bytes.subarray(offset, offset + length);
    } };
    const selected = await readSmd3SegmentAt(source, slot);
    assert.deepEqual(reads[0], [0, HEADER_SIZE]);
    assert.equal(reads.length, 2);
    const events = [];
    for await (const event of streamSmd3(source)) events.push(event);
    assert.deepEqual(selected, events[0]);
    assert.equal(events.at(-1)?.kind, 'end');
    assert.equal(await readSmd3SegmentAt(source, slot ^ 1), null);
  });

  it('reports adapter, terminal, table and resource failures explicitly', async () => {
    const bytes = region(), slot = usedSlot(bytes), entry = 4 + slot * 4;
    const source = (size = bytes.length) => ({ size,
      async readAt(offset: number, length: number) { return bytes.subarray(offset, offset + length); } });
    await assert.rejects(readSmd3SegmentAt(source(), 4096), { code: 'E_RANGE' });
    await assert.rejects(readSmd3SegmentAt(source(), slot, { maxInputBytes: 0 }), { code: 'E_LIMIT' });
    await assert.rejects(readSmd3SegmentAt(source(0), slot), { code: 'E_TRUNCATED' });
    await assert.rejects(readSmd3SegmentAt(source(HEADER_SIZE), slot), { code: 'E_TRUNCATED' });
    await assert.rejects(readSmd3SegmentAt(source(), slot, { maxBlocks: 0 }), { code: 'E_LIMIT' });
    await assert.rejects(readSmd3SegmentAt(source(), slot, { maxSegments: 0 }), { code: 'E_LIMIT' });
    const short = { size: bytes.length, async readAt() { return Buffer.of(1); } };
    await assert.rejects(readSmd3SegmentAt(short, slot), { code: 'E_TRUNCATED', offset: 0 });
    const controller = new AbortController();
    const failing = { size: bytes.length, async readAt() { controller.abort(); return bytes; } };
    for await (const event of streamSmd3(failing, { signal: controller.signal })) {
      assert.equal(event.kind, 'end');
      if (event.kind === 'end') assert.equal(event.status, 'cancelled');
    }
    await assert.rejects(readSmd3SegmentAt(source(), slot, { signal: controller.signal }), { name: 'AbortError' });
    const alternative = 4 + (slot ^ 1) * 4;
    bytes.copy(bytes, alternative, entry, entry + 2);
    await readSmd3SegmentAt(source(), slot);
    bytes.copy(bytes, alternative + 2, entry + 2, entry + 4);
    await assert.rejects(readSmd3SegmentAt(source(), slot), { code: 'E_FORMAT', message: /Duplicate/ });
    bytes.writeInt16BE(-1, entry);
    await assert.rejects(readSmd3SegmentAt(source(), slot), { code: 'E_FORMAT' });
    bytes.writeInt16BE(1, entry);
    bytes.writeUInt16BE(2, entry + 2);
    await assert.rejects(readSmd3SegmentAt(source(), slot), { code: 'E_FORMAT' });
    bytes.writeUInt16BE(0xffff, entry + 2);
    await assert.rejects(readSmd3SegmentAt(source(), slot), { code: 'E_FORMAT' });
  });
});
