/**
 * Run order for the ingest shards: a weighted interleave of the two tiers, with a per-run rotation.
 *
 * Two separate defects, both caused by the shard cut being a time cut.
 *
 * 1. The cut is where the clock runs out, and every run used to start again at the same first source, so the
 *    tail of each tier was never attempted. Shard-level rotation already exists in the workflow (hourly at
 *    :17 UTC, two of twelve, full twelve at 20:00 UTC); what was missing is rotation inside a shard.
 * 2. ATS boards sort first, and the ATS tier alone is longer than a run gets through, so the aggregator tier
 *    at the end was never reached at all, in any run, whatever the rotation did.
 *
 * So: rotate inside each tier by a phase taken from the run id, then interleave the rotated tiers four ATS to
 * one aggregator. ATS still leads (the first source is always ATS, and any prefix is at least four fifths ATS),
 * aggregators are spread through the list instead of trailing it, and the phase is a function of the run id
 * alone so a cancelled run can be reasoned about afterwards.
 *
 * The rotation step is a quarter of a tier, rounded to a whole number of shards, so the phase advances by a
 * quarter of each shard's own share per run and four consecutive runs cover a tier as long as a shard gets
 * through a quarter of its list. At the current 73 percent cut that is met with a wide margin, and coverage is
 * a hard bound rather than a probability.
 */
export const ROTATION_CYCLES = 4;
/** ATS boards per aggregator in the run order. */
export const ATS_PER_AGGREGATOR = 4;

/** The run's phase counter: the workflow run number, then the run id, then the hour bucket for manual runs. */
export function rotationPhase(env: Record<string, string | undefined>, nowMs: number = Date.now()): number {
  for (const raw of [env.GITHUB_RUN_NUMBER, env.GITHUB_RUN_ID]) {
    const n = Number(raw);
    if (Number.isFinite(n) && n > 0) return Math.floor(n);
  }
  return Math.floor(nowMs / 3_600_000);
}

/** The step for one tier: a quarter of one shard's share of it, kept a multiple of the shard count. */
export function rotationStep(tierLength: number, shards: number): number {
  const shardCount = Math.max(1, Math.floor(shards) || 1);
  const perShard = tierLength / shardCount;
  return Math.max(1, Math.round(perShard / ROTATION_CYCLES)) * shardCount;
}

/** Rotates one tier by the run's phase. Same phase and same list always give the same order. */
export function rotateTier<T>(tier: T[], phase: number, shards: number): T[] {
  if (tier.length < 2 || !(phase > 0)) return tier;
  const offset = (Math.floor(phase) * rotationStep(tier.length, shards)) % tier.length;
  return offset === 0 ? tier : [...tier.slice(offset), ...tier.slice(0, offset)];
}

/** Four ATS, then one aggregator, repeated; any remainder trails. Never starts with an aggregator. */
export function interleaveTiers<T>(ats: T[], aggregators: T[], ratio: number = ATS_PER_AGGREGATOR): T[] {
  if (aggregators.length === 0) return [...ats];
  if (ats.length === 0) return [...aggregators];
  const out: T[] = [];
  let a = 0;
  for (let i = 0; i < ats.length; i++) {
    out.push(ats[i]);
    a++;
    if (a % ratio === 0 && i + 1 <= ats.length) {
      const next = aggregators.shift();
      if (next !== undefined) out.push(next);
    }
  }
  return [...out, ...aggregators];
}

/** The order a run works through: rotate each tier, then interleave them. Tier order never inverts. */
export function buildRunOrder<T>(
  sources: T[],
  opts: { rotation: number; shards: number; isAts: (source: T) => boolean; ratio?: number }
): T[] {
  if (!Array.isArray(sources) || sources.length < 2) return sources;
  const ats: T[] = [];
  const aggregators: T[] = [];
  for (const source of sources) (opts.isAts(source) ? ats : aggregators).push(source);
  const phase = Number.isFinite(opts.rotation) && opts.rotation > 0 ? Math.floor(opts.rotation) : 0;
  return interleaveTiers(
    rotateTier(ats, phase, opts.shards),
    rotateTier(aggregators, phase, opts.shards),
    opts.ratio
  );
}

/**
 * Which shard a source belongs to: a function of the source's own id, never of its position.
 *
 * The cut used to be `sources.filter((_, idx) => idx % TOTAL_SHARDS === SHARD_INDEX)`, applied to the list AFTER
 * `buildRunOrder`. That made a source's shard depend on two things that change for reasons unrelated to the source:
 * the rotation phase, which is a function of the run number and so differs every fire, and every config edit above
 * the source, which shifts its index. Measured on 20 Dec: twelve full shard runs wrote 14,716 source keys, but only
 * **10,931 distinct** sources - about 3,800 writes in one cycle were the same source visited twice, while others were
 * visited by nobody, because the catalogue had been re-dealt between fires.
 *
 * Hashing the id makes the partition stable: the same source is in the same shard next cycle, whatever the rotation
 * phase and whatever rows were added or removed above it. FNV-1a, 32-bit, over the id's UTF-16 code units - small,
 * dependency-free, and the same number in every runtime this script runs in.
 */
export function shardForSourceId(id: string, shards: number): number {
  const total = Math.floor(Number(shards));
  if (!Number.isFinite(total) || total < 1) return 0;
  let hash = 0x811c9dc5;
  const key = String(id ?? "");
  for (let i = 0; i < key.length; i++) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % total;
}

/**
 * One shard's slice of a run's sources.
 *
 * The partition lives here rather than inline in the script so a test can drive the real cut: a cell that only checks
 * `shardForSourceId` in isolation, plus a grep for the right string in `ingest.ts`, goes green the day the cut is
 * renamed, moved into a helper, or quietly turned back into a positional filter. This is the function the run calls.
 *
 * Semantics are the ones the script had: with one shard, or a shard index outside the range, nothing is filtered out.
 */
export function partitionSources<T extends { id: string }>(
  sources: readonly T[],
  shardIndex: number,
  totalShards: number
): T[] {
  const list = Array.isArray(sources) ? sources.slice() : [];
  const total = Math.floor(Number(totalShards));
  const index = Math.floor(Number(shardIndex));
  if (!Number.isFinite(total) || total <= 1) return list;
  if (!Number.isFinite(index) || index < 0 || index >= total) return list;
  return list.filter((source) => shardForSourceId(source.id, total) === index);
}
