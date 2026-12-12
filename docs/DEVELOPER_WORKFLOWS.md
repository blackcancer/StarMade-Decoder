# Developer workflows

StarMade-Decoder 2.3 adds typed document dispatch, structured diagnostics,
previewable format edits and read-only inspection tools to the existing SDK.

Install the SDK using the [README instructions](../README.md#install).
The examples use the public npm entry point. If you installed the GitHub
Packages distribution, import from `@blackcancer/starmade-decoder`.

## Open documents and diagnose failures

```ts
import { openDocument, probeFormat, tryOpenDocument } from 'starmade-decoder';

const hint = probeFormat('example.ent');
if (hint.kind === 'ambiguous') console.log(hint.candidates);
const entity = openDocument('example.ent', { format: 'tag' });
const server = openDocument('server.cfg', { format: 'server-config' });
const edited = server.document.set('SECTOR_SIZE', 6000);
const bytes = server.toBuffer(edited);
const outcome = tryOpenDocument('missing.sment');
if (!outcome.ok) console.error(outcome.diagnostic.code, outcome.diagnostic.path);
```

File names supply hints. A ZIP or GZIP signature alone reports ambiguity.
Explicit format selection takes precedence. Document dispatch supports local
paths or typed arrays. Select the underlying reader for specialized data such
as individual binary database columns or incremental chat logs.

| Family | Explicit format values |
| --- | --- |
| Tag and persisted entities | `tag`, `player-state`, `player-character`, `ship`, `station`, `shop-station`, `floating-rock`, `floating-items` |
| World data | `faction`, `catalog`, `trading`, `chat-channels`, `npc-factions`, `simulation` |
| Blueprint and geometry | `blueprint-folder`, `sment`, `smd3`, `smbph`, `smbpl`, `smbpm`, `smbmm`, `smtpl` |
| Config and auxiliary files | `server-config`, `block-config`, `xml`, `smskin`, `seed`, `smdat`, `sbv`, `system-names` |

Built-in SERIALIZABLE factories are available in the dispatcher and blueprint
manifest. Set `tags.factories` or `blueprint.tagFactories` for custom readers.
`createTagFactories(extensions)` gives low-level readers an independent registry.
Unknown IDs fail with `E_UNSUPPORTED` because their length is unspecified.
The legacy global registry and registration API remain available.

The codec's own writer controls byte-exactness. Source-aware codecs preserve
their envelopes. Standalone header, logic, metadata, template and block-catalogue
codecs may normalize on serialization, as reported by the CLI roundtrip command.
Use a full `BlueprintDocument` for source-preserving edits of its members.

## Preview and publish edits

```ts
import fs from 'node:fs';
import {
  BlockState, prepareBlueprintPatch, publishDocumentPatch,
} from 'starmade-decoder';

const file = 'Ship.sment';
const before = fs.readFileSync(file);
const patch = prepareBlueprintPatch(before, [{
  entityPath: 'Ship',
  position: { x: 0, y: 0, z: 0 },
  block: BlockState.create(5),
}]);

console.log(patch.changes, patch.resources, patch.diagnostics);
if (patch.diagnostics.every(issue => issue.severity !== 'error')) {
  publishDocumentPatch(file, patch);
}
```

The preview retains original and final words in entity-local coordinates.
`apply(currentBytes)` verifies the expected SHA-256 revision and returns detached
output. `publishDocumentPatch` adds a writer lock, same-directory staging and a
final byte-revision check before rename. The lock coordinates SDK writers.
For other storage, carry the revision into that storage's compare-and-swap
operation. Inventory and catalogue patches return validated immutable models.
Persist those via the owning entity or catalogue writer.

The default edit limit is 10,000 operations. A blueprint patch's
`changes[].before` and `changes[].after` are unsigned canonical block words.
Decode them with `BlockState.fromWord` to render a field-level preview.
An edit followed by its reversal in the same batch produces no cell change.

`validateBlueprintReferences` reports count discrepancies, absent control
sources, wrong or absent targets, dangling attachments and unresolved catalogue
IDs. The caller decides which diagnostics block publication. Use
`planBlockIdRemap` to match explicit mod namespaces or catalogue type names
across installations before preparing an edit. Review missing entries and
collisions. Pass approved matches to `prepareBlueprintBlockRemap` to stage
geometry updates. The preview reports control references that still need
adjustment. An ID can occur in multiple unrelated wire fields.

## Inspect without decoding geometry

Use `inspectBlueprint(path)` to read entity headers, logic, metadata, docking
and resource names. Its end status covers the manifest scan. Use
`manifest.streamRegion(resource)` for a listed SMD3 entry and check its separate
terminal status. A ZIP region must be extracted and CRC-checked before segment
decoding. A manifest records resource names from the scan. Reading a selected
region opens the current source, subject to the same bounds and path checks.
Passing a path absent from the returned manifest rejects the request. Read
failures for a listed resource appear in its terminal event. ZIP regions above
`maxBufferedEntryBytes` spool to a temporary file before decoding.

For one SMD3 region, `readSmd3SegmentAt(source, slot)` reads its table and one
record. `streamSmd3(source)` also accepts a `RandomAccessSource` with `size` and
`readAt(offset, length, signal)`. Supply exact ranges from a fixed revision,
for example through an HTTP client that enforces a strong ETag. Segment words
are compact `Uint32Array` values.

## Work with fields directly

Use `walkTags(root)`, `tagAt(root, [index, ...])` and
`replaceTagAt(root, path, replacement)` to retain order, duplicate names,
anonymous fields and typed values. Path indices are zero-based, with empty
path denoting the root and STRUCT terminators excluded. Serialize the returned
tree with the original Tag document to retain the envelope.
Walk and lookup return borrowed Tags. Replacement returns a detached tree and
requires the stored Tag type to match.

`describeBlockDefinition(block)` provides detached typed values.
`block.toXmlNode()` provides detached lexical fields and existing extension
properties for XML-oriented tooling. `BLOCK_DEFINITION_SCHEMA` describes
persisted fields and `validateBlockDefinitionUpdate` returns diagnostics by
field. Existing definitions retain unrelated legacy values during edits.
The schema describes accepted update shapes and selected field bounds.
`optional` denotes a field that can be omitted from creation. Use
`toXmlNode()` to inspect presence in the serialized configuration.

## Run the diagnostic CLI

```sh
starmade-decoder inspect Ship.sment
starmade-decoder validate Ship.sment
starmade-decoder diff original.sment updated.sment
starmade-decoder roundtrip example.ent --format tag
```

Commands produce JSON and make no writes. Exit code 0 means successful
inspection, successful validation, or equal bytes. Code 1 means a decoder
failure, invalid references, or different bytes. Code 2 means invalid usage.
The byte comparisons accept regular files.

The packaged [compatibility example](../examples/compatibility.ts) includes
small synthetic fixtures and executable assertions for SDK upgrades.
`npm run test:package` compiles this example against the installed declarations,
executes it, and exercises the packaged CLI. It needs no game installation.

## Independent files

Use the 2.4.0 worker pool when a long-running process has multiple independent
files to open. For a single small file, `openDocument` avoids thread startup.
Use trusted paths and choose a concurrency limit that fits the combined memory
of the decoded files. Workers do not share models or caller-defined factories.

```ts
import { DocumentPool } from 'starmade-decoder';

const pool = new DocumentPool(2);
const files = ['FACTIONS.fac', 'CATALOG.cat', 'TRADING.tag'];
try {
  for (let i = 0; i < files.length; i += pool.concurrency) {
    const batch = files.slice(i, i + pool.concurrency);
    const results = await Promise.all(batch.map(path =>
      pool.run({ path, operation: 'roundtrip', maxInputBytes: 16 * 1024 * 1024 })));
    for (const result of results) {
      if (result.ok) console.log(result.format, result.bytes?.byteLength);
      else console.warn(result.diagnostic);
    }
  }
} finally {
  await pool.close();
}
```

A batch retains its results until consumed. Use `operation: 'validate'` to
skip serialization and output transfer when checking whether a file opens.
