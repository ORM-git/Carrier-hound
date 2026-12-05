# Edge-case fixtures and offline flip rehearsal (#995 + #1000 + #1001), proposed

Tests and docs only. Nothing here changes a route, flag, scorer, cache adapter or validator, and no real flag is set.
Config states are simulated in-process (`process.env` of the vitest worker). Supabase is mocked and Redis is in-memory.
Stacked on #1006 (`test/flag-matrix`), which supplies the matrix fixtures and the all-OFF golden.

## Files
- `src/app/api/jobs/recommended/__tests__/fixtures/routeHarness.ts`: #1006's fakes moved into a shared module. The
  Supabase fake gains `.not/.gt/.gte/.lt/.lte`. In #1006 these are no-ops, so the salary and seniority gates could not be pinned there.
- `fixtures/edgeCases.ts`: the 9 fixtures below, as data plus contract checks.
- `edgeCases.test.ts`: every fixture in all 8 matrix states (72 tests), plus the AST no-network check.
- `flipRehearsal.test.ts`: walks the flip order. `REHEARSAL_OUT=<path>` writes the tables below.
- `scripts/edge-mutation-sweep.mjs` + `.github/workflows/edge-soak.yml`: a mutation sweep that runs on GitHub Actions
  only, for pull requests from `test/edge-*` branches.

## Edge cases and the contract each pins

| Id | Fixture | Contract pinned | States |
|---|---|---|---|
| E1 | Empty result set | 200, `jobs: []`, `totalCount: 0`, signed-in and guest, any page; no end message (row 49); a cached empty list stays empty | all 8 |
| E2 | Single job | Shown alone. Tiers on: `tierProvenance {tier:0, relaxations:[]}`; tiers off: no field. The page past it is empty, with the same `totalCount` and no end message | all 8 |
| E3 | All requirements unknown (row 50) | Same ids, order, `matchScore` and fields as the known-requirements twin pool; no "unverified" label; visitors salary-masked | all 8 |
| E4 | Salary hard-gate boundary | `salaryMin=100000` keeps 100000 and drops 99999 and `null`, in tier 0 **and** in widened tiers 1/2 | all 8 |
| E5 | Seniority hard-gate boundary | `experience=senior` keeps only Senior/Sr.; `experience=3-5` drops Senior/Lead; holds in widened tiers | all 8 |
| E6 | Tier exhaustion | Contract: paging all tiers ends in `exhausted_all_tiers`, `nextCursor: null`, each job once in tier order, no message field; empty pools exhaust at once. Route: paging to the end and one page past it gives no end message | all 8 |
| E7 | Tier 1 = saved country only | A role match abroad is tier 1 `[geography]`; an off-role job (other category, or an engineering job with another title such as "Data Engineer") is never tier 1; an explicit `location` filter keeps geography hard | all 8 (tiers-off: strict only) |
| E8 | Cache gate on `RANKING_POOL_VERSION` | Unset, `""` or whitespace: zero I/O **and** no adapter built; `wave:42`: zero I/O. `wave-42`: miss writes a `pool-wave-42` key, then a hit with one by-id query and the same body; a bump to `wave-43` gives a miss on a new key. Any tiers-on or cache-off state: zero I/O | all 8 |
| E9 | #1001 validator | `owner-2026-12-01-row49-row50` (decided) and undecided/null decode as `present` and encode. 21 lookalikes (case, whitespace, date, row, separator, Unicode hyphen, suffix/prefix, wrong types, status mismatch, slot typo) decode as `unknown`, and encode throws | all 8 (flag-independent) |

## Flip rehearsal (generated)

Order: #1006's recommendation. Tiers go first; the cache runs only while tiers are off; flips back in reverse. Step 8 is
a misconfiguration guard, not a step. The Redis store persists across steps, as a live one would. The "Replay" ids
refer to #1003's checklists (`docs/proposed/owner_decision_pack.md` section 6).

Reading note: at step 1, "guest all" changes only by gaining `tierProvenance {tier:0}`; its `totalCount` stays 7
(guests are not personalized, so nothing widens).


### Step 0: Merge #1001, #995, #1000 with every flag unset
Simulated state `T0C0P0`.

