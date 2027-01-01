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
 *    That number is the default and not a fact about each source: one flat floor makes a source's short real bodies
 *    look like stubs. A caller can pass its source's own floor, and that number must come from a measurement of the
 *    lengths of that source's bodies. No source has one yet, so every caller uses the default.
 *
 * 2. How much of a board's fetch budget detail requests may take. The pipeline fetches every
 *    source inside a per-source timeout, and detail requests are paced at one per second per
 *    registrable domain (all BambooHR tenants share bamboohr.com, all Oracle tenants share
 *    oraclecloud.com), so a board that spends its whole budget on details writes nothing at all.
 *    The pattern is SmartRecruiters': stop starting new details at 60% of the budget and keep
 *    what is already collected.
 *
 * Backlog used to be left entirely to the dedicated backfill (scripts/backfill-source-descriptions.ts),
 * because retrying it inside the hourly shard is how 38k rows would turn into 38k requests inside one day's
 * fires. That was too absolute in the other direction (23 Dec 2026): 124,309 of 777,623 feed-eligible active
 * rows have no usable description, 16.0%, and nothing ever put them in a queue, so the rows that most need a
 * body were the rows no run would ever fetch. The budget is what makes retrying them safe, not the ban: a
 * run now fetches them AFTER every new job it has, so they only cost requests when the board's budget has
 * room left, and the dedicated backfill still owns the rest.
 */
import { DescriptionFetchResult, FetchContext } from './types';

export const DESCRIPTION_STUB_FLOOR = 400;

/** True when the stored text is not a usable description (empty, or a list snippet). */
export function isStubDescription(
  text: string | null | undefined,
  listStub?: string | null,
  floor: number = DESCRIPTION_STUB_FLOOR
): boolean {
  const t = (text || '').trim();
  if (!t) return true;
  if (t.length < floor) return true;
  if (listStub && t === listStub.trim()) return true;
  return false;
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

/**
 * Which class of work a candidate is, in the order a board should spend its detail budget.
 *
 * 0 new: we hold no row for it, so there is nothing to reuse and the body is the only way it lands described.
 * 1 missing body: we hold the row but not a usable description. Reuse cannot help, so it is real work.
 * 2 refresh: we hold a usable body and the reuse window offers it; a refetch here is optional by design.
 */
export type DetailPriority = 0 | 1 | 2;

export function detailPriority(
  stored: { description?: string | null; refresh?: boolean } | null | undefined,
  listStub?: string | null,
  floor?: number
): DetailPriority {
  if (!stored) return 0;
  // A row marked for refresh has a usable stored body by construction, so it lands in class 2 with the other optional
  // work - but it is FETCHED, not reused, which is why the mark and the reuse test are one rule and not two (23 Dec).
  if (stored.refresh) return 2;
  return isStubDescription(stored.description, listStub, floor) ? 1 : 2;
}

/**
 * Whether a stored row's body can be served as it is. The one place that decides it, so a refresh row and a stub row
 * cannot be treated as reusable in one adapter and as work in another: a refresh row is fetched by design, a stub is
 * fetched because it is not a description, and only a stored row with a usable body and no refresh mark is reused.
 */
export function reusableStoredBody(
  stored: { description?: string | null; refresh?: boolean } | null | undefined,
  listStub?: string | null,
  floor?: number
): boolean {
  return !!stored && !stored.refresh && !isStubDescription(stored.description, listStub, floor);
}

/**
 * The candidates in the order the budget should be spent: new first, then rows we hold without a usable body,
 * then the optional refreshes. Stable, so within a class the board's own order is kept and a run's behaviour
 * is reproducible.
 *
 * This exists because the budget is finite and the classes are not equally valuable: a deferred new job is a row
 * the feed has never seen, a deferred missing-body row is a job a reader cannot judge, and a deferred refresh
 * costs nothing at all because the stored body is still there.
 */
export function orderDetailCandidates<T>(
  items: T[],
  priorityOf: (item: T) => DetailPriority,
  opts?: { backlogFirst?: boolean; isBacklog?: (item: T) => boolean }
): T[] {
  // A backlog turn puts the starving class in front of everything, including new rows (28 Dec 2026). Without it a
  // board that adds a few new rows every run never reaches the rows already stored, because class 0 always outranks
  // them: careerplug's undated rows are exactly that, and 28% of them had no date while the board kept producing new
  // ones. The rank is -1 so the whole class moves ahead as one block and keeps the board's own order inside itself.
  const rankOf = (item: T): number =>
    opts?.backlogFirst && opts.isBacklog?.(item) ? -1 : priorityOf(item);
  return items
    .map((item, index) => ({ item, index, priority: rankOf(item) }))
    .sort((a, b) => a.priority - b.priority || a.index - b.index)
    .map((entry) => entry.item);
}

/**
 * How often a board gives its stored backlog the whole detail budget.
 *
 * Three, derived from the fire cadence rather than picked: fires land about 113-114 minutes apart, so a week is
 * roughly 88 runs, and every third one is about 29 backlog runs per board per week. At 12 detail slots a board
 * (`maxDetailFetchesPerBoard`) and a few new rows taking some of them, that is on the order of 200-300 backlog rows
 * cleared per board per week, which drains any per-board backlog this corpus can plausibly hold. The per-board
 * backlog size itself is not measured here; if the SQL lane shows boards above that figure, this constant is the one
 * to raise, not the cap.
 */
export const DETAIL_BACKLOG_EVERY_NTH_RUN = 3;

/** The 2-hour slot a fire started in, so consecutive fires get consecutive slots rather than colliding. */
export function detailBacklogTurn(
  startedAtMs: number,
  everyNth: number = DETAIL_BACKLOG_EVERY_NTH_RUN
): boolean {
  if (!Number.isFinite(startedAtMs) || everyNth < 1) return false;
  const slot = Math.floor(startedAtMs / (2 * 60 * 60 * 1000));
  return slot % everyNth === 0;
}

/** Record how the request for one posting's own page ended. `text` is what the page said, before any length rule. */
export function noteDescriptionResult(ctx: FetchContext | undefined, sourceJobId: string, answer: { text: string | null | undefined } | 'failed'): void {
  if (!ctx) return;
  const result: DescriptionFetchResult = answer === 'failed' ? 'failed' : answer.text?.trim() ? 'ok' : 'empty';
  (ctx.descriptionResults ??= new Map()).set(sourceJobId, result);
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
        // Not "left to the backfill" any more: a stored row with no usable body is work this pass does when the budget
        // allows, and the count says how many the board holds, not how many were handed off.
        `${stats.backlog} stored with no usable body, ${stats.deferred} deferred to the next run.`
    );
  }
}
