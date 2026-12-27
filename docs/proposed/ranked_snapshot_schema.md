# Ranked snapshot lifecycle contract (row 68, offline half) — proposed, unwired

Contract: `ranked-snapshot-lifecycle-v1` in `src/lib/checklist/rankedSnapshotLifecycle.ts`. It imports nothing and reads
no clock (the caller supplies `now`). It runs no queue, worker, store or network call. Every output carries
`claim: "contract_only"` and `evidenceBasis: "fixture-derived"`. Nothing here measures hit rate, latency or capacity.

**Today (read-only reference, unchanged):** `src/app/api/jobs/recommended/route.ts` ranks a fixed pool on every request
(`RECOMMENDED_POOL_SIZE = 1000`, `rankJobsByRecommendation(candidateJobs, answers, scoredAt)`). There is no server
snapshot store.

**Related contracts:**

- **Key parts:** the names match #978's ranked-list cache key: `userId`, `profileVersion`, `filterSignature`,
  `poolVersion`, `scoreRevision`, `salaryAudience`. #978 is unmerged, so nothing is imported, and `filterSignature` is an
  opaque string the caller supplies. Once #978 merges, it should come from #978's `filterSignature()`.
- **#974 `snapshotState`** only reports present or stale from an inputs hash and age. This contract replaces it for the
  build lifecycle.
- **#935** is held and was not used.

## Snapshot schema

```ts
RankedSnapshot = {
  contractVersion: "ranked-snapshot-lifecycle-v1",
  snapshotId: string,
  key: { userId, profileVersion, filterSignature, poolVersion, scoreRevision, salaryAudience },
  jobs: Array<{ canonicalJobId, score, scoreRevision }>,   // ranked; unique ids; every scoreRevision == key.scoreRevision
  rowCount: number,                                         // must equal jobs.length, otherwise the snapshot is partial
  builtAt: string,                                          // caller-supplied
  sourceWindow: { from, to },                               // the source data window the ranking covers (from <= to)
  continuationPolicy: { slot: "row71_tier_continuation", status: "undecided", decidedBy: null },
}
```

`decodeSnapshot` returns `unknown` for a broken value (not JSON, missing parts, partial, a job under a different
revision, a bad window, or a filled policy slot) and `stale` for a foreign `contractVersion`. **Neither is ever served.**

## Policy slot (row 71)

`continuationPolicy` is the single place where the owner's tier-continuation policy (rows 49/50) would plug in. Its type
is the literal `"undecided"`. A snapshot with the slot filled is rejected as broken, and every serve output carries the
undecided slot. This contract chooses no policy.

## Build-trigger rules (declared)

| Trigger | Decision | Key part | Previous snapshot until the rebuild lands | Why |
|---|---|---|---|---|
| `profile_change` | rebuild_required | profileVersion | not_servable | The ranking was computed for a different profile |
| `ingestion_wave` | rebuild_required | poolVersion | servable_labeled_stale (within its clock window) | The ranking is still correct for its older pool; newer jobs are missing |
| `score_revision_bump` | rebuild_required | scoreRevision | not_servable | Old-revision scores would disagree with card and detail (row 43) |
| `scheduled` | **owner_gated** | — | unchanged | Needs a queue and worker choice |

When serving, any changed key part except `poolVersion` means the snapshot is `not_served`. A changed `poolVersion` alone
means `labeled_stale`, as long as the clock still allows it.

## Freshness (fixture clock)

All values are caller-supplied, with no defaults. `age = now - builtAt`:

- `age < freshForSeconds` returns **fresh**, served as `current`.
- `age < freshForSeconds + servableStaleForSeconds` returns **stale_servable**, served as `labeled_stale` (always
  labeled).
- Otherwise it returns **expired**, `not_served`. An expired snapshot is never served as current.
- A missing `now` or policy returns `blocked`, and `builtAt` after `now` returns `conflicting`. Neither is served.

Wall time is never read; a test moves the system clock to 2031 and the result stays the same.

## Failure semantics

`applyBuildResult(prev, result)` behaves as follows:

- A failed build keeps `prev.current` byte-identical and records `lastBuild: { status: "failed", at, reason }`. A
  missing reason is recorded as "build failed without a reason".
- A "succeeded" build whose snapshot is partial, broken or from a foreign version is recorded as **failed**, and the
  previous snapshot stays.
- No partial snapshot is ever stored or served.

## Sample lifecycle (real output; policy: fresh 600 s, stale-servable 1800 s)

```
1 build       {"status":"succeeded","at":"2026-12-01T09:00:00Z","reason":"snapshot s1 built"}
2 09:05 serve {"serveAs":"current","reason":"age 300s against fresh 600s + stale 1800s","snapshotId":"s1","freshness":"fresh"}
3 09:20 serve {"serveAs":"labeled_stale","reason":"age 1200s against fresh 600s + stale 1800s","snapshotId":"s1","freshness":"stale_servable","changed":[]}
4 rebuild     {"status":"failed","at":"2026-12-01T09:21:00Z","reason":"worker timeout"}   current kept: s1
5 wave        {"trigger":"ingestion_wave","decision":"rebuild_required","keyPart":"poolVersion","previous":"servable_labeled_stale",...}
6 09:25 serve {"serveAs":"labeled_stale","reason":"older pool version; rebuild pending","snapshotId":"s1","freshness":"stale_servable","changed":["poolVersion"]}
7 09:45 serve {"serveAs":"not_served","reason":"expired: age 2700s against fresh 600s + stale 1800s","snapshotId":"s1","freshness":"expired"}
  policy slot {"slot":"row71_tier_continuation","status":"undecided","decidedBy":null}
```

## Verification matrix — row 68

| Closeout | Proven offline | Owner gates (open) |
|---|---|---|
| Partial | Schema round-trip, where broken values are `unknown`, foreign versions `stale`, and neither is served; build-trigger decisions, with scheduled rebuilds owner-gated; fresh / stale_servable / expired on a caller clock; failed or partial builds keep the previous snapshot; the row 71 slot is named and undecided | Queue and worker choice; snapshot storage choice; route wiring (backend lane); activation; live hit and latency measurement; the row 71 continuation policy (rows 49/50) |
