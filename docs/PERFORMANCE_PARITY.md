# Performance qualification with identical input and output

## 2.4.0 compared with 2.3.0

Linux x86-64, Node 20.20.2, 12 December 2026. The baseline uses commit
`839b5c9`, which has the same production sources as tag `v2.3.0`.
Each workload and version runs in a fresh process. Times are medians of
seven samples after two warmups, with explicit GC before each sample.
The wide Tag writer uses ten consecutive calls per sample and reports
time per call. Peak resident memory is Linux `process.resourceUsage().maxRSS`
in MiB, including Node, loaded fixtures, startup and all nine samples.
Retained model size was not measured separately.
The shared host was under variable load. Ratios describe these inputs.

| Operation | 2.3.0 ms | 2.4.0 ms | Speedup | Peak MiB before | Peak MiB after |
| --- | ---: | ---: | ---: | ---: | ---: |
| Prepare and apply 100 inventory edits, 1,000 slots | 538.92 | 6.45 | 83.5× | 106.1 | 69.7 |
| 1,000 count queries on the same inventory | 26.87 | 0.32 | 84.1× | 74.8 | 70.2 |
| 2,000 pair and adjacency queries, 1,000 relations | 220.71 | 1.85 | 119.2× | 78.3 | 69.7 |
| 500 lookups near the end of 10,000 SBV cues | 106.15 | 2.08 | 51.0× | 77.1 | 70.2 |
| Write one STRUCT of 100,000 anonymous INTs | 21.34 | 11.10 | 1.92× | 121.8 | 100.9 |
| Open FACTIONS.fac as an internal TagModelFile | 40.76 | 23.43 | 1.74× | 83.8 | 72.4 |
| Open FACTIONS.fac as a FactionManager | 81.38 | 59.18 | 1.38× | 99.3 | 93.2 |
| Prepare a one-cell .sment patch, eight segments | 361.69 | 213.09 | 1.70× | 183.5 | 149.5 |
| Rewrite one ZIP entry beside 16 MiB unchanged | 7.39 | 3.62 | 2.04× | 151.7 | 134.1 |
| Prepare and apply 100 catalogue edits, 1,516 blocks | 1,215.14 | 15.17 | 80.1× | 304.7 | 228.4 |
| Serialize the same XML catalogue to UTF-8 | 617.28 | 49.01 | 12.59× | 255.3 | 230.0 |
| Four sequential file round trips on both versions | 124.27 | 78.26 | 1.59× | 103.7 | 92.9 |
| Same four files, 2.4.0 using two workers | 124.27 | 57.05 | 2.18× | 103.7 | 171.2 |

### First use and trade-offs

- The inventory fixture includes an opaque metadata Tag and a grouped stack.
  The first 100-edit batch took 495.1 → 27.8 ms. The first catalogue batch
  took 1,422.2 → 560.0 ms. Subsequent batches reuse the original revision.
  The timed portion includes revision checks and preview generation. Output
  serialization for parity checks runs separately.
- The first XML export took 844.2 → 886.0 ms in this run. Subsequent exports
  reuse fragments per live block definition. The 12.59× result applies to
  repeated serialization. XML fragments and lazy indexes cost additional
  retained memory while their model remains reachable.
- Region and ZIP fixtures are synthetic and deterministic. The archive patch
  still opens and validates the input. It renders once and checks regenerated
  headers. Explicit segment options or custom Tag factories retain a full
  reopen of the output. The ZIP comparison times only the rewrite on an
  already opened archive. Both versions reuse unchanged compressed records.
- Workers processed FACTIONS.fac, CATALOG.cat, a ship and TRADING.tag.
  Compared with **2.4.0 sequential**, two warm workers improved throughput
  by 1.37× and raised peak RSS by 78.3 MiB. The first batch took 649.0 ms
  with workers and 158.1 ms sequentially. The pool is opt-in. Prefer
  sequential opening for a single small batch or a tight memory budget.
- The benchmark compares SHA-256 digests of the results including serialized
  output, previews and diagnostics where applicable. Independent differential
  checks compare 100 inventory batches (56 accepted and 44 rejected), 24
  catalogue batches, four nested archive edits and six real save files. New
  segment timestamps are fixed in the test so the input clock is identical.
  A subsequent fix sorted newly added regions in parent-first order. The
  one-cell timing above edits an existing region and predates that ordering fix.
  Differential checks and the coverage run include the fix.
  The archive comparison includes resource order, changes and diagnostics.

