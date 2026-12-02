# Durable score snapshots: format and capture/replay prototype (row 43 remainder, row 75 runtime path)

Status: proposed, offline only. Prototype: `scripts/score-snapshot-capture.ts` (`score-snapshot-v1`). Tests:
`src/lib/eval/__tests__/scoreSnapshotReplay.test.ts`. Fixtures: `scripts/fixtures/score_snapshots/`, captured from
the synthetic `scripts/fixtures/score_drift/inputs.json` (#1038).

Nothing here touches a production code path. The scorer is called read-only. There is no storage, queue,
network, database or env access, and nothing in `src/` imports the prototype. Stacked on #1038, which it reuses for
drift metrics.

## Why

Today a score exists only inside one response. Every jobs route computes it with `sharedDisplayScore` and stamps it
with `scoreInputRevision`, both at one `scoredAt` instant. Then it is gone. Row 43 can be proven offline (#1038), but
not across real time. Row 75's runtime drift path has no snapshots to compare. A durable record has to be
**replayable**: from the record alone, the same scorer must give back the same score, revision and explanation.

## Record format (`score-snapshot-v1`)

Every field is either produced by current code (cited) or marked **derived** with its derivation. Nothing else is
stored.

| Field | Source today (file:line on `main` at 4c8a9b04) | Notes |
|---|---|---|
| `schemaVersion` | **derived**: the prototype's constant `score-snapshot-v1` | Format version of the record, not of the scorer |
| `jobId` | `jobs.id`, selected by every jobs route, e.g. `src/app/api/jobs/search/route.ts:216`, `src/app/api/jobs/pro/route.ts:227` | |
| `tier` (`p` / `f`) | `includePaidInputs` argument, `src/lib/jobs/displayScore.ts:56`; the revision prefix `.p.`/`.f.` at `src/lib/matcher/scoring.ts:743-746` | Pro scores read paid columns; Free scores do not |
| `scorerVersion` | `MATCH_SCORE_VERSION`, `src/lib/matcher/scoring.ts:719` | |
| `score` | `sharedDisplayScore(row, answers, includePaidInputs, now)`, `src/lib/jobs/displayScore.ts:56-60`, clamped by `clampMatchScore`, `src/lib/matcher/scoring.ts:759` | The number routes stamp as `matchScore`: `search/route.ts:334`, `pro/route.ts:259`, `recommended/route.ts:719,753` |
| `scoreRevision` | `scoreInputRevision(row, includePaidInputs, now)`, `src/lib/matcher/scoring.ts:743`; columns at `:732` and `:734` | Stamped beside the score: `search/route.ts:331`, `pro/route.ts:258`, `recommended/route.ts:720,754`, `src/lib/jobs/service.ts:1009,1362` |
| `referenceInstant` | the route's single `scoredAt`: `search/route.ts:221`, `pro/route.ts:203,366`, `recommended/route.ts:547`, `service.ts:441,1184` | ISO string of the `now` passed to both functions (#759) |
| `recencyPoints` | `recencyPoints(row, now)`, `src/lib/jobs/recommendations.ts:599-612` | Already hashed inside the revision (`scoring.ts:745`); stored so a tier crossing is a named cause |
| `explanation.breakdown` | `ScoredJobResult.breakdown` / `JobScoreBreakdown`, `src/lib/jobs/recommendations.ts:416-421`, `:57-67` | Keys as returned; `resumeScore` and `preferredSkillsScore` absent when not scored |
| `explanation.reasons` | `ScoredJobResult.reasons`, `src/lib/jobs/recommendations.ts:420` | The same call `sharedDisplayScore` makes, with the Free paid-field strip (`displayScore.ts:58`) |
| `scoreInputs` | the column values the scorer read: the revision columns (`scoring.ts:732`, plus `:734` for `p`) plus three read-but-unhashed columns: `country` (`recommendations.ts:641`), and `created_at` / `first_seen_at` (recency fallback, `recommendations.ts:603`) | Only columns present on the row; Free never stores paid columns |
| `profileFingerprint` | **derived**: `pf.` + `fnv1aHex` (`scoring.ts:722`) of the sorted-key JSON of the `OnboardingAnswers` the route scored with (`loadDisplayScoreAnswers`, `displayScore.ts:30-51`; type at `recommendations.ts:27-48`) | **No server profile version exists today**: the preferences select (`displayScore.ts:34`) reads no `updated_at`, and the only profile version in the code is the client resume fit key (`candidateProfileVersion` / `matchScoreSnapshot`, `src/lib/matcher/scoreCache.ts:30,39`), which is a different input. Pending owner choice (see the questions below) |

A capture file holds `{ captureId, schemaVersion, profiles: { [profileFingerprint]: OnboardingAnswers }, records }`.
Answers sit beside the records because replay needs them. With real users they are personal data, hence the
privacy question below.

**Deliberately not in v1:**
- rank position and list ordering, which are separate from the display score (`displayScore.ts:54`);
- tier-relaxation `tierProvenance` (`recommended/route.ts:721`), which is flag-gated and OFF; adding it would describe
  a flag path;
- the client fit diagnostics (`computeFitDiagnostics`), which are a browser-side computation, not a server score;
- anything judged or LLM-evaluated.

## Replay and cross-time semantics

- **`replay(record, profiles)`** re-runs the real scorer on `{ id: jobId, ...scoreInputs }` with the stored profile at
  `referenceInstant`. The result is one of:
  - `reproducible`: score, revision, recency points and explanation are all identical;
  - `not_reproducible`: the differing fields are named, e.g. after a scorer change;
  - `incomplete`: the profile, instant or schema is missing, or the stored profile no longer matches its fingerprint.

  Tests replay under a wall clock set to 2032 to prove nothing reads the clock.
- **`compareCaptures(before, after)`** pairs records by (jobId, profileFingerprint, tier) and sorts each pair:
  - `unchanged`: same revision and same score;
  - `invalidated`: new revision and new score, with causes named from the stored inputs (`salary_period`,
    `recencyPoints`, ...);
  - `overInvalidated`: new revision, same score (a cache miss only);
  - `violations`: same revision, changed score. This is the row 43 failure. The cause is `unhashed_input`, with the
    column named, when a stored but unhashed input changed; otherwise `unknown`;
  - `scorerVersionChanged`: counted apart, never as a violation.
- **`toDriftSet(capture)`** feeds the #1038 drift metrics unchanged. The fixture counters match the drift fixtures
  (16 / 2 / 4 / 2).

## Fixture result (real output)

Two captures of the synthetic inputs, 10 hours apart, with a salary-period revision and a country-only update. Both
replay 24/24. The comparison gives:

```
unchanged 16, overInvalidated 2
invalidated 4: j-fe causes [salary_period, recencyPoints] (p), [recencyPoints] (f)
violations 2: j-bc p and f, 73 -> 63 under one revision, cause unhashed_input [country]
```

The violation is the #1038 finding: `jobs.country` changes the score but is not in the revision. Because the
snapshot stores `country`, the cause is named instead of being reported as unknown. It is still reported, not fixed;
the scorer is untouched.

## Owner decisions (2 Dec 2026)

| # | Decision | What it means for this design |
|---|---|---|
| 1 | Do not store real responses. Production keeps **derived data only: job ids, scores, profile fingerprint**, in a separate table, with **1% sampling**, on the **main jobs feed route only**. **Never raw answers.** | The production record is `ProductionSnapshot` = `{ userId, jobId, profileFingerprint, score, scoreRevision, scorerVersion, tier, capturedAt }` (`toProductionSnapshot`). `userId` and `capturedAt` are included because decision 2 needs them; the follow-up decisions below add the other three. `scoreInputs`, `explanation` and the profile answers stay fixture-only. Sampling: `sampledForCapture` at `SAMPLE_RATE = 0.01`. |
| 2 | **Retention 30 days.** Deleting an account deletes that user's snapshots (cascade on user id). | `retained(rows, now)` keeps rows at most 30 days old and drops unparseable timestamps. `afterAccountDeletion(rows, userId)` removes exactly that user's rows. |
| 3 | **No server profile version for now; the derived fingerprint is enough.** Replaying raw answers needs a privacy review first. | `profileFingerprint` stays derived. **Production snapshots are compare-only, not replayable.** `replay` stays an offline fixture tool. |
| 4 | **No relevance label set yet**; pending until the owner's row 61 labels exist. | Nothing judged is attached. |
| 5 | **Do not add `country` to the score-input revision; the scorer stays untouched.** This is offline design and prototype only, with no production writes or SQL. | The `it.fails` test in #1038 keeps documenting the gap. No migration, table, SQL or write exists in this PR; the table is described here only. |

### Follow-up decisions (2 Dec 2026)

- **`scoreRevision`, `scorerVersion` and `tier` are added to the production record.** They are not personal data, and
  the counters need them. With them, production rows alone feed the #1038 drift metrics
  (`productionToDriftSet`). On the fixtures they split the 6 moved scores into 4 real invalidations and 2 country
  violations, the same counters as the full captures. Per-feature shift stays empty in production because no
  breakdown is stored.
- **Main jobs feed = `/api/jobs/recommended`** (`PRODUCTION_ROUTE`). `/api/jobs/search` comes later.
- **Sampling: a hash of user/job/day at 1%**, kept as prototyped (`sampledForCapture`).

Nothing about the production snapshot design is pending now except row 61 labels (decision 4). Building it still
means a production write path and a table, which are outside this offline PR.

## Original questions (answered above, kept for the record)

1. **Production capture and storage.** Should real responses be captured at all? If so, where: a table, an object
   store, or a queue to a worker? At what sampling rate, and on which routes (search, pro, recommended, detail)?
   Storage and queues are owner-gated; this prototype writes local JSON only.
2. **Retention.** How long are snapshots kept? Are they deleted when an account is deleted?
3. **Profile identity.** Should a server-side profile version exist (for example `user_preferences.updated_at`
   selected next to the answers), or is the derived fingerprint acceptable? Storing the raw answers for replay
   is personal data and needs a privacy review.
4. **Judged relevance data.** Is there an owner-judged label set to attach to snapshots for relevance and
   calibration (row 61, #974)? It is not included here, and no judged or LLM data is used.
5. **Country revision gap (#1038).** Add `country` to the score-input revision? That is a scorer-side change.

## Not in scope

No production capture, no live fetch, no runtime counters, no change to any `/api/jobs/*` payload, route, the
scorer or the `/jobs` render. Row 43 stays Partial and row 75 stays Missing for runtime until the questions above are
decided.
