/**
 * Shared rules for adapters that can fetch a full posting body per job.
 *
 * Two things live here so every adapter answers them the same way:
 *
 * 1. What counts as a description we already hold. A row is NOT described just because the
 *    column is non-empty: several feeds carry a short list snippet (Oracle's ShortDescriptionStr
 *    is ~129 chars) that reads as a complete description to anything downstream - the match score,
 *    the skills extractor, the detail page. A stored body shorter than the floor below is treated
 *    as missing when the source has a detail endpoint to do better.
 *
 *    The floor is 400 characters because that is above every list snippet measured (Oracle 129,
 *    the 1,500-char caps the old adapters used are well above it) and below the shortest genuine
 *    posting bodies we store (median 5-8k; the 4,000 cap is where real bodies land). A real
 *    posting under 400 characters is possible but rare, and re-fetching one costs a single
 *    request, so the floor errs toward "fetch it again" rather than "trust a stub".
 *
 * 2. How much of a board's fetch budget detail requests may take. The pipeline fetches every
 *    source inside a per-source timeout, and detail requests are paced at one per second per
 *    registrable domain (all BambooHR tenants share bamboohr.com, all Oracle tenants share
 *    oraclecloud.com), so a board that spends its whole budget on details writes nothing at all.
 *    The pattern is SmartRecruiters': stop starting new details at 60% of the budget and keep
 *    what is already collected.
 *
 * Backlog is deliberately NOT retried here. A stored row with no usable description is left to
 * the dedicated backfill (scripts/backfill-source-descriptions.ts); retrying it inside the hourly
 * shard is how 38k rows would turn into 38k requests inside one day's fires.
 */
import { FetchContext } from './types';

export const DESCRIPTION_STUB_FLOOR = 400;

/** True when the stored text is not a usable description (empty, or a list snippet). */
export function isStubDescription(text: string | null | undefined, listStub?: string | null): boolean {
  const t = (text || '').trim();
  if (!t) return true;
  if (t.length < DESCRIPTION_STUB_FLOOR) return true;
  if (listStub && t === listStub.trim()) return true;
  return false;
}

/** Whether this posting may spend a detail request (see FetchContext.detailOnly). */
export function detailWanted(ctx: FetchContext | undefined, sourceJobId: string): boolean {
  return !ctx?.detailOnly || ctx.detailOnly.has(sourceJobId);
}

export interface DetailBudget {
  /** No new detail request starts after this instant. */
  deadline: number;
  /** Injectable clock (FetchContext.now), so a deadline can be tested without waiting. */
  now: () => number;
}

export function detailBudget(ctx: FetchContext | undefined, startedAt: number): DetailBudget {
  const now = ctx?.now ?? Date.now;
  const budgetMs = Math.max(5_000, ctx?.timeoutMs ?? 60_000);
  return { deadline: startedAt + budgetMs * 0.6, now };
}

/** What one board's detail pass did, for the run log. */
export interface DetailPassStats {
  fetched: number;
  reused: number;
  backlog: number;
  deferred: number;
}

export function emptyDetailStats(): DetailPassStats {
  return { fetched: 0, reused: 0, backlog: 0, deferred: 0 };
}

export function logDetailPass(sourceName: string, stats: DetailPassStats): void {
  if (stats.fetched || stats.backlog || stats.deferred) {
    console.log(
      `   ⏱ [Detail Budget] ${sourceName}: ${stats.fetched} fetched, ${stats.reused} reused from storage, ` +
        `${stats.backlog} backlog left to the backfill, ${stats.deferred} deferred to the next run.`
    );
  }
}
