# StarMade-3D integration report

The geometry API is available from the package root starting with version 2.5.0.
Use Node.js ESM on the loader side. Keep the original streaming functions
for applications that need parent segments before child metadata, recovery
mode, or a single segment from a remote range adapter.

## Entry points

All imports come from `starmade-decoder`. TypeScript surface, abbreviated to
the application-facing members:

```ts
declare function streamGeometry(source: string, options?: GeometryOptions):
  AsyncGenerator<BlueprintStreamEvent>
declare class GeometryPool {
  constructor(size: number, execArgv?: string[])
  readonly size: number
  close(): Promise<void>
}
declare class SegmentCache {
  constructor(options: { directory: string, memoryBytes: number, diskBytes: number })
  hits: number
  misses: number
}
type GeometryPriority = (target: GeometryTarget) => number | false
declare class GeometrySelection {
  constructor(priority?: GeometryPriority)
  priority: GeometryPriority
}
declare function geometryKey(segment: Pick<BlueprintStreamSegment,
  'entityPath' | 'regionPath' | 'slot'>): string
declare function captureGeometry(scope: string, stream: AsyncIterable<BlueprintStreamEvent>):
  Promise<GeometryRevision>
declare function diffGeometry(base: GeometryRevision | null, next: GeometryRevision,
  receiverId?: string): GeometryUpdate
declare function applyGeometry(base: GeometryRevision | null, update: GeometryUpdate):
  GeometryRevision | null
declare function classifyBlockChange(before: number, after: number):
  'added' | 'removed' | 'modified' | 'unchanged'
```

