# Flip-day runbook: #995 tiers, #1000 cache, #1001 validator (proposed)

**For the owner.** Agent B never flips a flag or runs a probe against a live environment.

**Sources:**
- The checklists in `docs/proposed/owner_decision_pack.md` section 6 (#1003).
- The rehearsal tables in `docs/proposed/edge_cases_flip_rehearsal.md` (#1009).

**What's new here:** nothing is re-derived. These cards add the order, a 15-minute watch list, the read-only probes in
`scripts/flip-probes/` and rollback. Every "Expected live signal" line quotes a rehearsal table cell verbatim. This is
checked by `src/app/api/jobs/recommended/__tests__/flipProbes.test.ts`.

**Common to every card:**
- **Where:** Cloudflare Pages project → Settings → Environment variables, per environment (Preview first, then Production).
- **Values:** only the exact value `true` turns a flag on. Redeploy after each change.
- **Probe account:** a signed-in test account whose saved country has few matching jobs, so tier 0 runs out.
  Put its bearer token in `FLIP_PROBE_TOKEN`; the probes send only `GET /api/jobs/recommended`.
- **Order** (rehearsal steps 0–7): baseline → tiers card → back to baseline → cache card, **only while tiers are off**.
  Rehearsal step 8 shows that tiers + cache together is safe but leaves the cache inert.

---

## Card 0: flag-OFF baseline (run before every flip)

1. Confirm `TIER_CONTINUATION_ENABLED`, `SHARED_RANKING_CACHE_ENABLED` and `RANKING_POOL_VERSION` are all unset.
2. Run, immediately before flipping:
   `FLIP_PROBE_TOKEN=… node scripts/flip-probes/probe.mjs baseline --url https://<env-origin> --save baseline.json`
- Expected live signal (rehearsal step 0): "Recommended unchanged; no `tierProvenance`; no Redis traffic"
- Pass = the probe prints `PASS: baseline probe`. Keep `baseline.json` for the next card.

## Card 1: #995 tier continuation (`TIER_CONTINUATION_ENABLED`)

**Flip**
1. Run Card 0 (save `baseline.json`).
2. Set `TIER_CONTINUATION_ENABLED=true` in **Preview**, redeploy, and run:
   `node scripts/flip-probes/probe.mjs tiers --url https://<preview-origin> --baseline baseline.json`
3. If it passes, repeat Card 0 and step 2 for **Production**.

**Expected**
- Expected live signal (rehearsal step 1): "Widened jobs after the strict ones with `tierProvenance` tier 1 `["geography"]` / tier 2 `["geography","occupation"]`; larger `totalCount`; no end message; unknown-requirements jobs unlabeled; same scores"
- The probe checks: provenance on every job, tier order, relaxations, no end message, no label, tier 0 equal to the baseline, `totalCount` ≥ baseline, identical scores. These match #1003 995.2–995.5.

**Watch for 15 minutes**
- **Error logs** for `/api/jobs/recommended`: `Tier continuation query failed; serving the strict pool` (a widened query failed;
  users still get the strict list) and `Tier continuation plan rejected; serving the strict pool`. Either one repeating means roll back.
- **5xx rate and p95 latency** on the route. Each personalized request runs up to 2 extra pool queries (one per widened tier),
  so latency rises somewhat; a sharp rise means roll back.
- **Spot-check** one account with a saved country and one without. The account without a saved country widens only occupation,
  so tier 1 shows `["occupation"]`.

**Rollback**
- Unset `TIER_CONTINUATION_ENABLED`, redeploy, then run Card 0.
- Expected live signal (rehearsal step 2): "Same as step 0"

## Card 2: #1000 shared ranked-list cache (`SHARED_RANKING_CACHE_ENABLED` + `RANKING_POOL_VERSION`)

**Prerequisites** (from #1003):
- The storage decision is made.
- `UPSTASH_REDIS_REST_URL` and `UPSTASH_REDIS_REST_TOKEN` are set by the owner.
- **`TIER_CONTINUATION_ENABLED` is unset.** With tiers on, the cache is bypassed.

**Flip**
1. Run Card 0.
2. Set `SHARED_RANKING_CACHE_ENABLED=true` with `RANKING_POOL_VERSION` **unset**. Redeploy, then run
   `node scripts/flip-probes/probe.mjs cache --url https://<origin> --baseline baseline.json`
   - Expected live signal (rehearsal step 3): "Zero Redis reads/writes; responses unchanged"
   - Also confirm the Redis provider dashboard shows 0 operations.
3. Set `RANKING_POOL_VERSION=<current wave id>` (no `:`, `*`, `?`, `[`, `]` or spaces). Redeploy and run the same probe.
   - Expected live signal (rehearsal step 4): "First load writes one `cc:v1:ranking:u-…:pool-wave-42:…` key per user and filter set; second load hits (one by-id jobs query), identical body; guests never cached"
   - The probe sees the "identical body" part. Keys and hit/miss counts appear only in the provider dashboard (key
     `cc:v1:ranking:u-…:pool-<wave>:…`).
4. On each ingestion wave, bump `RANKING_POOL_VERSION`.
   - Expected live signal (rehearsal step 5): "Miss on a new `pool-wave-43` key, then hit; bodies unchanged"

**Watch for 15 minutes**
- **Logs:** `Ranked-list cache skipped` warnings mean the key was unusable; check the pool version's characters. A steady
  stream of `Ranked-list cache write skipped` means Redis writes are failing. The route fails open, so users are
  unaffected, but the cache is doing nothing.
- **Redis provider dashboard:** reads and writes appear only for signed-in Recommended loads; guests are never cached.
- **Latency:** repeat loads should be faster (one by-id query instead of the pool query).

**Rollback** (reverse order)
1. Unset `RANKING_POOL_VERSION`; cache I/O stops immediately.
   - Expected live signal (rehearsal step 6): "Cache I/O stops at once; responses unchanged"
2. Unset `SHARED_RANKING_CACHE_ENABLED`, redeploy, and run Card 0.
   - Expected live signal (rehearsal step 7): "Same as step 0"

**Misconfiguration guard:** with tiers and cache both on:
- Expected live signal (rehearsal step 8): "Exactly step 1's output; zero Redis traffic (cache bypassed with tiers on)"
- The `cache` probe reports FAIL on its "tiers off" check, telling you to unset tiers first.

## Card 3: #1001 snapshot policy validator (no flag)

**Nothing to flip.** The validator is a pure contract; the Recommended route never imports it (flag matrix proof V1), so it has
**no live signal and no HTTP probe**. Verification is offline only, for example after a deploy that touches `src/lib/checklist/`:

```
npx vitest run src/app/api/jobs/recommended/__tests__/flipReplay.test.ts -t "1001"
npx vitest run src/app/api/jobs/recommended/__tests__/edgeCases.test.ts -t "E9"
```

**Expected:**
- `owner-2026-12-01-row49-row50` (decided) and undecided/null decode `present`.
- Any other id, including the 21 lookalikes in E9, decodes `unknown`.

**Rollback:** not applicable. A regression shows up as a failing test in CI, not in production behavior.
