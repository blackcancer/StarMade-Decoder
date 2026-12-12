/** @fileoverview Run each mode in an isolated process. See docs/geometry.md. */
import { createHash } from 'node:crypto';
import { serialize, deserialize } from 'node:v8';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
const [mode, folder] = process.argv.slice(2);
const sdk = await import(process.env.SDK ?? '../dist/index.js');
const directory = mkdtempSync(join(tmpdir(), 'geometry-'));
const pool = mode === 'workers' ? new sdk.GeometryPool(2) : undefined;
const cache =
  mode === 'cache' || mode === 'disk'
    ? new sdk.SegmentCache({ directory, memoryBytes: mode === 'disk' ? 0 : 8388608, diskBytes: 8388608 })
    : undefined;
async function measure() {
  const events = [];
  const start = performance.now();
  const stream =
    mode === 'base'
      ? sdk.streamBlueprintFolder(folder, { tagFactories: sdk.createTagFactories() })
      : sdk.streamGeometry(folder, { pool, cache });
  let first;
  for await (const event of stream) {
    if (event.kind === 'segment') first ??= performance.now() - start;
    events.push(event);
  }
  const total = performance.now() - start;
  assert.equal(events.at(-1).status, 'complete');
  return { events, first, total };
}
const median = (values) => values.sort((a, b) => a - b)[values.length >> 1];
try {
  const cold = await measure();
  const first = [],
    total = [];
  for (let i = 0; i < 15; i++) {
    const run = await measure();
    first.push(run.first);
    total.push(run.total);
  }
  const rss = process.resourceUsage().maxRSS / 1024;
  const hot = await measure();
  assert.deepEqual(hot.events, cold.events);
  const segments = cold.events.filter((e) => e.kind === 'segment');
  const blocks = segments.reduce((n, s) => n + s.blockCount, 0);
  const bytes = segments.reduce((n, s) => n + s.words.byteLength, 0);
  const hash = createHash('sha256');
  const ordered = [...cold.events.filter((e) => e.kind === 'entity'), ...segments];
  if (process.env.REFERENCE) {
    const reference = await import(process.env.REFERENCE);
    const expected = [];
    for await (const event of reference.streamBlueprintFolder(folder, {
      tagFactories: reference.createTagFactories(),
    })) {
      if (event.kind === 'end') assert.equal(event.status, 'complete');
      else expected.push(event);
    }
    const normalized = [
      ...expected.filter((e) => e.kind === 'entity'),
      ...expected.filter((e) => e.kind === 'segment'),
    ];
    assert.deepEqual(structuredClone(ordered.map(({ resources, ...v }) => v)), structuredClone(normalized));
  }
  for (const event of ordered) {
    const { resources, ...value } = event;
    if (event.kind === 'segment') {
      delete value.words;
      hash.update(event.words);
    }
    if (event.kind === 'segment')
      hash.update(
        JSON.stringify(Object.fromEntries(Object.entries(value).sort()), (_, v) =>
          typeof v === 'bigint' ? v.toString() : v,
        ),
      );
  }
  const result = {
    mode,
    folder,
    blocks,
    segments: segments.length,
    bytes,
    segmentHash: hash.digest('hex'),
    rss,
    first: cold.first,
    cold: cold.total,
    warmFirst: median(first),
    warm: median(total),
    bps: Math.round((blocks * 1000) / median(total)),
  };
  result.fullBytes = serialize(ordered.map(({ resources, ...v }) => v)).length;
  if (mode !== 'base') {
    const capture = async (events) =>
      sdk.captureGeometry(
        folder,
        (async function* () {
          yield* events;
        })(),
      );
    const base = await capture(cold.events);
    const next = await capture(hot.events);
    result.fullRevisionBytes = serialize({ kind: 'full', revision: base }).length;
    const last = [...next.segments.values()].at(-1);
    last.words[last.words.findIndex((w) => w & 8191)] ^= 0x100000;
    const diff = [],
      apply = [];
    for (let i = 0; i < 101; i++) {
      const start = performance.now();
      const delta = sdk.diffGeometry(base, next);
      const mid = performance.now();
      const restored = sdk.applyGeometry(base, delta);
      diff.push(mid - start);
      apply.push(performance.now() - mid);
      if (!i) {
        assert.deepEqual(restored, next);
        assert.equal(delta.entities.length, 0);
        assert.equal(delta.patches.length, 1);
        assert.equal(delta.patches[0].pairs.byteLength, 8);
        result.deltaBytes = serialize(delta).length;
        assert.deepEqual(sdk.applyGeometry(base, deserialize(serialize(delta))), next);
      }
    }
    result.diff = median(diff);
    result.apply = median(apply);
  }
  console.log(JSON.stringify(result));
} finally {
  await pool?.close();
  rmSync(directory, { recursive: true, force: true });
}