### Reproduce

Build the baseline in a separate checkout with its locked dependencies.
From the 2.4.0 checkout, use an installation with the same block configuration
for both versions. Set `ONLY=tag,model` to select individual workloads.

```sh
npm run build
node scripts/check-sdk-parity.mjs /path/to/2.3.0/dist/index.js
STARMADE_TEST_DIR=/srv/StarMade node scripts/benchmark-sdk.mjs /path/to/2.3.0/dist/index.js
```

## 2.2.3 compared with 2.2.2

Node 20.20.2 on Linux x86-64, pinned to one logical CPU. Timings are
medians from 15 paired measurements after five warmup pairs. The
execution order alternates within each pair.

| Workload | 2.2.2 | 2.2.3 | Ratio |
| --- | ---: | ---: | ---: |
| Read a 50 KiB ASCII string via modified UTF | 2.293 ms | 0.016 ms | 144× |
| Write a 50 KiB ASCII string via modified UTF | 0.490 ms | 0.098 ms | 5.0× |
| Encode all 47 region segments with portable LZ4 | 54.45 ms | 25.88 ms | 2.10× |
| Write the entire region with `writeSmd3` | 160.17 ms | 66.63 ms | 2.40× |

The script compares the encoded string, all 47 compressed segments, the entire
region and the reserialized faction Tag byte for byte. Additional differential
checks against 2.2.2 covered 2,048 inputs each for LZ4 and modified UTF. The
ASCII results apply to the string codec. Full faction reads showed no
repeatable gain. The CPU profile attributes about 22% of full faction load
time to tree validation and 17% to garbage collection. SMC1 transfer uses the
existing wire encoding.

Qualification with `STARMADE_TEST_DIR=/srv/StarMade` passed 1,632 tests
and covered 30,215 lines and 9,844 branches in 132 source files, with no
skips. The isolated package and independent wire and LZ4 checks passed.

```sh
npm run build
node scripts/benchmark-wire-hotpaths.mjs /path/to/2.2.2/dist/index.js
```

## 2.2.2 compared with 2.2.1

This pass compares Decoder 2.2.2 with 2.2.1 using the same API entry points,
file buffers and codec settings. Node 20.20.2 on Linux x86-64, 13 paired
measurements after three warmups. Each pair alternates execution order. The
median is reported. The native addon is the same build for both sides.

| Workload | 2.2.1 | 2.2.2 | Ratio |
| --- | ---: | ---: | ---: |
| Load editable `FACTIONS.fac` | 74.25 ms | 68.57 ms | 1.08× |
| Repeated export of the same faction revision | 25.05 ms | 0.023 ms | ~1,110× |
| Edit faction timestamp then export | 94.64 ms | 46.16 ms | 2.05× |
| Load compact SMD3 v6, 47 segments | 65.93 ms | 34.09 ms | 1.93× |
| Load compact SMD3 v7, portable | 77.02 ms | 50.92 ms | 1.51× |
| Load compact SMD3 v7, native | 16.55 ms | 14.88 ms | 1.11× |
| Repeated portable save after changing one slot | 1.74 ms | 0.71 ms | 2.46× |
| Compress eight SMC1 frames | 3.00 ms | 2.76 ms | Within run variation |
| Decompress the same SMC1 batch | 1.68 ms | 1.65 ms | Within run variation |

Repeated exports reuse private buffers. They always return detached copies.
The portable compact SMD3 document invalidates its cached output after each
staged replacement. The native or caller-supplied codec still runs for edited
exports, since caller-supplied codec output is not assumed to be deterministic.
Retaining a cache costs one encoded buffer per live cached revision. The
repeated-export timings do not represent first exports or arbitrary edits.

The benchmark checks the edited faction and SMD3 files byte for byte and
verifies identical decoded segment words and metadata. The SMC1 batch is
30,766 bytes in both builds. A staging-copy experiment did not produce a
repeatable compression improvement and was dropped. Identical transfer bytes
require the same bandwidth on the same connection. Faster transfer in that
case would require a change outside the codec, such as getting those same
bytes from a nearer cache or using a faster link.

With both builds compiled and the native extension installed in each, run:

```sh
node --expose-gc scripts/benchmark-parity.mjs /path/to/2.2.1/dist/index.js
```
