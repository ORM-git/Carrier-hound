# Tier continuation contract (row 71, offline half) — proposed, unwired

Contract: `tier-continuation-v1` in `src/lib/checklist/tierContinuation.ts`. It imports nothing, and nothing imports it.
Every output carries `claim: "contract_only"`, `evidenceBasis: "fixture-derived"` and
`policy: "owner-2026-12-01-row49-row50"`.

## Policy encoded (owner decisions, fixed inputs)

These were settled by the owner on 1 Dec at 14:14 and 14:41 IST and relayed via Instinct:

- **Row 49:** when the pool runs out, widen and show the widened jobs. There is no
  end-of-results message.
- **Row 50:** jobs with unknown eligibility or requirements pass by default and show normally, with no label and no
  down-ranking.

**Policy slot:** this module fills the `row71_tier_continuation` slot that #986 left `undecided`. #986's files are not
edited; once both merge, the slot's value is this contract's `POLICY_ID` / `FILLS_SLOT`.

**Today (read-only reference, unchanged):** Recommended stops at a fixed pool (`RECOMMENDED_POOL_SIZE = 1000`), and
Search uses fixed windows. The merged #974 `planSnapshotDropBackfill` is a simpler dry-run plan with free-text tiers;
this contract adds validated tier definitions, per-job provenance and the row 49/50 policy. #935 (held) is not used.

## Tier definition schema

```ts
Relaxation = "role" | "salary" | "seniority" | "place" | "work_model" | "date" | "job_type" | "other_countries"
TierPlan = { declaredOrder: Relaxation[], tiers: Array<{ tier: number, relaxes: Relaxation | null }> }
```

- Tier 0 is strict (`relaxes: null`).
- Tier *k* (*k* ≥ 1) relaxes ONLY `declaredOrder[k-1]`; every other filter stays strict (owner, 9 Dec, reading B).
  Approved ladder: role, salary, seniority, place, work model, date, job type, then other countries last
  (other countries: Free and paid alike, worldwide/open remote only, no restricted-region or on-site rows, no label).
- A plan is rejected if a relaxation is undeclared (for example `industry`), out of the declared order or
  repeated, if tier 0 isn't strict, or if tiers are misnumbered.

**Declared fixture plan:** `declaredOrder: ["place", "role"]`, with tiers `0: strict`, `1: place`, `2: role`
(reading B: each tier relaxes only its own filter).

## Continuation rules

```ts
continueAcrossTiers({ plan, pools: Array<{ tier, freshness: "fresh" | "stale_servable", jobs: PoolJob[] }>, cursor, pageSize, shownIds })
  -> { state: "has_more" | "exhausted_all_tiers" | "rejected", jobs: OutputJob[], nextCursor, tiers: [{ tier, relaxations, freshness }], fillsSlot, ... }
OutputJob = { canonicalJobId, tier, relaxations: Relaxation[], rankInTier }
```

- Tiers are walked in declared order. When a tier's pool is used up, continuation moves to the next tier and the
  widened jobs are shown (row 49).
- Every output job carries its `tier` and its single `relaxations` entry, so widened jobs can be identified in the data.
- A job that appears in several tiers is shown once, with the strictest tier as its provenance. Already shown ids are
  skipped.
- `exhausted_all_tiers` is a **data state only**. The output has no end-of-results field, flag or wording.
- **Row 50:** `requirementsKnown` and `eligibility` on input jobs are accepted and ignored. They never reach the output
  and never change the order. Known, unknown and absent eligibility produce byte-identical output.
- A pool whose freshness isn't `fresh` or `stale_servable` is refused. Expired pools must go through `snapshotServing`
  first.

## Expired-snapshot drop / backfill (over #986's freshness states)

| Freshness | serve | backfill |
|---|---|---|
| `fresh` | current | none |
| `stale_servable` | labeled_stale (`label: "stale_servable"`) | none (serving never silently refreshes) |
| `expired` | **dropped** | `{ decision: "rebuild", snapshotId, tier, reason }` |
| other | not_served | none |

## Sample continuation (real; page size 4; fixture pools: tier 0 [a, b(unknown), c], tier 1 [a, d, e(unknown)], tier 2 stale [f, d, g])

```json
{"state":"has_more","policy":"owner-2026-12-01-row49-row50","fillsSlot":"row71_tier_continuation",
 "jobs":[{"canonicalJobId":"a","tier":0,"relaxations":[],"rankInTier":1},{"canonicalJobId":"b","tier":0,"relaxations":[],"rankInTier":2},
         {"canonicalJobId":"c","tier":0,"relaxations":[],"rankInTier":3},{"canonicalJobId":"d","tier":1,"relaxations":["geography"],"rankInTier":2}],
 "nextCursor":{"tier":1,"offset":2},
 "tiers":[{"tier":0,"relaxations":[],"freshness":"fresh"},{"tier":1,"relaxations":["geography"],"freshness":"fresh"},{"tier":2,"relaxations":["geography","occupation"],"freshness":"stale_servable"}]}
{"state":"exhausted_all_tiers","jobs":[{"canonicalJobId":"e","tier":1,"relaxations":["geography"],"rankInTier":3},
 {"canonicalJobId":"f","tier":2,"relaxations":["geography","occupation"],"rankInTier":1},{"canonicalJobId":"g","tier":2,"relaxations":["geography","occupation"],"rankInTier":3}],"nextCursor":null}
{"snapshotId":"s7","tier":1,"serve":"dropped","reason":"expired snapshot dropped from serving","backfill":{"decision":"rebuild","snapshotId":"s7","tier":1,"reason":"snapshot s7 (tier 1) expired"}}
{"snapshotId":"s8","tier":2,"serve":"labeled_stale","label":"stale_servable","reason":"stale but within its servable window","backfill":null}
```

`b` and `e` have unknown eligibility and keep their pool rank, with nothing extra on them.

## Verification matrix — row 71

| Closeout | Proven offline | Owner gates (open) |
|---|---|---|
| Partial | Tier plans reject undeclared or out-of-order relaxations; continuation follows declared order with per-job provenance; `exhausted_all_tiers` is a data state only; unknown eligibility passes unchanged; expired snapshots are dropped with a rebuild decision; `stale_servable` is labeled | Route wiring (backend lane); snapshot store; serving changes in Recommended and Search; live behavior verification |
