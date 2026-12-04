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

## 2. Live distribution vs baseline (owner, SELECT only)
Scores are not stored in the DB, so the SQL exports a fixed hash-ordered sample of live jobs' score inputs and the
script scores it offline.
1. Run `docs/proposed/row75_score_distribution.READONLY.sql`; save the single JSON cell as `sample-<date>.json`.
   Expect 1 row with up to 2000 jobs. FAIL if `jobs` is empty.
2. First time only: `npx tsx scripts/score-distribution-check.ts --sample sample-<date>.json --save-baseline row75-baseline.json`.
3. Later runs: `npx tsx scripts/score-distribution-check.ts --sample sample-<new>.json --baseline row75-baseline.json --mean-tol 3 --share-tol 5 --p50-tol 5`
   - Proposed tolerances (owner to confirm): mean within 3 points, p50 within 5, each label share within 5 percentage points.
   - PASS: every profile row prints PASS, exit 0. FAIL: exit 1, with the numbers that moved.
   - A FAIL with no `MATCH_SCORE_VERSION` change and a green golden test means inventory moved, not the scorer.

Live GET check: not applicable (signed-in scores only; no public page shows them).
