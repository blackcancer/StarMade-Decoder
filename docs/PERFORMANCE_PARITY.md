# Performance qualification with identical input and output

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
