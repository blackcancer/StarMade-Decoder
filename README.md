# StarMade-Decoder

TypeScript SDK for reading, inspecting, and rewriting **StarMade** save files and blueprint formats.

The SDK implements the Java `org.schema.schine.resource.tag.Tag` binary format and higher-level helpers for entities, blueprints and configuration files.

`ServerConfig` exposes the [212 StarMade 0.305.11 settings](docs/API.md#serverconfig)
with defaults, bounds or choices and effect descriptions for configuration tools.

For older blueprints, SDK 2.5.3 adds a [read-only historical block catalogue](docs/API.md#historical-block-catalogue)
with `BlockConfig.loadWithHistory(config)`. It uses local backup definitions when available.

The **2.5.4 SDK** provides dedicated models for every supported format family,
including auxiliary files, configuration, entities, inventories and blueprints.
Models validate stored values, retain opaque data and expose caller-selected limits.
See the [format matrix](docs/FORMAT_MODELS.md#coverage-of-supported-formats) for
supported versions and the [V2 migration notes](docs/INTEGRITY_AND_MIGRATION.md#upgrading-to-200)
for corrected schemas and API changes.

Rendering and 3D calculations belong to StarMade-3D; database engine access belongs
to StarMade-DB. This package provides format operations for those consumers.

The database codecs target Open `e5a3b49d8` by default. Historical
SDK 2.0.1 cells require an explicit `legacy-sdk` profile; see
[database compatibility and migration](docs/API.md#database-binary-values).

Version 2.5.0 introduced `streamGeometry()` for spatial selection, bounded worker
decoding and persistent segment caching. Use `captureGeometry()`, `diffGeometry()`
and `applyGeometry()` to synchronize complete revisions. The original streaming
APIs still deliver the first segment sooner on both measured blueprints.
See the [integration guide and benchmarks](docs/geometry.md) for trade-offs,
transferable buffers and examples.

For independent document operations, see [DocumentPool](docs/API.md#documentpool)
and the [2.4.0 performance measurements](docs/PERFORMANCE_PARITY.md).

For [dense SMD3 v2 records](docs/API.md#historical-dense-smd3-v2-records), supply
`createSmd3V2Styles(catalogue)` as `segmentOptions.v2Styles` to blueprint loaders
for historical angle and rail orientations. Available since 2.5.1.
Version 2.5.4 also provides [SMD3 orientation checks](docs/API.md#smd3-orientation-checks).
Use `segmentOptions.orientationContext = Smd3OrientationContext.load(config)`
to include historical definitions, inspect raw angles and flag unresolved IDs.

## Features

- Read, create and edit `.smskin` ZIP archives with `SkinDocument`, preserving PNG bytes
- Read and write StarMade Tag files (`.ent`, `.fac`, `.cat`, `.tag`, `.sim`)
- Preserve unchanged Tag files byte-for-byte with `TagDocument`, and retain their
  compression, version and trailing data when editing
- Read, edit and write complete `.sment` archives and blueprint folders with
  `BlueprintDocument`, preserving unchanged archives byte-for-byte
- Preserve SMD3 sector layouts with `Smd3Document`; update only changed records
- Stream `.smd3` records, blueprint folders and `.sment` entities on demand as
  compact `Uint32Array` segments with cancellation and explicit terminal status
- Parse StarMade blueprint formats (`.sment`, `.smd3`, `.smtpl`, `.smbph`, `.smbpl`, `.smbpm`, `.smbmm`)
- Read/write `.smtpl` versions 1–6 without forced version upgrades; use version 5
  for the updated StarMade-Open format. See the [template version table](docs/API.md#smtpl-template-files).
- Work with immutable block states, indexed segment grids and bounded blueprint hierarchies
- Create/edit block definitions and export matching XML/type mappings while preserving unknown fields
- Read/write position-indexed inventories, opaque metadata items and multislot groups with caller-defined limits
- Describe native inventory meta-objects with typed fields and explicit absent, unknown or invalid states
- Use typed domain objects for ships, stations, players, factions, catalogs, trading, and serializable payloads
- Load StarMade configuration files, inspect BlockConfig element information, and save custom overrides safely
- Read bounded `chatlogs/*.txt` history and poll appended chat lines with `ChatLogReader`
- Read and write HSQLDB binary columns for fleet commands/remotes, sector items,
  trade prices and system data, including Java fleet-remotes object streams
- Read, edit and write auxiliary files with `WorldSeedDocument`,
  `PersistentObjectDocument`, `SubtitleDocument`, `SystemNamesDocument` and `BlueprintModMappings`
- Preserve XML comments, attributes, repeated elements and unknown extensions with `XmlConfigDocument`
- Use strict blueprint/database decoding, bounded Tag traversal and explicit
  diagnostics for opted-in blueprint and fleet-remotes recovery
- Fetch and test public retrocompatibility samples from StarMadeDock

## Install

Requires **Node.js 20.19.0 or newer** and ESM. Run the installation command
in the existing Node.js project that will use the SDK. For a new project,
run `npm init -y` first. Use `.mjs` files or set `"type": "module"` in your
project's `package.json`.

### npm

Install the public package from [npmjs.com](https://www.npmjs.com/package/starmade-decoder/v/2.5.4).

```sh
npm install starmade-decoder@2.5.4
```

### GitHub Packages

Install the scoped [GitHub package](https://github.com/blackcancer/StarMade-Decoder/pkgs/npm/starmade-decoder).
Sign in using your GitHub username and a personal access token (classic) with
`read:packages` as the password. The login command associates the
`@blackcancer` scope with GitHub Packages in your npm configuration. Other
packages continue to use your default registry. [GitHub registry authentication](https://docs.github.com/en/packages/working-with-a-github-packages-registry/working-with-the-npm-registry#authenticating-with-a-personal-access-token)

```sh
npm login --scope=@blackcancer --registry=https://npm.pkg.github.com --auth-type=legacy
npm install @blackcancer/starmade-decoder@2.5.4
```

Use the module name you installed in your imports. The SDK examples use
`starmade-decoder`. For GitHub Packages, import from `@blackcancer/starmade-decoder`.
Both installs provide the `starmade-decoder` command. Run
`npm exec -- starmade-decoder --help` from your project.

The [2.5.4 release](https://github.com/blackcancer/StarMade-Decoder/releases/tag/v2.5.4)
also provides an installable archive.

```sh
npm install https://github.com/blackcancer/StarMade-Decoder/releases/download/v2.5.4/starmade-decoder-2.5.4.tgz
```

## Build from source

Requires **Node.js 20.19.0 or newer**. From a checkout of this repository:

```bash
npm ci --ignore-scripts
npm run build
npm test
```

The build creates the JavaScript and TypeScript declarations in `dist/`.
Python 3 is required for source-publication checks and independent binary oracles;
the separate LZ4 qualification additionally uses `lz4==4.4.5`. No JDK is required.
Game sources remain external, read-only references: this repository and its
published package must not contain Java source files or Java binaries.

## Basic usage

```ts
import fs from 'node:fs';
import { openDocument, toJSON } from 'starmade-decoder';

const opened = openDocument('server-database/world0/FACTIONS.fac', { format: 'tag' });
const root = opened.document.root;

console.log(toJSON(root, 2));

fs.writeFileSync('FACTIONS.copy.fac', opened.toBuffer());
```

## Lossless blueprint editing

```ts
import fs from 'node:fs';
import { readBlueprintDocument, writeBlueprintFolder } from 'starmade-decoder';

const bytes = fs.readFileSync('Ship.sment');
const document = readBlueprintDocument(bytes);
console.assert(document.toBuffer().equals(bytes));

document.root.header = document.root.header.withClassification(7);
fs.writeFileSync('Ship.edited.sment', document.toBuffer());
writeBlueprintFolder(document, '/tmp/Ship-edited');
```

See [complete blueprint editing](docs/BLUEPRINT_EDITING.md) for folder snapshots,
new models, attachment updates, byte-preservation guarantees and supported limits.
Unknown resources and mod mappings are retained. Existing destinations require
explicit `overwrite: true`; new ZIPs from plain folders have a new envelope.

## Streaming for StarMade-3D

```ts
import { createTagFactories, streamBlueprintFolder } from 'starmade-decoder';

let complete = false;
for await (const event of streamBlueprintFolder('/srv/StarMade/blueprints/Ship', {
  tagFactories: createTagFactories(),
})) {
  if (event.kind === 'entity') {
    // Store event.path, event.parentPath, offset/worldOffset and metadata.
  } else if (event.kind === 'segment') {
    // Consume event.words (32,768 Uint32 values) before requesting the next event.
  } else if (event.status !== 'complete') {
    throw new Error(`Blueprint stream ended: ${event.status}`);
  } else {
    complete = true;
  }
}
if (!complete) throw new Error('Blueprint stream stopped before completion');
```

Use `streamSmd3(filename)` for one region and `streamSment(filename)` for a ZIP
blueprint. All three accept `signal: AbortSignal`; stop requesting events to stop
I/O. See the [integration contract and measured limits](docs/STREAMING_QUALIFICATION.md).

## BlockConfig element information

`BlockConfig` keeps the raw StarMade XML fields available, and also exposes
StarMade-Open-inspired element information for common tooling needs.

```ts
import { BlockConfig, SMToolConfig } from 'starmade-decoder';

const cfg = SMToolConfig.fromData({ starmadeDir: '/srv/StarMade' });
const blocks = BlockConfig.load(cfg);
const greyHull = blocks.getElementInfoByName('Grey Basic Armor');

console.log(greyHull?.render.style.key);                 // NORMAL
console.log(greyHull?.recipe.consistence[0].name);       // Metal Mesh
console.log(blocks.getElementInfoByTypeName('CARGO_SPACE')?.render.defaultOrientation);
```

## Documentation

- [Developer workflows](docs/DEVELOPER_WORKFLOWS.md) — typed opening, diagnostics, patch previews, CLI and compatibility fixtures
- [Getting started guide](docs/GUIDE.md) — file system overview, first steps, common pitfalls
- [Format classes](docs/FORMAT_MODELS.md) — ownership, limits, block/catalogue and inventory examples
- [API reference](docs/API.md) — complete method and field documentation
- [Examples](docs/EXAMPLES.md) — ready-to-run code snippets
- [Changelog](CHANGELOG.md) — implemented changes and earlier versions
- [Data integrity and migration](docs/INTEGRITY_AND_MIGRATION.md) — strict parsing, recovery, budgets and format changes
- [Audit resolution](docs/AUDIT_RESOLUTION.md) — completed corrections and independent validation evidence
- [Coverage requirements](docs/TEST_COVERAGE.md) — exact counters, fixture scope and blocking gates

## Binary tag format

StarMade files use an NBT-style tag system:

| Type | Ordinal | Description |
|------|---------|-------------|
| FINISH | 0 | STRUCT end marker |
| BYTE | 1 | int8 |
| SHORT | 2 | int16 BE |
| INT | 3 | int32 BE |
| LONG | 4 | int64 BE |
| FLOAT | 5 | float32 BE |
| DOUBLE | 6 | float64 BE |
| BYTE_ARRAY | 7 | int32 length + bytes |
| STRING | 8 | Java modified UTF-8 (uint16 encoded byte length) |
| VECTOR3f | 9 | 3× float32 |
| VECTOR3i | 10 | 3× int32 |
| VECTOR3b | 11 | 3× int8 |
| LIST | 12 | 1 byte element type + int32 count + elements |
| STRUCT | 13 | child tags until FINISH |
| SERIALIZABLE | 14 | 1 byte factoryId + payload |
| VECTOR4f | 15 | 4× float32 |
| MATRIX4f | 16 | 16× float32 row-major |
| NOTHING | 17 | no payload |
| MATRIX3f | 18 | 9× float32 row-major |

Non-GZIP files start with:

```text
short version (new uncompressed output = 0)
byte prType  (> 0 = named, < 0 = anonymous, 0 = FINISH)
[if named] uint16 byte length + modified UTF-8 (Java readUTF)
payload by type
```

GZIP files start with `0x1F 0x8B` and do not include the `short version` prefix.

## Project structure

```text
src/
  core/          low-level Tag, parser, writer, serializer, builders
  types/         vector and matrix primitives
  serializable/  StarMade SERIALIZABLE factory registry and raw elements
  entity/        legacy typed parsers by file type
  objects/       immutable format objects, components and entity classes
  config/        StarMade config loaders and immutable editors
  db/            HSQLDB binary codecs, business objects and auxiliary save files
  smd3/          blueprint and segment parsers/writers
  skin/          immutable SMSKIN archives with opaque texture resources
test/            mirrors src/ directories; cross-module contracts use index.* suites
scripts/         coverage gates, package checks, Python/LZ4 oracles and sample helpers
```

## Validation

```bash
npm run build
npm run source:check
npm run docs:check
npm run coverage:check
node scripts/test-coverage-gate.mjs
npm run test:interop   # Requires Python 3
npm run test:package   # Installs the packed SDK in a fresh production consumer
# With Python's lz4==4.4.5 installed:
python scripts/check-lz4-interop.py
```

Coverage is measured on each CI run rather than stated as a permanent percentage.
CI qualifies Node.js 20, 22 and 24, with independent Python binary oracles and LZ4
checks on Node.js 22. It rejects Java sources/binaries, including nested archives,
before producing evidence. Validation artifacts no longer embed source archives.
Installation-specific tests are pending when not enabled or when optional fixtures
are absent; they are not counted as passes. These checks do not launch the StarMade
game/server.

On a development host with the game installed, enable the installation tests
explicitly; finding the default directory alone does not enable them:

```bash
STARMADE_TEST_DIR=/srv/StarMade npm run coverage:check
```

Once these installation tests are enabled, missing required configuration or
auxiliary files fail the run. Installation files are read only.

See the [V2 qualification report](docs/V2_QUALIFICATION.md) for measured results,
fixture scope, independent checks and remaining qualification limits. Earlier
measurements remain in the dated audit and changelog entries. The
[performance report](docs/PERFORMANCE_PARITY.md) includes paired benchmarks
and byte-for-byte comparisons against previous SDK versions.

## Exact coverage acceptance

The project requires 100% lines, statements and branches across every production
source module, without coverage exclusions or ignore directives. Run
`npm run coverage:check`; see [the coverage contract](docs/TEST_COVERAGE.md) for
exact-counter gates, fixture scope and independent validation requirements.
