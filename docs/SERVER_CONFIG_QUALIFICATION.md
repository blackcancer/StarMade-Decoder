# Server configuration compatibility

## StarMade 0.305.11, build 20261012_094029

The dedicated server wrote 212 settings after loading a 0.304.7 world.
All 210 previous names remain available. The two additions were checked
against the game defaults and its value types. Both are in the debug group.

| Key | Type | Default | Accepted values |
| --- | --- | --- | --- |
| `SHIPYARD_REFUSE_OVERSIZED_DESIGNS` | Boolean | true | true or false |
| `SHIPYARD_OVERSIZED_GRACE_MS` | Integer | 3000 | 0 through 2147483647 |

The delay measures continuous time over the build volume before rejection.
Reading an old file returns the new defaults without inserting lines.
Use `set` or `setMany` to persist an explicit choice.
`SERVER_CONFIG_SCHEMA_SOURCE` now identifies the released build as
`0.305.11#20261012_094029`. Consumers should treat it as an opaque string.

The integration suite accepts a private installation via `STARMADE_TEST_DIR`.
After enabling the serializable factories, the compatibility check round-tripped
442 world documents byte for byte and decoded six SMD3 regions. The catalog,
faction and simulation checks used a saved world with three catalog entries.
These checks do not qualify multiplayer catalog tag synchronization.

The full run with installation tests enabled passed 1,689 tests. The
per-file gate covered all 32,464 lines and 10,682 branches in 148 modules.
The independent wire, database, geometry, blueprint, skin and template
checks passed, as did the isolated package consumer. The two large
blueprints and the warehouse fixture now run independently. Native strict
buffer comparisons retain the full byte checks under the original timeouts.

## Historical baseline for Decoder 2.0.3 (2026-09-23)

Reference: the read-only StarMade-Open checkout at
`e5a3b49d86943c4d618cea6512e28fa0b95901df`. The public
`SERVER_CONFIG_SCHEMA_SOURCE` constant pinned that revision for consumers.

The game enum has **210 active keys**. The previous SDK had 196: 24 current keys
were absent and 10 keys were obsolete. All 210 keys are now in the active SDK
schema, with their game initial values, exact kind, effect description, group,
and numeric range or choices. Thirty-one defaults differed from the reference;
all were corrected, including `SECTOR_SIZE` from 10000 to 5000.

| Kind | Keys | Constraint metadata |
| --- | ---: | --- |
| Integer | 67 | Inclusive `min` and `max` |
| Long integer | 1 | Inclusive `min` and `max`; represented as a safe JS number |
| Float | 41 | Inclusive `min` and `max` |
| Boolean | 88 | `choices` for false and true |
| Enum | 1 | `choices` for `SURVIVAL` and `CREATIVE` |
| Free text | 12 | No game range or fixed choices |

`ServerConfig.fromString` retains comments, unknown historical keys and the
original spelling of numeric lines. It accepts a preexisting out-of-range numeric
value for inspection without rewriting the file. `set` and `setMany` enforce the
current game range and enum choices for new edits. Enum spelling is
case-insensitive, matching the game reader. The 10 obsolete keys remain intact
in original file text, while `isKnown` is false and new edits to them are rejected.

## Evidence

- A separate source extraction enumerated all 210 entries and compared their
  keys, kinds, initial values, state ranges/choices, categories and descriptions.
  The pinned, source-derived [reference data](../test/fixtures/server-config-reference.json)
  is checked against the public schema by the tests.
- The active `/srv/StarMade/server.cfg` was read without modification: all **210
  stored keys were recognized**, with zero unknown and zero missing. Its configured
  sector size of 16000 is distinct from the game's initial default of 5000.
- `STARMADE_TEST_DIR=/srv/StarMade npm run coverage:check` passed: **1,552 tests,
  zero pending, zero failures**. All **122 production modules** have 100% lines
  (28,472 / 28,472) and branches (8,881 / 8,881) individually, with no skipped
  counters or coverage exclusions. `ServerConfig.ts` reached 548 / 548 lines and
  105 / 105 branches. Four negative coverage-gate checks passed.
- `npm run build`, `npm run docs:check`, `npm run source:check`,
  `npm run test:interop` and `npm run test:package` passed. The installed 2.0.3
  package exposes the runtime schema, source pin, range checks and public
  TypeScript metadata types to an isolated consumer.
- The source boundary and negative checks passed. No game Java source or binary
  was copied into the SDK; the committed reference fixture contains only
  derived setting data.

See the [public API contract](API.md#serverconfig).
