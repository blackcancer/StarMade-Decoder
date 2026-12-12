/** @fileoverview Isolated 2.3/2.4 comparisons. Run from the repository root with a compiled baseline path. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import { resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import AdmZip from 'adm-zip';

const [, script, entry, scenario, mode] = process.argv;
const workloads = ['inventory', 'counts', 'relations', 'subtitles', 'tag', 'model', 'factions', 'blueprint', 'zip', 'catalogue', 'xml', 'workers'];
if (!scenario) {
  const versions = [resolve(entry), fileURLToPath(new URL('../dist/index.js', import.meta.url))];
  for (const name of workloads.filter(n => !process.env.ONLY || process.env.ONLY.split(',').includes(n))) {
    const stats = versions.map((version, index) => JSON.parse(execFileSync(process.execPath,
      ['--expose-gc', script, version, name, String(index)], { encoding: 'utf8' })));
    assert.equal(stats[0].digest, stats[1].digest, name);
    let serial;
    if (name === 'workers') {
      serial = JSON.parse(execFileSync(process.execPath, ['--expose-gc', script, versions[1], name, '0'], { encoding: 'utf8' }));
      assert.equal(serial.digest, stats[1].digest);
    }
    console.log(JSON.stringify({ name, before: stats[0], after: stats[1], serial, speedup: stats[0].ms / stats[1].ms }));
  }
  process.exit(0);
}
const sdk = await import(pathToFileURL(resolve(entry)));
sdk.registerAllFactories();
const range = (n, fn) => Array.from({ length: n }, (_, i) => fn(i));
const file = 'samples/FACTIONS.fac';
const digest = value => sdk.documentRevision(Buffer.isBuffer(value) ? value : Buffer.from(JSON.stringify(value)));
let run, pool;
let project = value => value;
if (scenario === 'inventory' || scenario === 'counts') {
  const stacks = range(1000, i => [i, new sdk.ItemStack(i, 1 + i % 99, 2)]);
  stacks[101][1] = sdk.ItemStack.special(101, { type: -9, id: 1, subId: -1, payload: sdk.Tags.byteArray(null, Buffer.of(7, 0, 255)) });
  stacks[102][1] = sdk.ItemStack.grouped(102, 'mix', [{ type: 1, count: 4 }, { type: 2, count: 9 }]);
  const input = sdk.Inventory.fromTag(new sdk.Inventory(new Map(stacks)).toTag());
  const edits = range(100, slot => ({ slot, item: new sdk.ItemStack(slot, 3, 5) }));
  if (scenario === 'counts') run = () => range(1000, i => input.countOf(i % 110));
  else {
    run = () => {
      const plan = sdk.prepareInventoryPatch(input, edits);
      return [plan, plan.apply(input)];
    };
    project = ([plan, output]) => [plan.expectedRevision, plan.changes, digest(sdk.writeTo(output.toTag()))];
  }
} else if (scenario === 'relations') {
  const manager = new sdk.FactionManager(0, new Map(), range(1000, i => new sdk.FactionRelation(i, i + 1, 1)), 1n);
  run = () => range(2000, i => [manager.getRelation(i % 1000 + 1, i % 1000)?.relation, manager.getRelationsOf(i % 1000).length]);
} else if (scenario === 'subtitles') {
  const doc = new sdk.SubtitleDocument(range(10000, i => ({ startMs: 5 * i, endMs: 5 * i + 8, lines: [String(i)] })));
  run = () => range(500, i => doc.at(44000 + i));
} else if (scenario === 'tag') {
  const root = sdk.Tags.struct('wide', range(100000, i => sdk.Tags.int(null, i)));
  run = () => sdk.writeTo(root);
} else if (scenario === 'model') {
  const { TagModelFile } = await import(new URL('./core/TagModelFile.js', pathToFileURL(resolve(entry))));
  const bytes = fs.readFileSync(file);
  run = () => TagModelFile.fromBuffer(bytes);
  project = model => [digest(model.toBuffer()), digest(sdk.writeTo(model.root))];
} else if (scenario === 'factions') {
  const data = fs.readFileSync(file);
  run = () => sdk.FactionManager.fromBuffer(data);
  project = model => [digest(model.toBuffer()), digest(model.withLastUpdate(42n).toBuffer())];
} else if (scenario === 'blueprint') {
  const archive = new AdmZip();
  archive.addFile('Ship/header.smbph', Buffer.alloc(36));
  const segments = range(8, i => {
    const segment = sdk.emptySegment(i * 32);
    segment.lastChanged = 42n;
    sdk.setBlock(segment, 0, 0, 0, sdk.BlockState.create(5).toJSON());
    return segment;
  });
  archive.addFile('Ship/DATA/Ship.0.0.0.smd3', sdk.writeSmd3({ ...sdk.emptySmd3File(), segments }));
  archive.addFile('Ship/extra.bin', Buffer.alloc(1024 * 1024));
  for (const e of archive.getEntries()) e.header.time = new Date(2020, 0, 1);
  const bytes = archive.toBuffer();
  const edit = { entityPath: 'Ship', position: { x: 0, y: 0, z: 0 }, block: sdk.BlockState.create(6) };
  run = () => sdk.prepareBlueprintPatch(bytes, [edit]);
  project = plan => [plan.changes, plan.resources, plan.diagnostics, digest(plan.apply(bytes))];
} else if (scenario === 'zip') {
  const { BlueprintZip } = await import(new URL('./smd3/BlueprintZip.js', pathToFileURL(resolve(entry))));
  const archive = new AdmZip();
  archive.addFile('Ship/unchanged', Buffer.alloc(16 * 1024 * 1024, 7));
  archive.addFile('Ship/edit', Buffer.of(0));
  for (const e of archive.getEntries()) e.header.time = new Date(2020, 0, 1);
  const zip = new BlueprintZip(archive.toBuffer());
  const entries = zip.getEntries();
  entries.set('Ship/edit', Buffer.of(3));
  run = () => zip.toBuffer(entries);
} else if (scenario === 'catalogue' || scenario === 'xml') {
  const config = sdk.BlockConfig.load(sdk.SMToolConfig.fromData({ starmadeDir: process.env.STARMADE_TEST_DIR ?? '/srv/StarMade' }));
  const edits = config.all.slice(0, 100).map(({ id }) => ({ id, update: { name: 'Updated ' + id } }));
  if (scenario === 'xml') run = () => Buffer.from(config.toXml());
  else {
    run = () => {
      const plan = sdk.prepareCataloguePatch(config, edits);
      return [plan, plan.apply(config)];
    };
    project = ([plan, output]) => [plan.expectedRevision, plan.changes, digest(Buffer.from(output.toXml()))];
  }
} else {
  const files = [file, 'samples/CATALOG.cat', 'samples/ENTITY_SHIP_Traders Homerl110.ent', 'samples/TRADING.tag'];
  if (mode === '1') pool = new sdk.DocumentPool(2);
  run = async () => {
    if (!pool) return files.map(path => sdk.openDocument(path).toBuffer());
    const out = [];
    for (let i = 0; i < files.length; i += 2) {
      const pair = await Promise.all(files.slice(i, i + 2).map(path => pool.run({ path, operation: 'roundtrip' })));
      for (const result of pair) {
        assert.ok(result.ok);
        out.push(Buffer.from(result.bytes.buffer, result.bytes.byteOffset, result.bytes.byteLength));
      }
    }
    return out;
  };
  project = outputs => outputs.map(digest);
}
const times = [];
let output;
// Amortize scheduler noise on the short, wide-tree writer and avoid forcing
// collection between its individual calls. Both versions use the same loop.
const iterations = scenario === 'tag' ? 10 : 1;
for (let i = 0; i < 9; i++) {
  output = undefined;
  global.gc();
  const start = performance.now();
  for (let j = 0; j < iterations; j++) output = await run();
  times.push((performance.now() - start) / iterations);
}
const peakMiB = process.resourceUsage().maxRSS / 1024;
await pool?.close();
console.log(JSON.stringify({ cold: times[0], ms: times.slice(2).sort((a,b) => a - b)[3], peakMiB, digest: digest(project(output)) }));
