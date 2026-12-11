# Tag model qualification for 2.1.1

Measured on 2026-12-11 with Node 20.20.2 and the checked-in samples. The
comparison used a fresh process for each build, eight warmups and the median
of 35 calls for each operation. Each model was checked against the exact
original file before timing. Reading includes model construction. Writing
starts with an already loaded model.

| Sample | Operation | 2.1.0 | 2.1.1 |
| --- | --- | ---: | ---: |
| `FACTIONS.fac` (65,841 bytes) | Read faction model | 65.37 ms | 46.64 ms |
| `FACTIONS.fac` | Write faction model | 34.35 ms | 22.79 ms |
| `CATALOG.cat` (1,032 bytes) | Read / write catalog | 3.29 / 0.72 ms | 2.53 / 1.16 ms |
| `TRADING.tag` (1,163 bytes) | Read / write trading model | 4.24 / 1.24 ms | 3.48 / 0.77 ms |
| `FACTIONS.fac` | Export a loaded `TagModelFile` | 6.685 ms | 0.020 ms |

These are local observations. The raw Tag read was 1.81 ms in the baseline
and 2.83 ms in the candidate run, so small timing differences do not establish
an improvement or regression. The `TagModelFile` change retains the validated
output bytes for the lifetime of that revision, trading retained memory for
cheaper repeated exports. Exported buffers remain independent copies. Edits
continue to validate output size. No-op and edit/revert tests check original
GZIP envelopes, plain file versions and trailing bytes.

The full test run with `/srv/StarMade` passed 1,610 tests. The exact coverage
gate reported 29,748 of 29,748 lines and 9,544 of 9,544 branches.
