/**
 * Owner, 11 Dec: a Pro page silently lost rows to a detail-fetch miss. Hydration re-checks eligibility, so a job that
 * went inactive after it was ranked is correctly left out - but the page then came back short (measured shape: 25
 * ranked rows, 19 cards) while the pool still held hundreds of ranked rows. Free never takes this path, so identical
 * filters produced a shorter page for the paying account.
 *
 * This keeps the eligibility check and refills the page from the remaining ranked rows, in rank order, so the only
 * rows missing from a page are the ones that genuinely went away.
 */

export interface HydratePageArgs<Row> {
  /** The rows this page would show, in rank order. */
  pageRows: Row[];
  /**
   * The rows AFTER this page, in rank order: the only refill source. Never the whole ranked list - on page 2 that
   * would refill with page 1's first row (owner, 11 Dec review).
   */
  refillRows: Row[];
  /** Hydrate the given ids; returns a map id -> hydrated row. */
  hydrate: (ids: string[]) => Promise<Map<string, Row>>;
  idOf: (row: Row) => string;
}

export interface HydratePageResult<Row> {
  rows: Row[];
  /** Rows dropped because hydration did not return them (deleted, or no longer eligible). */
  dropped: number;
  /** Rows added back from the pool to keep the page full. */
  refilled: number;
}

/** How many refill passes a page may take before it stops asking. A pass that cannot fill the page must not loop. */
const MAX_REFILL_PASSES = 3;

export async function hydrateProPage<Row>(args: HydratePageArgs<Row>): Promise<HydratePageResult<Row>> {
  const { pageRows, refillRows, hydrate, idOf } = args;
  // The page's own size is the target: it already accounts for the tail rows the route appends, and a short pool means
  // there is simply nothing to refill with.
  const target = pageRows.length;
  const kept: Row[] = [];
  const seen = new Set<string>();
  // Ids hydration has already been asked about, so a row that missed is counted once, not once per pass.
  const tried = new Set<string>();
  let dropped = 0;

  const take = async (candidates: Row[]) => {
    const ids = candidates.map(idOf).filter((id) => !seen.has(id) && !tried.has(id));
    if (ids.length === 0) return;
    for (const id of ids) tried.add(id);
    const byId = await hydrate(ids);
    for (const row of candidates) {
      if (kept.length >= target) return;
      const id = idOf(row);
      if (seen.has(id) || !tried.has(id)) continue;
      const full = byId.get(id);
      if (!full) {
        // Hydration did not return it: deleted or no longer eligible. Never show it; count it once and move on.
        dropped++;
        seen.add(id);
        continue;
      }
      seen.add(id);
      // The detail row is narrow (apply_url, description, skills, logo): merge it onto the row the page was built
      // from, so the card keeps its title, company, location, salary and posted_at. A tail row's base is its own row
      // on the page, which is why the page is the source and not the ranked pool.
      kept.push({ ...row, ...full, id: idOf(row) } as Row);
    }
  };

  await take(pageRows);
  const before = kept.length;
  // The refill asks for the rows the page is short, in rank order, and no more. It used to be handed every row after
  // the page: replacing one ineligible row meant a second hydration carrying up to the whole remaining pool - 475 ids
  // on a full 500-row pool - to put one card back. The page is filled from the same rows in the same order either way.
  // A pass whose rows turn out to be ineligible too can come up short, so the next pass asks again for what is still
  // missing; the last pass takes whatever is left, which is the old behaviour, so a run of ineligible rows cannot cut
  // a fillable page short. Bounded, because a refill that can never succeed must not keep asking.
  let refillPasses = 0;
  while (kept.length < target) {
    const short = target - kept.length;
    const next = refillRows.filter((row) => !seen.has(idOf(row)) && !tried.has(idOf(row)));
    if (next.length === 0) break;
    const lastPass = ++refillPasses >= MAX_REFILL_PASSES;
    const batch = lastPass ? next : next.slice(0, short);
    const keptBefore = kept.length;
    await take(batch);
    if (kept.length === keptBefore && lastPass) break;
  }
  return { rows: kept, dropped, refilled: kept.length - before };
}
