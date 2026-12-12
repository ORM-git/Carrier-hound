#!/usr/bin/env node
/**
 * Which shard a scheduled ingest fire covers.
 *
 * A fire is one wave: one shard, one job, sized to finish inside the job timeout. Coverage comes from the
 * rotation, so the index has to advance once per fire. Deriving it from the hour does not do that - with an
 * even-hour cadence the hour steps by two, so `hour % shards` visits only every other shard and half the
 * sources are never fetched. GitHub's run_number is monotonic per workflow, so it counts fires exactly.
 *
 * Usage: node scripts/ingest-shard-rotation.mjs <run_number> [shards]
 * Prints the shard index to stdout.
 */

export function shardForRun(runNumber, shards) {
  const total = Number(shards);
  const run = Number(runNumber);
  if (!Number.isSafeInteger(total) || total < 1) throw new Error(`shards must be a positive integer, got ${shards}`);
  if (!Number.isSafeInteger(run) || run < 0) throw new Error(`run number must be a non-negative integer, got ${runNumber}`);
  return run % total;
}

const invokedDirectly = process.argv[1] && process.argv[1].endsWith('ingest-shard-rotation.mjs');
if (invokedDirectly) {
  try {
    process.stdout.write(String(shardForRun(process.argv[2], process.argv[3] ?? 12)));
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err));
    process.exit(2);
  }
}
