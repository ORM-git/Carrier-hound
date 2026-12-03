# Flag-matrix integration proof (#995 + #1000 + #1001), proposed

`src/app/api/jobs/recommended/__tests__/flagMatrix.test.ts` runs the real `/api/jobs/recommended` handler, end to end,
across every flag combination. Supabase is mocked and Redis is in-memory; nothing touches the network or a real
database, and no real flag is changed.

**Runtime dimensions:**
- `TIER_CONTINUATION_ENABLED` (T, #995)
- `SHARED_RANKING_CACHE_ENABLED` (C, #1000)
- `RANKING_POOL_VERSION` set or unset (P)

That gives **8 states** (`T0C0P0` … `T1C1P1`). Each state runs **7 cases** (u1 all, u1 page 1 of 2, u1 page 2 of 2,
u1 last 7 days, u1 explicit `country_code=IN`, u2 all, guest), and each case is requested **twice** (a miss, then a hit).

**#1001 has no flag.** It's a pure validator that the route never imports (V1), so no flag state can reach it. Its rule
is checked as a constant (V2).

**Baseline artifact:** `__tests__/fixtures/flag-matrix-all-off.golden.json`. It was captured by running this suite's
`baseline capture` test against pre-wiring main `ec672c6b` (route unchanged since before #995) with a fixed clock
(`2026-12-01T09:00:00Z`). The capture ran in a temporary worktree under the session scratchpad, removed afterwards.

## Matrix results (state × proof)

✓ = asserted and passing; — = not applicable to that state.

| Proof | T0C0P0 | T0C0P1 | T0C1P0 | T0C1P1 | T1C0P0 | T1C0P1 | T1C1P0 | T1C1P1 |
|---|---|---|---|---|---|---|---|---|
| M1 all-OFF byte-identical to pre-wiring main | ✓ | — | — | — | — | — | — | — |
| M2 pool version alone changes nothing | — | ✓ | — | — | — | — | — | — |
| M3 zero cache reads/writes **and** no adapter constructed | ✓ | ✓ | ✓ | — | ✓ | ✓ | ✓ | ✓ |
| M4 cache on: bodies equal all-OFF; repeat = 1 by-id query; guests uncached | — | — | — | ✓ | — | — | — | — |
| M5 no cross-keying: 4 keys (u1 × 3 filter sets, u2 × 1), all `pool-wave-42` | — | — | — | ✓ | — | — | — | — |
| M6 tier output identical whatever C and P are (no interference) | — | — | — | — | ✓ | ✓ | ✓ | ✓ |
| M7 widened jobs shown with `tierProvenance` (tiers on) / no field (tiers off) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| M8 row 49: no end-of-results message or flag | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| M9 row 50: unknown-requirements twin shown, unlabeled, with its twin's score | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| M10 each job's score and revision identical in every state | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| M11 explicit filter-bar country: only occupation widens | — | — | — | — | ✓ | ✓ | ✓ | ✓ |
| M12 tier 0 of a tiers-on response equals the all-OFF strict list | — | — | — | — | ✓ | ✓ | ✓ | ✓ |

The cache is active in exactly one state, `T0C1P1`. With tiers on, the cache is **bypassed by design**: #978's value
has no tier provenance, so caching tier output would drop it (M3 and M6).

## Mutation checks (route edited temporarily, restored byte-identical, checked with `cmp`)

| Mutation | Caught by |
|---|---|
| `TIER_CONTINUATION_ENABLED` default forced on (`!== "false"`) | M1, M2, M4, M7, M10, M12, baseline |
| `SHARED_RANKING_CACHE_ENABLED` default forced on | M3 |
| `RANKING_POOL_VERSION` gate dropped | M3 (adapter-construction check) |
| Fallback pool version when unset (`?? "v0"`) | M3 |
| Cross-keying: filters dropped from the cache key | M5 |

**Finding (not a defect):** with the pool-version gate dropped, I/O stays at zero anyway, because #978's
`buildRankedListKey` rejects the missing pool version (`INVALID_KEY_PART`) and the route catches it. That is defense in
depth. But the route would still build the adapter and log a "cache skipped" warning on every request. The first
version of M3 only checked I/O and missed this mutation, so M3 now also requires that no adapter is constructed.

**Defects exposed: none.** No failing test is included.

## Flip order (recommendation for the owner)

1. **Merge #1001 first.** It has no flag and only widens a validator that nothing on the request path imports (V1).
2. **Merge #995 and #1000 with every flag unset.** M1 and M2 prove that unset flags, and even a pool version set on its
   own, give byte-identical output to pre-wiring main.
3. **Choose which feature to run, because they don't compose.** With `TIER_CONTINUATION_ENABLED=true` the cache is
   bypassed, so enabling the cache at the same time changes nothing (M3, M6).
   - **Recommended first:** tiers. Rows 49/50 are settled owner policy and visible to users. Verify with #1003's 995
     checklist in Preview, then Production.
4. **Cache (only while tiers are off, after the storage decision and credentials):**
   - Set `SHARED_RANKING_CACHE_ENABLED=true` with `RANKING_POOL_VERSION` **unset**, and confirm zero Redis calls live (M3).
   - Then set `RANKING_POOL_VERSION`, and confirm a miss then a hit with identical bodies (M4).
   - Bump the pool version on every ingestion wave.
5. **Running both later** needs a tier-aware cache value: #978 plus provenance. That would be a new, owner-approved
   change; until then the combination is safe but the cache does nothing.
6. **Flip back in reverse order:** unset `RANKING_POOL_VERSION` (cache I/O stops at once), then
   `SHARED_RANKING_CACHE_ENABLED`, then `TIER_CONTINUATION_ENABLED`. Each unset state is one of the proven matrix states.
