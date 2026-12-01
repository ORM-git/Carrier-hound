# Flip-day probes (owner-run, read-only)

These are tools for the **owner**. They confirm live behavior after each flag flip, using the cards in `docs/proposed/flip_day_runbook.md`.
Agents never run them against production or staging. They were tested only against offline fixture responses
(`src/app/api/jobs/recommended/__tests__/flipProbes.test.ts`).

**What they do:**
- Send `GET <origin>/api/jobs/recommended?<query>` with `Authorization: Bearer $FLIP_PROBE_TOKEN`.
- Make no other request: no POST, no body, no auth, flag or data change.
- Write nothing except, with `--save`, a local JSON file of the baseline response.

**Requirements:**
- Node 18 or later (built-in `fetch`).
- A signed-in test account's bearer token in `FLIP_PROBE_TOKEN`. Tiers and cache act only for signed-in users.

| Command | When | Judges against |
|---|---|---|
| `node scripts/flip-probes/probe.mjs baseline --url <origin> --save baseline.json` | All flags unset, right before a flip; and after every rollback | Rehearsal steps 0, 2, 7: no `tierProvenance`, no end message, no label |
| `node scripts/flip-probes/probe.mjs tiers --url <origin> --baseline baseline.json` | After `TIER_CONTINUATION_ENABLED=true` | Rehearsal step 1 (#1003 995.2–995.5): provenance on every job, tier order and relaxations, tier 0 = baseline, `totalCount` ≥ baseline, same scores, no end message, no label |
| `node scripts/flip-probes/probe.mjs cache --url <origin> --baseline baseline.json` | After the cache flag (and pool version), tiers off | Rehearsal steps 3–6 (#1003 1000.1–1000.3): two loads identical, equal to baseline, tiers off |

**Options:** `--query "pageSize=50"` (default) applies the same query to every mode; keep it identical between baseline and later probes.

**Output:** one `PASS`/`FAIL` line per check, then an overall verdict. Exit code 0 means PASS, 1 FAIL, 2 a usage or request error.

**Limits:**
- Live data drifts, so run `baseline` **immediately** before flipping. A new ingestion wave between baseline and probe can
  fail the "equals the flag-off list" checks without any flag problem. If that happens, re-run baseline with flags off.
- The route's `date` field is relative and is never compared.
- Redis reads and writes, and cache hit/miss, are not visible over HTTP. Check them in the Redis provider dashboard (runbook Card 2).
- The #1001 validator has no HTTP surface; runbook Card 3 gives its offline check.
