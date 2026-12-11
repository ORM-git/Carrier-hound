/**
 * src/lib/jobs/wideningLadder.ts
 *
 * Composition for the feed's widening ladder: what /api/jobs/recommended appends once the strict pool runs out.
 *
 * Rungs run in WIDENING_RUNG_ORDER, one at a time, and the ladder stops as soon as the page fills. Only rungs whose
 * filter is actually set on this request take part.
 *
 * Never relaxed by any rung: the source filter, an explicit datePosted window, saved exclusions, the paid-only
 * company filter, and the free-text search term. Each rung is its own LIMIT-ed query sized to what this page still
 * needs; nothing here reads a thousand rows per rung and nothing is UNION-ed over the corpus.
 *
 * Pure on purpose: the route fetches, this composes. Append only - a widened row never sits above a strict match and
 * never replaces one - and every widened row carries the rung that produced it, as a name, not a boolean.
 */

/**
 * The owner's approved ladder (9 Dec, reading B): role, salary, seniority, place, work model, date, job type, then
 * other countries last. Each rung relaxes only its own filter; every other filter stays strict.
 *
 * The date rung never runs. An explicit datePosted window is never widened by any rung, and it is the only date
 * filter the pool query applies (saved title/company exclusions are not a window), so there is nothing for a date
 * rung to relax. It stays in the declared order so the ladder matches the approved policy and a future saved
 * freshness window has an obvious home.
 */
export const WIDENING_RUNG_ORDER = [
  "role",
  "salary",
  "seniority",
  "place",
  "work_model",
  "date",
  "job_type",
  "other_countries",
] as const;
export type WideningRung = (typeof WIDENING_RUNG_ORDER)[number];

/** One rung's query result, in the order the rung ranked it. `asked` is the LIMIT the query ran with. */
export interface RungFetch {
  rung: WideningRung;
  ids: string[];
  asked: number;
}

export interface LadderPageRow {
  id: string;
  /** null on a strict match; the rung name on a widened row. */
  widenedBy: WideningRung | null;
}

export interface LadderPage {
  rows: LadderPageRow[];
  /** The page reached `need` rows (from the strict pool alone or with widened rows). */
  filled: boolean;
  /**
   * Nothing is left below this page: every rung was consulted and each returned fewer rows than its LIMIT asked
   * for. A rung that failed, or one that was cut off at its LIMIT, is not exhaustion - it is a rung that still has
   * something to give - so this is false whenever the ladder could not finish its walk.
   */
  exhausted: boolean;
  /**
   * There may be rows below this page, so the feed must not report itself as ended. True when the page filled (the
   * composition reached the probe row, so at least one row exists past the page) or when the ladder did not exhaust
   * its sources. This is what paging reads; the feed renders no end-of-list copy at all.
   */
  hasMore: boolean;
}

/**
 * Compose this page's rows: strict rows first, then each rung's rows in rung order, deduplicated, cut at `need`.
 * A row already composed at a stricter step keeps that provenance.
 */
export function composeLadderPage(input: {
  strictIds: string[];
  rungFetches: RungFetch[];
  need: number;
  allRungsConsulted: boolean;
}): LadderPage {
  const need = Math.max(0, Math.floor(input.need));
  const seen = new Set<string>();
  const rows: LadderPageRow[] = [];
  const push = (id: string, widenedBy: WideningRung | null) => {
    if (!id || rows.length >= need || seen.has(id)) return;
    seen.add(id);
    rows.push({ id, widenedBy });
  };
  for (const id of input.strictIds) push(id, null);
  for (const fetch of input.rungFetches) for (const id of fetch.ids) push(id, fetch.rung);
  const filled = need > 0 && rows.length >= need;
  // A rung that returned fewer rows than it asked for had nothing more to give.
  const everyRungComplete = input.rungFetches.every((f) => f.ids.length < f.asked);
  const exhausted = input.allRungsConsulted && everyRungComplete;
  return { rows, filled, exhausted, hasMore: filled || !exhausted };
}