| Step | Do | What changed (vs previous step) | Stayed byte-identical | Owner should see live | Replay |
|---|---|---|---|---|---|
| 0 | Merge #1001, #995, #1000 with every flag unset | Starting state. Redis: 0 get / 0 set | 7/7 byte-identical to pre-wiring main (both requests) | Recommended unchanged; no `tierProvenance`; no Redis traffic | 995.1, 1001.1-1001.2; edge fixtures 9/9 pass (E1 E2 E3 E4 E5 E6 E7 E8 E9) |

### Step 1: Set `TIER_CONTINUATION_ENABLED=true` (Preview, then Production)
Simulated state `T1C0P0`.

| Step | Do | What changed (vs previous step) | Stayed byte-identical | Owner should see live | Replay |
|---|---|---|---|---|---|
| 1 | Set `TIER_CONTINUATION_ENABLED=true` (Preview, then Production) | Bodies: 7/7 cases changed: u1 all (totalCount 4→7); u1 page 1 of 2 (totalCount 4→7); u1 page 2 of 2 (totalCount 4→7); u1 last 7 days (totalCount 4→7); u1 explicit country IN (totalCount 4→5); u2 all (totalCount 4→7); guest all (totalCount 7→7). Redis: 0 get / 0 set | 0/7 cases identical to step 0; 0/7 byte-identical to pre-wiring main (both requests); tier-0 slice of "u1 all" = pre-wiring list | Widened jobs after the strict ones with `tierProvenance` tier 1 `["geography"]` / tier 2 `["geography","occupation"]`; larger `totalCount`; no end message; unknown-requirements jobs unlabeled; same scores | 995.2-995.5; edge fixtures 9/9 pass (E1 E2 E3 E4 E5 E6 E7 E8 E9) |

### Step 2: Unset `TIER_CONTINUATION_ENABLED` (flip back, or before any cache step)
Simulated state `T0C0P0`.

| Step | Do | What changed (vs previous step) | Stayed byte-identical | Owner should see live | Replay |
|---|---|---|---|---|---|
| 2 | Unset `TIER_CONTINUATION_ENABLED` (flip back, or before any cache step) | Bodies: 7/7 cases changed: u1 all (totalCount 7→4); u1 page 1 of 2 (totalCount 7→4); u1 page 2 of 2 (totalCount 7→4); u1 last 7 days (totalCount 7→4); u1 explicit country IN (totalCount 5→4); u2 all (totalCount 7→4); guest all (totalCount 7→7). Redis: 0 get / 0 set | 0/7 cases identical to step 1; 7/7 byte-identical to pre-wiring main (both requests) | Same as step 0 | 995.6; edge fixtures 9/9 pass (E1 E2 E3 E4 E5 E6 E7 E8 E9) |

### Step 3: Set `SHARED_RANKING_CACHE_ENABLED=true`, `RANKING_POOL_VERSION` unset
Simulated state `T0C1P0`.

| Step | Do | What changed (vs previous step) | Stayed byte-identical | Owner should see live | Replay |
|---|---|---|---|---|---|
| 3 | Set `SHARED_RANKING_CACHE_ENABLED=true`, `RANKING_POOL_VERSION` unset | Bodies: none of 7 cases changed. Redis: 0 get / 0 set | 7/7 cases identical to step 2; 7/7 byte-identical to pre-wiring main (both requests) | Zero Redis reads/writes; responses unchanged | 1000.1; edge fixtures 9/9 pass (E1 E2 E3 E4 E5 E6 E7 E8 E9) |

### Step 4: Set `RANKING_POOL_VERSION=wave-42`; load twice as the same signed-in user
Simulated state `T0C1P1`, pool `wave-42`.

| Step | Do | What changed (vs previous step) | Stayed byte-identical | Owner should see live | Replay |
|---|---|---|---|---|---|
| 4 | Set `RANKING_POOL_VERSION=wave-42`; load twice as the same signed-in user | Bodies: none of 7 cases changed. Redis: 12 get / 4 set (4 keys, pool wave-42) | 7/7 cases identical to step 3; 7/7 byte-identical to pre-wiring main (both requests) | First load writes one `cc:v1:ranking:u-…:pool-wave-42:…` key per user and filter set; second load hits (one by-id jobs query), identical body; guests never cached | 1000.2; edge fixtures 9/9 pass (E1 E2 E3 E4 E5 E6 E7 E8 E9) |

