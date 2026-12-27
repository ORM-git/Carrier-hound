#!/usr/bin/env node
/**
 * Which shard a scheduled ingest fire covers.
 *
 * A fire is one wave: one shard, one job, sized to finish inside the job timeout. Coverage comes from the
 * rotation, so the index has to advance once per fire. Deriving it from the hour does not do that - with an
 * even-hour cadence the hour steps by two, so `hour % shards` visits only every other shard and half the
 * sources are never fetched. GitHub's run_number is monotonic per workflow, so it counts fires exactly.
 *
 * Usage: node scripts/ingest-shard-rotation.mjs <run_number> [shards] [requested_shard]
 * Prints the shard index to stdout.
 *
 * The third argument exists for one case: recovering a specific shard after a fire was lost. The rotation cannot be
 * steered - the index is a function of the run number - so without it the only way back to a missed shard is to wait
 * for the rotation to come round, which is up to a day. Empty means "use the rotation", which is every scheduled fire
 * and every dispatch that does not ask.
 */

export function shardForRun(runNumber, shards) {
  const total = Number(shards);
  const run = Number(runNumber);
  if (!Number.isSafeInteger(total) || total < 1) throw new Error(`shards must be a positive integer, got ${shards}`);
  if (!Number.isSafeInteger(run) || run < 0) throw new Error(`run number must be a non-negative integer, got ${runNumber}`);
  return run % total;
}

/**
 * The shard a fire should cover: the requested one when a dispatch asked for it, the rotation otherwise.
 *
 * Validation is deliberately loud. A request that is out of range or not a whole number fails the run rather than
 * falling through to the rotation, because a silent fall-through covers a shard nobody asked for while the one that
 * was asked for goes unfetched - the exact failure the third argument exists to fix.
 */
export function resolveShard(requested, runNumber, shards = 12) {
  const total = Number(shards);
  if (!Number.isSafeInteger(total) || total < 1) throw new Error(`shards must be a positive integer, got ${shards}`);
  const raw = requested == null ? '' : String(requested).trim();
  if (raw === '') return shardForRun(runNumber, total);
  if (!/^[0-9]+$/.test(raw)) {
    throw new Error(`shard must be a whole number from 0 to ${total - 1}, got "${raw}"`);
  }
  const requestedIndex = Number(raw);
  if (!Number.isSafeInteger(requestedIndex) || requestedIndex < 0 || requestedIndex >= total) {
    throw new Error(`shard must be from 0 to ${total - 1}, got "${raw}"`);
  }
  return requestedIndex;
}

const invokedDirectly = process.argv[1] && process.argv[1].endsWith('ingest-shard-rotation.mjs');
if (invokedDirectly) {
  try {
    process.stdout.write(String(resolveShard(process.argv[4], process.argv[2], process.argv[3] ?? 12)));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  }
}
