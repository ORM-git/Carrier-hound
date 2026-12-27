# One call per source - staging plan

Owner go, 24 Dec: collapse the description write and the `scoring_inputs` re-derive into the bulk call. Hop 1
(`readStoredBodies`, the "stored bodies only grow" rule) stays in JS. The insert-path dedupe read stays.

## What is in the patch

| file | what |
|---|---|
| `docs/proposed/20261224b_jobs_apply_updates_one_call.NOT_APPLIED.sql` | the extended function: guarded update + stored body (never shrinks) + the re-derive, one round trip. Return shape unchanged (`job_id` per applied row). The key-driven SET list and the loud raise on an unknown key are kept as deployed; rows are grouped by key set so a 25-row chunk with one key shape is one statement, not 25. The guard decides the same rows (`j.last_seen_at < r.last_seen_at`, the same row's stamp), checked by running the function, not by reading it. |
| `scripts/ingest.ts` | `workForRow()` decides the body and the re-derive once, for both paths; `tryBulkUpdateChunk()` carries them in the payload when the flag is on; `recordAppliedUpdate()` skips the two follow-up requests for rows the call already wrote. |
| `scripts/test-ingest-board-seen-bulk-updates.ts` | four cells: the payload carries the body and the value with the flag on; the payload is unchanged with it off; a shorter body is never offered; the type list stages the rollout. |
| `scripts/test-ingest-apply-updates-function.ts` | the function run for real in PGlite: every writable column a row carries is written and nothing it omits is touched; a named null is a write; two key shapes in one payload both apply; an unknown key raises; a missing `last_seen_at` raises and writes nothing; a stale stamp writes nothing; the body lands, a shorter one is refused, a lost race writes no body; `scoring_inputs` lands when present and the stored value survives when absent. |

Flags, both **off at merge**:

- `INGEST_ONE_CALL_UPDATES` - the behaviour.
- `INGEST_ONE_CALL_TYPES` - comma-separated adapter types the behaviour applies to. Empty means every type, so this
  is the staging lever and it must be set during the staged fire.

## Order, and what each step must show

1. **SQL applied** (owner, one statement). Flag off. Nothing changes: the function accepts the old payload because
   the new columns are optional. Check: one fire completes, `[Bulk Updates]` line unchanged, row counts unchanged.
2. **One source type, one fire.** `INGEST_ONE_CALL_UPDATES=true`, `INGEST_ONE_CALL_TYPES=bamboohr`. Compare against
   the previous fire on the same board: `written`, `updated`, `inserted` per source, and the write phase per source
   from the `[Source Summary]` lines.
3. **Spot check the bodies, not the counts.** For that type, `job_descriptions` rows touched in the window: none
   shorter than the row's previous body, and the ones that changed are longer. A count cannot see a truncated body.
4. **All types, next fire.** `INGEST_ONE_CALL_TYPES` cleared. Watch the write phase p50 against 3,658 ms.

## What would make me stop and come back

- **The re-derive count falling by any amount at all, even with `written` looking fine** (owner, 24 Dec). A silently
  skipped re-derive is invisible in a row count and shows up as stale scores days later, where nobody would connect it
  back to this patch. Any drop stops the rollout and comes back before the next fire.
- A source whose `written` drops while `fetched` holds: that is a row not landing, not a faster path.
- Any `job_descriptions` row shorter after the fire than before it.

## Expected

Write phase 3,658 ms p50 per source today, at ~600-700 ms per hop over 5-6 hops. One call plus the batched read is
**~1,300-1,400 ms**, and the fire that misses its two-hour window spends ~2.1 h of worker time in the write phase
today against ~40 minutes.
