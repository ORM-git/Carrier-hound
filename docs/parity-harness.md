# TS <-> Python parity harness (Pack 4 A-1): design note

Status: **offline test tooling only. No evaluator, adapter, ingestion or runtime change.**
Harness: `scripts/analysis/parity_check.py`. Pins: `scripts/fixtures/parity_row<N>.json`. Tests:
`scripts/scraper/test_parity_check.py` (there so the existing CI step `python -m pytest -q scripts/scraper/` runs it).

## What it checks

The Pack 1-3 TypeScript evaluators (rows 20, 30, 37, 84, 24, 34, 38) each have a Python re-implementation of their
check logic here (same rules, thresholds, messages and ordering). Two modes:

| Mode | When | Passes when |
| --- | --- | --- |
| pinned | always (CI) | Python, run on the pinned inputs, equals the pinned TS output exactly (counts, ids, fields, reasons, order) |
| live | the TS evaluator file is in the checkout and `node_modules/.bin/tsx` exists (after its PR merges) | Python, run on the inputs the live TS evaluator reads today, equals the live TS output |

A mismatch fails with a unified diff (TS vs Python). Each pin records the evaluator's PR, branch and head commit.
The JS semantics that affect output are emulated on purpose: `Math.round`, `Date.parse` ISO forms (with V8's day
roll-over), `String(number)`, `JSON.stringify`, JS `\s`/`trim`, ASCII `\b`/`\w` without the `u` flag, and an
ICU-like `localeCompare`. Known partial emulations are marked `shortcut:` in the code (legacy date strings, IDN URLs,
astral characters in no-`u` regex classes); the edge-case corpus is where such gaps show.

## Adding an evaluator

1. Write `py_row<N>(inputs) -> output` that reproduces the TS evaluator's output object for the same inputs. Port only
   check logic; data loading stays in the TS driver (inputs are pinned as the evaluator sees them).
2. Add a `DRIVERS["<N>"] = (evaluator path, TS body)` entry: the body imports the evaluator via `imp(...)`, builds its
   corpora and calls `out(inputs, expected)`. Keep inputs small (pre-filter only when an equality guard in the driver
   proves the output is unchanged, as row 34 does for single-use board tokens).
3. Add `N` to `ROWS` and `PY`, then pin it from a checkout of the evaluator's source:
   `python scripts/analysis/parity_check.py --capture N --ts-root <checkout> --pr <PR>` (set `PARITY_TSX` to a
   `tsx` binary if the checkout has no `node_modules`). Commit the new `parity_row<N>.json`.
4. Add one drift mutation to `test_harness_reports_drift_with_a_diff` (change a threshold or rule in the inputs and
   show the findings move).
5. When the evaluator's rules change on purpose, update its Python port in the same PR and re-pin; a pin change with
   no port change is the drift this harness exists to catch.

## Results at capture (base main `6ccbb34c`, all seven TS evaluators read from their unmerged PR heads)

All seven rows: **pinned parity exact**; live parity also exact when run against each PR checkout. Live mode skips in
this branch's CI until the evaluators merge, then turns on by itself.
