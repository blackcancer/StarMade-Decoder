# Compact SMD3 editing and transport

```ts
import { CompactSmd3Document, loadNativeSmd3Lz4, encodeCompactSegment,
  streamCompactBatches, decodeCompactBatch, decodeCompactSegment } from 'starmade-decoder';

const region = new CompactSmd3Document(regionBytes, { codec: loadNativeSmd3Lz4() });
const segment = region.segments().next().value!;
segment.words[0] = 123;
region.replaceWords(segment.slot, segment.words);
const saved = region.toBuffer();

async function* frames() {
  for (const segment of region.segments()) yield encodeCompactSegment(segment);
}
for await (const message of streamCompactBatches(frames(), signal)) {
  await sendMessage(message);
}
// After receiving one complete message:
const receivedSegments = decodeCompactBatch(message).map(decodeCompactSegment);
```

The reader is strict. It loads a single bounded region as compact arrays
without creating block objects. Its editor replaces words in existing slots;
use `Smd3Document` for slot insertion, deletion and topology changes.
Detached segment views cannot change the document until `replaceWords` is
called. Applying the original words again cancels the edit. Existing slot
positions and timestamps are retained. The edit writes a v7 record inside
its original sector. An encoded record that cannot fit fails explicitly.
Untouched sectors, table entries, header and trailing bytes remain exact.
A changed record may occupy some previously unused padding in its own sector.

Omit `codec` for the portable implementation. On Linux, run `npm run
build:native` in the repository or installed package. The build needs a C
compiler, Node-API headers (looked up beside Node, then in `/usr/include/node`,
or supplied with `NODE_INCLUDE_DIR`)
and system `liblz4.so.1`. The package includes source and the build command.
Native binaries are compiled locally. `loadNativeSmd3Lz4` also accepts an
absolute addon path. Batches default to 32 records and are capped at 64.
The addon handles ordinary v7 raw LZ4. v6 zlib, explicit historical v7 zlib,
empty, uniform, palette and planet-edge records use the portable decoders.

`SMC1` wraps one to eight opaque frames in an independent gzip member. The
13-byte header is ASCII `SMC1`, a one-byte count and two `uint32 LE` lengths
(uncompressed and compressed). The decompressed body carries one `uint32 LE`
length followed by each frame. Each frame is capped at 2 MiB. A segment frame
is `uint16 LE` slot, `uint8` version, three `int32 LE` coordinates, `int64 LE`
timestamp and 32,768 canonical `uint32 LE` words. The generic batch encoder
also accepts opaque entity metadata and terminal frames defined by the host.
Message boundaries can be provided by a message transport or recovered from
the fixed header and its compressed length. The host owns transport routing,
entity identities and the overall completion signal. `streamCompactBatches`
checks cancellation between frames and does not request the next batch before
the caller advances.

## Measurement

`npm run build && npm run build:native && node --expose-gc scripts/benchmark-compact-smd3.mjs`
compares the two full region APIs in Node, including addon calls, region copies,
validation, and edited results. Local measurements on Node 20.20.2 and Linux
x86-64 on a 47-segment warehouse region are weighted equally per run (median
of nine after three warmups). The original is v6. The v7 input is the same
region after all 47 segments are edited and encoded; both paths read the
same edited bytes for the v7 comparison.

| Workload | Object document | Compact JS | Compact native |
| --- | ---: | ---: | ---: |
| Load original v6 region | 369.858 ms | — | 52.101 ms (portable v6) |
| Save original without editing | 67.732 ms | — | 1.616 ms |
| Save all 47 edited segments | 222.273 ms | 73.188 ms | 5.302 ms |
| Read the resulting v7 region | 361.969 ms | 91.004 ms | 22.884 ms |

Segment frames go from 6,161,465 to 218,354 bytes (~28.2× smaller), including
batch framing. Compression costs 15.829 ms and decompression through compact
words 10.967 ms. These are CPU measurements, not HTTP latency. This compares
with uncompressed binary frames. An already gzip-compressed transport should
expect little extra bandwidth reduction on these same bytes.

The benchmark checks original region bytes, edited block arrays and full
transport reconstruction. `node scripts/check-native-lz4.mjs` verifies native
and JS codec interoperability in both directions and malformed data rejection.
The SDK TypeScript coverage gate remains exact, with no excluded source files.
