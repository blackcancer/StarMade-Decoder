# Tag and ZIP performance qualification

Measured on 2026-12-11 with Node 20.20.2. The baseline uses the packaged
Decoder 2.1.2 and the candidate uses the compiled SDK. Each command runs in
its own process. Archive timings are medians of seven warmed runs.

| Workload | 2.1.2 | Candidate |
| --- | ---: | ---: |
| Read `.sment` document, 542,206 bytes | 2,903.98 ms | 2,966.94 ms |
| Stream the same `.sment`, 221 segments | 883.34 ms | 658.58 ms |
| Read generated `.smskin`, 9,446,758 bytes | 80.88 ms | 35.88 ms |
| Retained Buffer storage, 600 Tag entity models | 57.57 MiB | 47.53 MiB |
| Retained JavaScript heap, same models | 88.43 MiB | 88.13 MiB |

The eager `.sment` result does not establish a speedup. It loads a complete
blueprint document and builds editable objects. The stream comparison includes
both native ZIP checks and the SMD3 counting improvements, so it does not
isolate either contribution. The synthetic skin contains four valid,
poorly compressible 768×768 RGBA PNGs. Both archive modes verify an exact
unchanged export before timing.

The memory run loads 600 independent models from three checked-in entity
files and measures `heapUsed` and `arrayBuffers` after explicit garbage
collection. It verifies exact exports from retained models. A freshly made
Tag snapshot can share its private canonical buffer with its original
snapshot. Caller-owned bytes and returned buffers remain detached. This
removes the duplicate initial allocation without adding a read-only model API.

The ZIP readers and writers use `node:zlib.crc32`, which is available from
Node 20.15.0. SDK import and the incremental CRC vector `123456789`
(`cbf43926`) were verified on Node 20.19.0. Independent ZIP and geometry
oracles check checksums, opaque bytes, and exact block fields. The SMD3
regression vector checks v6 and v7 packed-word boundaries and counts only
nonzero block types, including when air carries a nonzero activation bit.

Run from the repository root after building:

```sh
node scripts/benchmark-tag-zip.mjs
node scripts/benchmark-tag-zip.mjs dist/index.js stream
node --expose-gc scripts/benchmark-tag-zip.mjs dist/index.js memory
```
