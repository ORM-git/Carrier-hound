#!/usr/bin/env node
/**
 * Which shard this fire covers, chosen from what actually ran rather than from the run number (25 Dec 2026).
 *
 * The defect this replaces: `shardForRun(runNumber, shards) = run % total` is a function of the run number alone, so
 * it has no memory of what happened. A fire that was skipped (the guard, the DB pre-flight) or replaced still
 * consumes a run number, and a fire that hit the deadline still counts as that shard's turn - so a shard that was
 * never visited waits a full rotation (about a day) for its next chance, and nothing records that it was missed.
 * Measured on 25 Dec: of the last 26 fires, four did no work at all and consumed their run number, and every fire
 * that did run ended on the deadline at 101.5-104.9 minutes.
 *
 * The rule, in main's words: rank shards by their most recent ATTEMPT, oldest first. Attempted means the fire
 * started and its job existed, whether it finished, was cancelled or hit the deadline; a fire that did no work
 * counts as NOT attempted, because the shard was not visited. Never pick the shard the previous fire picked - with
 * deadline stops dominating, that cap is load-bearing rather than a safety valve. Last completed is the tie-break.
 *
 * What this does not do: it fixes fairness, not throughput. If every fire still ends at the deadline, every shard
 * still leaves a tail on every visit; carry only ensures no shard waits two days for its turn.
 *
 * The record it reads is one row per fire in ingest_runs: a skipped fire writes no row, so the row's existence is
 * the attempt, and `per_source_counts.coverage.shard_progress.complete` is whether it finished.
 *
 * Usage: node scripts/ingest-shard-carry.mjs <run_number> [shards] [records-json]
 *   records-json: [{"shard": 3, "startedAt": "2026-12-25T03:41:55Z", "complete": false}, ...] newest first or not.
 * Prints the shard index to stdout. With no usable records it prints the current rotation's shard, so a first fire
 * after deploy, or a database that cannot be read, behaves exactly as it does today.
 */

export function shardForRun(runNumber, shards) {
  const total = Number(shards);
  const run = Number(runNumber);
  if (!Number.isSafeInteger(total) || total < 1) throw new Error(`shards must be a positive integer, got ${shards}`);
  if (!Number.isSafeInteger(run) || run < 0) throw new Error(`run number must be a non-negative integer, got ${runNumber}`);
  return run % total;
}

/**
 * @param {object} input
 * @param {number} input.runNumber
 * @param {number} input.shards
 * @param {Array<{shard:number|string, startedAt:string, complete?:boolean}>} [input.records]
 * @returns {{shard:number, reason:string}}
 */
export function chooseCarriedShard(input) {
  const total = Number(input.shards);
  if (!Number.isSafeInteger(total) || total < 1) throw new Error(`shards must be a positive integer, got ${input.shards}`);
  const records = Array.isArray(input.records) ? input.records : [];
  const usable = records
    .map((r) => ({
      shard: Number(r && r.shard),
      at: Date.parse((r && r.startedAt) || ''),
      complete: r && r.complete === true,
    }))
    .filter((r) => Number.isInteger(r.shard) && r.shard >= 0 && r.shard < total && Number.isFinite(r.at));

  if (usable.length === 0) {
    return { shard: shardForRun(input.runNumber, total), reason: 'no run records: using the rotation' };
  }

  // The previous fire is the newest record. It is never picked again, which is the cap on repeated carry.
  const previous = usable.reduce((a, b) => (b.at > a.at ? b : a));

  const state = new Map();
  for (let i = 0; i < total; i++) state.set(i, { shard: i, lastAttempt: null, lastComplete: null });
  for (const r of usable) {
    const s = state.get(r.shard);
    if (s.lastAttempt === null || r.at > s.lastAttempt) s.lastAttempt = r.at;
    if (r.complete && (s.lastComplete === null || r.at > s.lastComplete)) s.lastComplete = r.at;
  }

  const candidates = [...state.values()].filter((s) => s.shard !== previous.shard);
  candidates.sort((a, b) => {
    // Never attempted first: those shards have waited longest of all, and the record cannot say otherwise.
    const aAttempt = a.lastAttempt === null ? -Infinity : a.lastAttempt;
    const bAttempt = b.lastAttempt === null ? -Infinity : b.lastAttempt;
    if (aAttempt !== bAttempt) return aAttempt - bAttempt;
    const aDone = a.lastComplete === null ? -Infinity : a.lastComplete;
    const bDone = b.lastComplete === null ? -Infinity : b.lastComplete;
    if (aDone !== bDone) return aDone - bDone;
    return a.shard - b.shard;
  });

  const chosen = candidates[0];
  const why =
    chosen.lastAttempt === null
      ? 'never attempted in the records'
      : `last attempted ${new Date(chosen.lastAttempt).toISOString()}`;
  return { shard: chosen.shard, reason: `${why}; previous fire was shard ${previous.shard}` };
}

const invokedDirectly = process.argv[1] && process.argv[1].endsWith('ingest-shard-carry.mjs');
if (invokedDirectly) {
  try {
    const runNumber = process.argv[2];
    const shards = process.argv[3] ?? 12;
    let records = [];
    const raw = process.argv[4];
    if (raw && raw.trim() !== '') {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) records = parsed;
      } catch {
        records = [];
      }
    }
    const { shard } = chooseCarriedShard({ runNumber: Number(runNumber), shards: Number(shards), records });
    process.stdout.write(String(shard));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  }
}