### Step 5: Bump `RANKING_POOL_VERSION=wave-43` (new ingestion wave)
Simulated state `T0C1P1`, pool `wave-43`.

| Step | Do | What changed (vs previous step) | Stayed byte-identical | Owner should see live | Replay |
|---|---|---|---|---|---|
| 5 | Bump `RANKING_POOL_VERSION=wave-43` (new ingestion wave) | Bodies: none of 7 cases changed. Redis: 12 get / 4 set (4 keys, pool wave-43) | 7/7 cases identical to step 4; 7/7 byte-identical to pre-wiring main (both requests) | Miss on a new `pool-wave-43` key, then hit; bodies unchanged | 1000.3; edge fixtures 9/9 pass (E1 E2 E3 E4 E5 E6 E7 E8 E9) |

### Step 6: Flip back: unset `RANKING_POOL_VERSION`
Simulated state `T0C1P0`.

| Step | Do | What changed (vs previous step) | Stayed byte-identical | Owner should see live | Replay |
|---|---|---|---|---|---|
| 6 | Flip back: unset `RANKING_POOL_VERSION` | Bodies: none of 7 cases changed. Redis: 0 get / 0 set | 7/7 cases identical to step 5; 7/7 byte-identical to pre-wiring main (both requests) | Cache I/O stops at once; responses unchanged | 1000.4 (part 1); edge fixtures 9/9 pass (E1 E2 E3 E4 E5 E6 E7 E8 E9) |

### Step 7: Flip back: unset `SHARED_RANKING_CACHE_ENABLED`
Simulated state `T0C0P0`.

| Step | Do | What changed (vs previous step) | Stayed byte-identical | Owner should see live | Replay |
|---|---|---|---|---|---|
| 7 | Flip back: unset `SHARED_RANKING_CACHE_ENABLED` | Bodies: none of 7 cases changed. Redis: 0 get / 0 set | 7/7 cases identical to step 6; 7/7 byte-identical to pre-wiring main (both requests) | Same as step 0 | 1000.4; edge fixtures 9/9 pass (E1 E2 E3 E4 E5 E6 E7 E8 E9) |

### Step 8: Guard (not a step): tiers and cache both on, pool set, by mistake
Simulated state `T1C1P1`, pool `wave-42`.

| Step | Do | What changed (vs previous step) | Stayed byte-identical | Owner should see live | Replay |
|---|---|---|---|---|---|
| 8 | Guard (not a step): tiers and cache both on, pool set, by mistake | Bodies: 7/7 cases changed: u1 all (totalCount 4→7); u1 page 1 of 2 (totalCount 4→7); u1 page 2 of 2 (totalCount 4→7); u1 last 7 days (totalCount 4→7); u1 explicit country IN (totalCount 4→5); u2 all (totalCount 4→7); guest all (totalCount 7→7). Redis: 0 get / 0 set | 0/7 cases identical to step 7; 0/7 byte-identical to pre-wiring main (both requests); tier-0 slice of "u1 all" = pre-wiring list | Exactly step 1's output; zero Redis traffic (cache bypassed with tiers on) | M3, M6; edge fixtures 9/9 pass (E1 E2 E3 E4 E5 E6 E7 E8 E9) |

## Mutation checks (GitHub Actions, `edge-soak.yml`)

Each mutation edits one file in the CI checkout. It must fail the edge suite, and the file is restored byte-identical.
Results: see the run summary on this PR.

| Mutation | Expected to be caught by |
|---|---|
| Salary gate off by one (`minVal - 1`) | E4 |
| Salary gate skipped on widened tiers | E4 |
| Seniority gate skipped on widened tiers | E5 |
| Added `endOfResults: true` to the response | E1, E2, E6 (row 49 check) |
| Dropped the `RANKING_POOL_VERSION` gate | E8 (adapter-construction check) |
| Geography relaxation also drops role and category | E7 (first CI run: a roles-only mutation survived because `categories` still fenced; fixture and mutation strengthened) |
| Validator accepts any `owner-2026-12-01*` id | E9 |
