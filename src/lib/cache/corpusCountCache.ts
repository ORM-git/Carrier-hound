/**
 * The active-jobs corpus count, cached.
 *
 * Why: the same count - `jobs_public`, the hidden-source filter, `is_active` and `status = 'active'` - is recomputed
 * for every authenticated request that needs it (/api/stats, /api/jobs/top10). It is one number, identical for every
 * reader, and it was the largest single consumer of database time in `pg_stat_statements` on 21 Dec 2026: 36,909
 * calls, 1,128 ms mean, 41,638 s of server execution over 13.2 days. The plan behind it is an index-only scan over
 * ~756k rows every time.
 *
 * The value is a corpus number, so it carries no per-user data and cannot leak one reader's view to another. Fresh
 * for a minute: a reader whose page is 20 rows of the same corpus cannot be contradicted by a total that is at most
 * a minute old, and a minute is far inside the window in which the count itself moves by anything a person notices.
 *
 * A cold cache is not a failure: the caller runs the count exactly as before and the answer is merely slower. The
 * last-good entry exists for the opposite case, a count that errors while a recent value is still known - the same
 * pattern /api/stats already uses for its public payload.
 *
 * Kill switch: CORPUS_COUNT_CACHE_DISABLED=true turns every read into a miss and every write into a no-op, so the
 * routes fall back to counting, with no deploy.
 *
 * The adapter itself is fail-open (see redis.ts): no credentials, a network error or a parse error is a miss.
 */
import { getRedis } from "@/lib/cache/redis";

export const CORPUS_COUNT_FRESH_SECONDS = 60;
export const CORPUS_COUNT_LAST_GOOD_SECONDS = 60 * 60;

const FRESH_KEY = "cc:v1:corpus:active-jobs";
const LAST_GOOD_KEY = "cc:v1:corpus:active-jobs:last-good";

export function corpusCountCacheEnabled(): boolean {
  try {
    return process.env.CORPUS_COUNT_CACHE_DISABLED !== "true";
  } catch {
    return true;
  }
}

function parseCount(raw: string | null): number | null {
  if (!raw) return null;
  const n = Number(raw);
  return Number.isInteger(n) && n >= 0 ? n : null;
}

/** The fresh value, or null on a miss, a kill switch, a malformed entry or any adapter failure. */
export async function readCorpusCount(): Promise<number | null> {
  if (!corpusCountCacheEnabled()) return null;
  try {
    return parseCount(await getRedis().get(FRESH_KEY));
  } catch {
    return null;
  }
}

/** A recent known value to stand in for a count that failed. Null on a miss or any failure. */
export async function readCorpusCountLastGood(): Promise<number | null> {
  if (!corpusCountCacheEnabled()) return null;
  try {
    return parseCount(await getRedis().get(LAST_GOOD_KEY));
  } catch {
    return null;
  }
}

/** Store a counted value: the fresh entry for the minute, and the last-good entry behind it. */
export async function writeCorpusCount(count: number): Promise<void> {
  if (!corpusCountCacheEnabled()) return;
  if (!Number.isInteger(count) || count < 0) return;
  try {
    const redis = getRedis();
    await redis.set(FRESH_KEY, String(count), { exSeconds: CORPUS_COUNT_FRESH_SECONDS });
    await redis.set(LAST_GOOD_KEY, String(count), { exSeconds: CORPUS_COUNT_LAST_GOOD_SECONDS });
  } catch {
    /* a cache write that fails changes nothing about the answer */
  }
}
