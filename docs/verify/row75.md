# Verify: row 75 (score drift)

No runtime change, no flag, no deploy. Two gates:

## 1. Golden corpus (CI, every PR)
`src/lib/eval/__tests__/goldenScoreCorpus.test.ts` scores 12 fixture jobs x 4 profiles (48 pairs, all four labels) with
the real `scoreJobRecommendation` and `computeFitDiagnostics` at a fixed instant, and compares them with
`src/lib/eval/__fixtures__/golden-score-corpus.json`.
- Any score or label change while `MATCH_SCORE_VERSION` is unchanged FAILS with one line per pair:
  `g02 x fe-senior-remote: score 97 -> 98`.
- An intended scorer change: bump `MATCH_SCORE_VERSION` in `src/lib/matcher/scoring.ts`, then in the same PR run
  `npx tsx scripts/golden-score-corpus.ts --write` and review the printed diff.
- Expected now: PASS (no drift at v1).

## 2. Live distribution vs the committed baseline (owner, SELECT only)
Tolerances are **final** (owner decision for #1151, 4 Dec): mean within 3, median (p50) within 5, each label share
within 5 percentage points, sample 2000. They are constants (`DRIFT_TOLERANCES`, `DRIFT_SAMPLE_SIZE`), not CLI options.

Baselines are committed in `docs/baselines/` and hold distributions only (no job or personal data):
- `score-drift-golden.json`: committed in this PR, from the golden corpus. A CI test fails if it no longer equals the
  current scorer's output. Regenerate only with a `MATCH_SCORE_VERSION` bump:
  `npx tsx scripts/score-distribution-check.ts --write-golden-baseline`.
- `score-drift-live.json`: **not yet present.** The owner creates it once:
  1. Run `docs/proposed/row75_score_distribution.READONLY.sql` and save the single JSON cell as `sample.json`.
     Expect 1 row with min(2000, active jobs) jobs.
  2. `npx tsx scripts/score-distribution-check.ts --sample sample.json --save-baseline docs/baselines/score-drift-live.json`
  3. Commit `docs/baselines/score-drift-live.json`, which holds numbers only. Do not commit `sample.json`, which holds
     job rows.

Missing-baseline check: `npx tsx scripts/score-distribution-check.ts --check-baseline`.
- Today it exits 1 with `FAIL: live score baseline is missing at docs/baselines/score-drift-live.json. Owner: run ...`.
- After step 3 it exits 0 with `live baseline present (4 profiles, captured <date>)`.

Later runs: `npx tsx scripts/score-distribution-check.ts --sample sample-<new>.json`.
- **PASS:** every profile row prints PASS (exit 0).
- **FAIL:** exit 1 with the numbers that moved.
- A FAIL with no `MATCH_SCORE_VERSION` change and a green golden test means inventory moved, not the scorer.

Live GET check: not applicable (signed-in scores only; no public page shows them).