For [dense SMD3 v2 records](API.md#historical-dense-smd3-v2-records), supply
`createSmd3V2Styles(catalogue)` as `segmentOptions.v2Styles` to blueprint loaders
for historical angle and rail orientations. Available since 2.5.1.
Version 2.5.4 also provides [SMD3 orientation checks](API.md#smd3-orientation-checks).
Use `segmentOptions.orientationContext = Smd3OrientationContext.load(config)`
to include historical definitions, inspect raw angles and flag unresolved IDs.

### Orientation validation on local data

Strict streaming with the installation catalogue and historical fallback
completed for these Trading Guild blueprints. Counts include docked children.

| Blueprint | Segments | Occupied cells | Changed orientations vs. stored index |
| --- | ---: | ---: | ---: |
| B110-11 | 1 | 1,148 | 10 |
| B150-18 | 6 | 4,585 | 33 |
| B130-7 | 3 | 4,722 | 60 |
| B190-21 | 27 | 42,840 | 0 |

An independent numeric unpacker and the SDK produced matching SHA-256
digests of canonical grids in 848 regions from the installation and sample
archives/folders (6,253 v2, 278 v3 and 2,129 v6 segments). The v2 complement
changed 10,859 style-2 and 256 style-6 indices. Both readers retained the raw
index for ambiguous cases. The SDK reported 342 inactive cells lacking a
known style even with history (IDs 287, 288 and 289). Matching bytes cannot
establish their intended rotation. Use a matching historical catalogue to
resolve them. The v4, v5 and v7 orientation checks used synthetic vectors.
These checks cover decoding, not rendered mesh transforms.

## Loading into a renderer

```ts
import { GeometryPool, GeometrySelection, SegmentCache, streamGeometry,
  type GeometryPriority } from 'starmade-decoder'
import type { MessagePort } from 'node:worker_threads'

const cache = new SegmentCache({
  directory: '/var/tmp/my-private-geometry-cache',
  memoryBytes: 32 * 1024 ** 2, diskBytes: 512 * 1024 ** 2,
})
const pool = new GeometryPool(2)
const selection = new GeometrySelection()

// Called by the host when visibility, camera position or the region of interest changes.
function changeView(score: GeometryPriority) {
  selection.priority = score
}

async function load(path: string, port: MessagePort, signal: AbortSignal) {
  for await (const event of streamGeometry(path, {
    pool, cache, selection, signal, workingBytes: 2 * 1024 ** 2,
    onProgress: ({segments, pending, skipped}) => console.log(segments, pending, skipped),
  })) {
    if (event.kind === 'segment') {
      port.postMessage(event, [event.words.buffer as ArrayBuffer])
      // Ownership moved to the receiver. Await a renderer credit here to bound its queue.
    } else {
      port.postMessage(event)
    }
  }
}
// Reuse across sequential loads. At application shutdown, await pool.close().
```

Omit `pool` for direct decoding. The loader reads blueprint folders, ZIP32
`.sment` files or individual `.smd3` regions, including server-database DATA
files. A standalone region has an empty entity path and a basename region path.
Supply the correct stable scope per source. Standalone files contain no external
entity or attachment metadata. The SDK does not infer a docking graph from
filenames. Use a stable source snapshot for multi-file loads. Reads check file
identity during record access but the filesystem provides no scene transaction.
Legacy SMD0–2 require migration.

Built-in Tag factories are active. Blueprint entities arrive in traversal order
before geometry, with full paths, parents, offsets, metadata, texts, logic,
block mappings and resource names. Preserve those fields separately from the
block buffers. Structured cloning transmits data, including BigInt and typed
arrays. Keep SDK class instances on the loader side when methods are needed.
Never JSON-round-trip the stream.

Each segment owns exactly 32,768 unsigned words (128 KiB). Use
`x + (y << 5) + (z << 10)` within the segment. The low 13 bits identify the
block, bits 13–19 hold health, 20 active, 21–25 orientation and 26–31 extra.
Preserve all bits even on air cells and keep the signed BigInt timestamp.
Stored segment coordinates and header versions are delivered unchanged.
Legacy records use the existing canonical SDK layout. Use editing documents
for original file bytes. Apply transforms, meshing, LOD and visibility in the
renderer. There is no Three.js dependency.

### Selection and backpressure

```ts
import type { GeometryTarget } from 'starmade-decoder'

function updateSelection(inArea: (t: GeometryTarget) => boolean,
  visible: (t: GeometryTarget) => boolean, distance: (t: GeometryTarget) => number) {
  changeView(t => {
    if (!t.origin) return 0
    if (!inArea(t)) return false
    return (visible(t) ? 1_000_000 : 0) - distance(t)
  })
}
```

The host evaluates bounds in each entity's local grid. The region callback
has no slot and covers a 512-cube. A segment has a slot and covers a 32-cube.
`origin` is the minimum block coordinate derived from the standard region
filename and shifted table address. Treat this as a scheduling hint. Names
without a coordinate suffix have no hint. Include intersecting regions even
when their minimum corner lies outside the area. Higher finite scores run
first, with stable ties. Region ordering controls table reads and breaks ties
between segments. Segment scores rank the selected jobs globally.

Return false to discard work. Replace the callback to rescore pending jobs
between batches. Already dispatched jobs may finish, but rejected results are
discarded. A new stream is needed to restore discarded work. The initial scan
indexes selected tables before decoding. ZIP compression requires full
inflation and CRC checking of each selected member. Selected members spool
to temporary storage until iterator cleanup. Account for up to maxTotalBytes
of temporary disk separately from the cache.

Consume through the terminal event. Only `complete` can establish a revision.
`partial` signals filtered work, `cancelled` follows AbortSignal cancellation,
and `error` carries diagnostics. Breaking a for-await loop releases resources
without a terminal event. Cancellation is cooperative at I/O, batch and
delivery boundaries. A running synchronous decode can finish. Progress reports
delivered segments, remaining scheduled segments and discarded regions or
segments. The host should throttle UI updates and downstream message queues.

Each pool serves one stream at a time, with 1–32 reusable lanes. Keep default
worker arguments in deployed builds. Each lane transfers a dedicated input
buffer and returns its word buffer by ownership transfer. The per-stream
`workingBytes` allowance defaults to 8 MiB and reserves 512 KiB per active
lane, limiting concurrency. This covers record and grid buffers. Worker heaps,
file indexes, retained events, metadata, the cache and renderer queues are
additional. `maxBlocks` counts all indexed cells in selected regions before
segment filtering (default 16,777,216). Other bounds include `maxInputBytes`,
`maxEntryBytes`, `maxTotalBytes`, `maxMetadataBytes`, `maxCentralDirectoryBytes`,
`maxEntries`, `maxEntities`, `maxDepth` and `maxTagNodes`. Use
`segmentOptions.sideNormals` for SINGLE_SIDE_EDGE and
`segmentOptions.legacyV7ZlibBigEndian` only for known legacy SDK inputs.

### Cache ownership

Use one writer per trusted private cache directory outside game files. Zero
disables a tier. The RAM budget covers retained word bytes. Disk entries take
131,108 bytes each plus filesystem overhead. Access refreshes eviction order
within the session. A new process indexes existing files. Each lookup still
reads the bounded source record. SHA-256 covers record bytes, header version,
normalized decoding options, cache schema and host byte order. Changed records
miss individually. Unreferenced keys age out under the budget. A separate
digest binds the filename, count and words. Missing, truncated and damaged
entries are rebuilt by atomic replacement. Cache hits return independent grids.
An unwritable cache can fail a stream. Retry without it. Checksums detect
accidental damage and do not authenticate an untrusted cache.

## Differential delivery

```ts
import { applyGeometry, captureGeometry, diffGeometry, streamGeometry,
  type GeometryRevision, type GeometryUpdate } from 'starmade-decoder'

async function prepare(source: string, base: GeometryRevision | null, acknowledged: string) {
  const scope = JSON.stringify(['scene-v1', source, 'canonical-default'])
  const next = await captureGeometry(scope, streamGeometry(source, { cache }))
  const update = diffGeometry(base, next, acknowledged)
  return { next, update }
}
function receive(current: GeometryRevision | null, update: GeometryUpdate) {
  const next = applyGeometry(current, update)
  if (next === null) throw new Error('Request a full revision')
  return next // acknowledge next.id after the renderer accepts it
}
```

Include the source identity, options, mappings and protocol version in the
scope. Both sides retain immutable snapshots. Capture consumes the complete
stream and retains its buffers. Never transfer those buffers away while using
the revision. Send trusted structured-clone messages. Only sparse patch
`pairs.buffer` can be transferred directly while keeping both snapshots.
Full snapshots and replacements share retained storage and require cloning
if the sender keeps that storage. The sender falls back to a full snapshot on
missing base, scope mismatch or stale acknowledgement. An omitted receiver
ID assumes the sender's base. The receiver rejects a mismatched delta with
null. Revision IDs identify captures, not content hashes.

Maps use complete entity paths and `geometryKey` for slots. Apply
`removedEntities`, `removedSegments`, entity upserts, whole-grid replacements
and sparse patches. A replacement with a new key adds a segment. A patch
contains the new header and alternating unsigned index and replacement word.
Use `classifyBlockChange(previous.words[index], word)` to classify each edit.
A header-only patch has no pairs. At half the grid changed, sending a complete
grid costs no more than pairs. Changed entities include their own docking data
and nested paths distinguish identically named attachments. Invalidate affected
descendant transforms in the renderer when a parent changes.

Only the differences travel. Building a new snapshot still reads the source
and compares metadata and grids. Applying a patch copies each affected grid
once and shares unchanged values. Track sender and receiver memory separately.

## Measurements for StarMade-3D

Linux x64, Intel Haswell virtual CPU, Node 20.20.2, 2026-12-12. Baseline
is the pre-change 2.4.0 build of `streamBlueprintFolder` with local factories.
The two inputs are unchanged. Each has two entities. Isanth Type-PNR-25-B
has 3,200 occupied blocks in 4 segments. Trade Outpost has 29,992 in 20.
The application's 199 and 185 LOD figures were supplied by the caller and
are outside this measurement.

Three separate processes per input and mode. Times in milliseconds are the
median of three first loads or of three within-process medians over 15
subsequent loads. Cold means a new process after imports, empty SDK cache
and lazy worker startup. OS page cache was left intact. Total runs through
iterator cleanup and includes file I/O, metadata and decoding. First measures
time to receive one grid. RSS is the **highest** process high-water mark
across the three runs, including workers, retained initial events and V8.
Rate uses occupied blocks divided by warm total. No network or GPU is involved.
[Raw measurements](geometry-results.json) include all 30 process summaries.

| Input | Mode | Cold first | Cold total | Warm first | Warm total | Peak RSS MiB | Warm blocks/s |
|---|---|---:|---:|---:|---:|---:|---:|
| Isanth | 2.4.0 | 52.62 | 69.13 | 8.92 | 20.32 | 84.7 | 157,453 |
| Isanth | Direct | 62.19 | 66.14 | 16.81 | 20.90 | 84.3 | 153,126 |
| Isanth | 2 workers | 129.52 | 134.50 | 18.03 | 19.64 | 110.8 | 162,923 |
| Isanth | Disk | 78.44 | 86.44 | 17.96 | 21.98 | 82.1 | 145,608 |
| Isanth | RAM + disk | 61.61 | 72.31 | 16.21 | 17.37 | 82.2 | 184,283 |
| Trade Outpost | 2.4.0 | 52.33 | 93.50 | 11.58 | 35.79 | 129.4 | 837,997 |
| Trade Outpost | Direct | 71.47 | 100.81 | 19.32 | 39.84 | 126.9 | 752,866 |
| Trade Outpost | 2 workers | 147.73 | 181.10 | 22.79 | 46.45 | 192.0 | 645,747 |
| Trade Outpost | Disk | 87.93 | 191.82 | 25.80 | 54.30 | 109.3 | 552,355 |
| Trade Outpost | RAM + disk | 67.78 | 117.59 | 17.48 | 27.04 | 112.4 | 1,109,138 |

Direct and worker runs omit caches. Disk uses an 8 MiB disk budget. RAM +
disk adds 8 MiB of RAM. Both cache runs decode inline. The extra initial
metadata and table scan delays first delivery. Warm total with RAM caching
fell 14.6% and 24.4% respectively. Disk-only hits cost more than decoding
these records. Worker startup and messaging dominate the small scenes.
RSS depends on garbage collection. Treat the observed peaks as process
measurements, not guarantees.

### Transfer, edits and parity

The 2.4.0 stream already used compact words. Both paths carry 524,288 bytes
and 2,621,440 bytes of grids respectively. A transfer list moves ownership
without shrinking payloads. Each worker also receives the original bounded
record. The table below reports actual Node V8 serialized sizes in bytes at
the consumer boundary. Full events include metadata and omit the terminal
event and manifest-only resource list. Full revisions include maps, IDs and
resources. The example changes only the active bit of the first occupied
cell in the final attached segment in memory. Costs are medians over 101
diff/apply operations per process, then across three direct-mode processes.
They exclude capture, serialization, IPC and renderer work.

| Input | 2.4.0 full events | New full events | Full revision | Delta | Pair bytes | Diff ms | Apply ms |
|---|---:|---:|---:|---:|---:|---:|---:|
| Isanth | 547,205 | 547,205 | 548,381 | 503 | 8 | 1.045 | 0.117 |
| Trade Outpost | 2,850,522 | 2,850,522 | 2,853,419 | 497 | 8 | 6.758 | 0.094 |

Wire size varies with the serializer and numeric representation. Delta sizes
in the worker runs were 524 and 518 bytes. The SDK asserts deep equality of
the reconstructed scene after a V8 round trip. Every measured mode matched
the original build on all words, timestamps, headers, entity paths, parents,
offsets, mappings, text and metadata after normalizing event order and
excluding the additional resource lists. Segment digests match across runs.
Reopening the cache in a fresh instance returned all 4 and 20 records as
hits. Additional checks against the existing streams matched 221 segments
and 80 entities in the Firestorm archive and four segments in a live
server-database region.

### Reproduce

Build the baseline from v2.4.0 in a separate directory with its dependencies.
Set `BASE` to its absolute dist/index.js file. Build the working tree and run
the following from the SDK repository three times. The reference checks are
outside timed sections and after RSS sampling.

```bash
npm run build
for source in '/srv/StarMade/blueprints/Isanth Type-PNR-25-B' \
              '/srv/StarMade/blueprints-stations/shop/Trade Outpost'
do
  SDK="$BASE" node scripts/benchmark-geometry.mjs base "$source"
  for mode in direct workers disk cache
  do
    REFERENCE="$BASE" node scripts/benchmark-geometry.mjs "$mode" "$source"
  done
done
```

Local qualification passed with 1,682 tests, zero pending, 32,400 lines and
10,692 branches covered across 148 files. The unchanged per-file gate runs via
`STARMADE_TEST_DIR=/srv/StarMade npm run coverage:check`. Source boundary,
JSDoc, TypeScript, isolated installed package and binary interoperability
checks passed.

### Recommended rollout

1. Keep the 2.4.0 stream for first-visible latency on these two scenes. Test
   direct scheduled loading with the RAM tier for repeated views. Compare
   warm time to a usable frame and CPU stalls separately.
2. Reuse workers across larger loads when main-thread responsiveness matters.
   Start at two and measure peak RSS and time to first frame. Avoid creating
   a new pool per camera change.
3. Filter entire regions before decompression. Supply the camera, visibility
   and area-of-interest logic from StarMade-3D. Bound the delivery queue.
4. Retain a complete acknowledged revision for live edits. Rebuild only
   affected meshes, including neighbors of edited boundary cells. Keep
   partial camera loads separate from this complete revision. Validate
   end-to-end rendering and LOD counts in StarMade-3D.
