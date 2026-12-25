#!/usr/bin/env node
/**
 * Which shard the next fire should cover, from what has actually been fetched.
 *
 * The rotation used to be `run_number % 12` (scripts/ingest-shard-rotation.mjs). That counts FIRES, and it assumes
 * every fire happens. On 25 Dec 2026 six of twelve shards went unrun in one cycle: the fires were created and
 * skipped (a run already existed, a run was in progress, a recent real run was inside the guard window), each
 * skip still consumed a run number, and the shard that number would have covered was not fetched until the
 * rotation came round twelve fires later. Nothing noticed, because nothing owns coverage - `expected_shards` is
 * written for observability and no code reads it.
 *
 * So the index cannot come from the run number. It comes from the runs that actually ran: the shard whose newest
 * completed run is oldest goes next, and a shard that has never run goes first. A skipped fire then cannot burn a
 * shard, because a fire that does not run writes no row and the next fire still sees that shard as the stalest.
 *
 * Fail-open, deliberately: no rows, an unreadable answer or a nonsense one falls back to the run-number rotation,
 * which is exactly today's behaviour. A chooser that stops the crawl would be worse than the defect it fixes.
 */

/** Shards that have never run sort before every shard that has. */
const NEVER = -1;

/**
 * The shard to run next.
 *
 * @param {object} args
 * @param {number} args.shards        total shards (12)
 * @param {number} args.runNumber     the workflow run number, used only as the fallback and as the tie-break phase
 * @param {Array<{shard_id:number|null, finished_at:string|null, status?:string|null}>} args.recentRuns
 * @returns {{shard:number, reason:string}}
 */
export function chooseShard({ shards, runNumber, recentRuns }) {
  const total = Math.floor(Number(shards));
  if (!Number.isSafeInteger(total) || total < 1) throw new Error(`shards must be a positive integer, got ${shards}`);
  const fallback = () => ({
    shard: ((Number(runNumber) % total) + total) % total,
    reason: 'run-number rotation (no usable run rows)',
  });
  const rows = Array.isArray(recentRuns) ? recentRuns : [];
  const newest = new Array(total).fill(null);
  for (const row of rows) {
    // null is not shard 0: Number(null) is 0, and a row that does not say which shard it ran must not be read as
    // evidence that shard 0 is fresh.
    if (row?.shard_id === null || row?.shard_id === undefined) continue;
    const id = Number(row.shard_id);
    if (!Number.isInteger(id) || id < 0 || id >= total) continue;
    // A failed run still fetched part of its slice, so it counts as coverage. So does a RUNNING one: a shard that
    // is being fetched right now must not be chosen again, or two fires would walk the same slice. The cost of that
    // choice is that a killed run's row could hold a shard back, which is exactly what the GitHub-conclusion sweep
    // (closeRunsGithubSaysAreOver) closes within minutes now that it exists.
    const at = row?.finished_at ? Date.parse(row.finished_at) : row?.started_at ? Date.parse(row.started_at) : NaN;
    const stamp = Number.isFinite(at) ? at : NEVER;
    if (newest[id] === null || stamp > newest[id]) newest[id] = stamp;
  }
  if (newest.every((value) => value === null)) return fallback();
  let best = -1;
  let bestAt = Infinity;
  for (let id = 0; id < total; id++) {
    const at = newest[id] === null ? NEVER : newest[id];
    if (at < bestAt) { bestAt = at; best = id; }
  }
  if (best < 0) return fallback();
  const reason = bestAt === NEVER
    ? `shard ${best} has never run`
    : `shard ${best} last ran ${new Date(bestAt).toISOString()}`;
  return { shard: best, reason };
}

/** The shard id inside an ingest_runs row's coverage, or null when the row does not carry one. */
export function shardIdFromRunRow(row) {
  const cov = row?.coverage ?? row?.per_source_counts?.coverage ?? null;
  const id = Number(cov?.shard_id);
  return Number.isInteger(id) ? id : null;
}

/**
 * The CLI the workflow calls.
 *
 * Reads the last few dozen runs and prints one shard index. Every failure path prints the run-number rotation
 * instead, because a chooser that stops the crawl is worse than the defect it fixes.
 */
async function main() {
  const [runNumberArg, shardsArg, requested] = process.argv.slice(2);
  const shards = Number(shardsArg || 12);
  const runNumber = Number(runNumberArg || 0);
  if (requested !== undefined && String(requested).trim() !== '') {
    // A dispatch that names a shard keeps its meaning: recovery is steered by hand.
    console.log(String(requested).trim());
    return;
  }
  const url = (process.env.SB_URL || '').replace(/\/$/, '');
  const key = process.env.SB_KEY || '';
  const fallback = String(((runNumber % shards) + shards) % shards);
  if (!url || !key) {
    console.error('[shard-choice] no database credentials: run-number rotation');
    console.log(fallback);
    return;
  }
  try {
    const res = await fetch(
      `${url}/rest/v1/ingest_runs?select=coverage,per_source_counts,status,finished_at,started_at&order=started_at.desc&limit=48`,
      { headers: { apikey: key, Authorization: `Bearer ${key}` } }
    );
    if (!res.ok) throw new Error(`ingest_runs read ${res.status}`);
    const rows = await res.json();
    const recentRuns = (Array.isArray(rows) ? rows : []).map((row) => ({
      shard_id: shardIdFromRunRow(row),
      status: row?.status ?? null,
      finished_at: row?.finished_at ?? null,
      started_at: row?.started_at ?? null,
    }));
    const { shard, reason } = chooseShard({ shards, runNumber, recentRuns });
    console.error(`[shard-choice] ${reason}`);
    console.log(String(shard));
  } catch (err) {
    console.error(`[shard-choice] ${err?.message || err}: run-number rotation`);
    console.log(fallback);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => { console.error(`[shard-choice] ${err?.message || err}`); console.log(String(Number(process.argv[2] || 0) % 12)); });
}
