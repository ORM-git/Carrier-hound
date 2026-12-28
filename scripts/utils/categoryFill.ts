/**
 * Fill `jobs.category` for rows that have none, with the same classifier the TypeScript ingest writes.
 *
 * 26 Dec 2026. `category` had two writers and two classifiers. The TypeScript adapters call `detectCategory` and
 * record `category_source`; the Python scraper called `assign_legacy_category` - an eleven-slug cascade - and recorded
 * nothing. Measured on a 10% sample: 7.5% of active rows carried a category with no provenance, 63% of them
 * "engineering" because that is that cascade's fallthrough, and four categories the TypeScript classifier produces
 * (construction-trades, hospitality, education, program-management) could not appear in its output at all.
 *
 * The Python writer no longer writes the column, so a row it creates arrives with `category` NULL. This fills those
 * rows, and it heals the legacy ones on the way, oldest first, at a bounded rate per ingest run: the alternative was a
 * mass update across 55,000 rows and the seven indexes that carry this column, three of them covering indexes on the
 * feed and match paths.
 *
 * Two rules this file exists to keep:
 *  - one classifier. `detectCategory` is the only function that decides a category here; Python does not compute one.
 *  - a bounded run. `limit` caps the rows examined per call, and the count of what was filled is returned so the
 *    55,000 can be watched falling rather than assumed to be falling.
 */
import { detectCategory } from "./sanitizer";
import { jobsWrite } from "./jobsWriteGate";

/** Rows examined per ingest run. Small on purpose: this is a repair, not a sweep. */
export const CATEGORY_FILL_DEFAULT_LIMIT = 1000;

/**
 * Ids per write statement.
 *
 * A grouped statement carries its ids in the URL (`?id=in.(...)`), so this is a length budget, not a preference: 200
 * uuids is about 7.6 KB of query string, which PostgREST accepts comfortably. 1,000 in one statement would be 38 KB
 * and is the kind of thing that works in a test and fails on the gateway.
 */
export const CATEGORY_FILL_IDS_PER_STATEMENT = 200;

export interface CategoryFillRow {
  id: string;
  title: string | null;
}

export interface CategoryFillPlan {
  /** Rows whose title states a category, with the value to write. */
  writes: Array<{ id: string; category: string }>;
  /** Rows examined. */
  scanned: number;
  /** Rows whose title states nothing usable, so the column stays NULL. */
  leftNull: number;
}

/**
 * The decision half, pure so it can be tested without a database.
 *
 * A row whose title is empty is not classified and not counted as a failure: it has nothing to read, and writing
 * "other" onto it would be an invented value where NULL is the honest one.
 *
 * `tags` is deliberately empty, and this is the cost of the pass rather than a detail. Every adapter calls
 * `detectCategory(title, tags)` with a department or team - lever, paylocity, pinpoint, icims, jazzhr and remoteok all
 * pass one - and `jobs` does not store the tag list, so the pass cannot reproduce that input. Where a department
 * decided the category, this fills the row with the title-only answer, which can differ from what the ingest would
 * have written for the same row. That is accepted because the alternative is worse: leaving the row unclassified
 * keeps Python's answer, and carrying a tag column to reproduce a classifier input would put a second copy of the
 * adapter's payload in the table. A row the ingest later touches is re-derived with its tags at that point.
 */
export function planCategoryFill(rows: CategoryFillRow[]): CategoryFillPlan {
  const writes: Array<{ id: string; category: string }> = [];
  let leftNull = 0;
  for (const row of rows) {
    const title = (row.title || "").trim();
    if (!title) {
      leftNull++;
      continue;
    }
    writes.push({ id: row.id, category: detectCategory(title, []) });
  }
  return { writes, scanned: rows.length, leftNull };
}

export interface CategoryFillResult extends CategoryFillPlan {
  filled: number;
  failed: number;
  /** Rows planned but not written: stamped between the read and the write, or refused by the guard. */
  unchanged: number;
  byCategory: Record<string, number>;
}

/**
 * Read a bounded page of unclassified active rows, classify them, and write.
 *
 * The frame is two populations in one query: rows with no category at all (the Python writer no longer sets one), and
 * rows that carry a value with no `category_source` - the 55,000 the old writer left behind. Measured 26 Dec: zero
 * active rows have a NULL category today, so without the second half of this predicate the legacy rows would never be
 * read and would only stop growing, never heal.
 *
 * Newest first (29 Dec 2026). The order was oldest-first while a legacy backlog existed, so the rows that had been
 * wrong longest healed first. Measured on production on 28 Dec: that backlog is drained, and the queue is now the rows
 * the Python lane inserts, which are the NEWEST rows in the table. Oldest-first then walks the whole filled corpus to
 * reach them - `EXPLAIN ANALYZE` on the ascending read did not finish inside a 60-second statement timeout, planning
 * to walk 95,929 rows for 1,000, while the same statement descending finished in 827 ms with a 20.3% hit rate. So the
 * walk was the failure: "category fill read failed: upstream request timeout" on three of five consecutive ingest runs
 * (#405, #407, #408) while #404 and #406 filled 1,000 rows each.
 *
 * Nothing starves while the page is bigger than the arrivals: a fire adds a few hundred rows to a 1,000-row page, so
 * the descending read returns those and then fills the rest of the page from the legacy tail - roughly 660 of the
 * 119,756 measured on 28 Dec, every fire. The condition that would change that is new arrivals alone exceeding the
 * page, and if that happens the fix is a partial index on the queue predicate (`created_at` WHERE `is_active AND
 * title IS NOT NULL AND (category IS NULL OR category_source IS NULL)`), not a larger timeout and not a bigger page.
 *
 * The write is guarded by `category_source is null`, so a row classified between the read and
 * the write is never overwritten - the guard covers both populations, and it is the provenance, not the value, that
 * says whether this pass owns the row.
 */
export async function fillMissingCategories(
  supabase: any,
  opts: { limit?: number; dryRun?: boolean } = {}
): Promise<CategoryFillResult> {
  const limit = Math.max(1, Math.min(opts.limit ?? CATEGORY_FILL_DEFAULT_LIMIT, 2000));
  const { data, error } = await supabase
    .from("jobs")
    .select("id, title")
    .or("category.is.null,category_source.is.null")
    .eq("is_active", true)
    .not("title", "is", null)
    .order("created_at", { ascending: false })
    .limit(limit);
  if (error) throw new Error(`category fill read failed: ${error.message}`);

  const plan = planCategoryFill((data || []) as CategoryFillRow[]);
  if (opts.dryRun) return { ...plan, filled: 0, failed: 0, unchanged: 0, byCategory: {} };

  // Grouped writes: one statement per (category, chunk of ids), not one per row.
  //
  // Measured 26 Dec 2026, run 51940054330: the per-row loop spent 299 seconds on 1,000 rows, about 0.30 s each, and
  // that is a PostgREST round trip rather than a classifier. The same 1,000 rows are about twenty statements this way.
  // At 0.30 s a row the batch size was never the lever - raising it only bought a longer fire.
  //
  // The guard is unchanged and still the same predicate as the read, so a row this pass planned is a row it may still
  // write. `.select("id")` because PostgREST reports no row count for an update that matches nothing: without it,
  // every non-error reads as a fill. The count is the rows it returned, not the rows it asked for - and a row
  // classified between the read and the write comes back missing, which is what `unchanged` records.
  const idsByCategory = new Map<string, string[]>();
  for (const w of plan.writes) {
    const ids = idsByCategory.get(w.category);
    if (ids) ids.push(w.id);
    else idsByCategory.set(w.category, [w.id]);
  }

  return { ...plan, ...(await applyCategoryPlan(supabase, idsByCategory)) };
}

/**
 * Rows one run may classify. This is "the rows this run inserted", not a repair sweep: a python fire writes a few
 * thousand rows, and the cap is only there so an unreadable `--since` cannot turn into a table walk inside an ingest.
 */
export const CATEGORY_FILL_RUN_LIMIT = 5000;

export interface CategoryRunFillResult extends CategoryFillResult {
  /** The instant the read was scoped to: rows created at or after it. */
  since: string;
  /** True when the read hit the cap, so rows this run inserted were left unclassified and the caller has to say so. */
  truncated: boolean;
}

/**
 * Fill `jobs.category` for the rows THIS RUN inserted, and nothing else.
 *
 * 28 Dec 2026. `384c1e7a4f` took the column away from the Python writer - correctly, it was a second classifier with no
 * provenance - and the Python path never got the TypeScript classifier in its place. Every row the Python fetchers
 * insert lands with `category` null, and the only thing healing it was `fillMissingCategories`, which reads the OLDEST
 * unclassified rows in the table: today's nulls queue behind everything older, so a row written this morning can be
 * served unclassified for as long as the backlog takes.
 *
 * This is the path those rows are meant to take: scoped to the run that inserted them, by `created_at`, so the fill is
 * part of the run rather than a cron that catches up eventually. The repair pass stays as a safety net for rows written
 * before the writer was fixed; it is not the mechanism for new rows.
 *
 * `since` is required and must parse. An unreadable instant is an error rather than a default, because a silent
 * fallback to "everything" is the sweep this exists to replace.
 */
export async function fillCategoriesForRun(
  supabase: any,
  opts: { since: string; limit?: number; dryRun?: boolean }
): Promise<CategoryRunFillResult> {
  const since = String(opts.since || "").trim();
  if (!since || !Number.isFinite(Date.parse(since))) {
    throw new Error(`category run fill needs a readable --since instant, got ${JSON.stringify(opts.since)}`);
  }
  const limit = Math.max(1, Math.min(opts.limit ?? CATEGORY_FILL_RUN_LIMIT, 20000));
  const { data, error } = await supabase
    .from("jobs")
    .select("id, title")
    .or("category.is.null,category_source.is.null")
    .eq("is_active", true)
    .not("title", "is", null)
    .gte("created_at", since)
    .order("created_at", { ascending: true })
    .limit(limit);
  if (error) throw new Error(`category run fill read failed: ${error.message}`);

  const rows = (data || []) as CategoryFillRow[];
  const plan = planCategoryFill(rows);
  const truncated = rows.length >= limit;
  if (opts.dryRun) {
    return { ...plan, filled: 0, failed: 0, unchanged: 0, byCategory: {}, since, truncated };
  }
  const idsByCategory = new Map<string, string[]>();
  for (const w of plan.writes) {
    const ids = idsByCategory.get(w.category);
    if (ids) ids.push(w.id);
    else idsByCategory.set(w.category, [w.id]);
  }
  return { ...plan, ...(await applyCategoryPlan(supabase, idsByCategory)), since, truncated };
}

/**
 * Write a planned batch: one grouped statement per (category, chunk of ids), through the ingest write gate.
 *
 * Shared by the repair pass and the per-run fill so the two cannot drift on the guard, the payload or the provenance:
 * a row this writes is a row that had no category or no provenance, and it comes out with both.
 */
async function applyCategoryPlan(
  supabase: any,
  idsByCategory: Map<string, string[]>
): Promise<{ filled: number; failed: number; unchanged: number; byCategory: Record<string, number> }> {
  let filled = 0;
  let failed = 0;
  let unchanged = 0;
  const byCategory: Record<string, number> = {};
  for (const [category, ids] of idsByCategory) {
    for (let i = 0; i < ids.length; i += CATEGORY_FILL_IDS_PER_STATEMENT) {
      const chunk = ids.slice(i, i + CATEGORY_FILL_IDS_PER_STATEMENT);
      // Through the write gate, like every other jobs write in the ingest, so `maxInFlight` stays honest.
      const written = await jobsWrite(
        () =>
          supabase
            .from("jobs")
            .update({ category, category_source: "rules" })
            .in("id", chunk)
            .or("category.is.null,category_source.is.null")
            .select("id"),
        { rows: chunk.length }
      );
      if (written.status === "deferred") {
        unchanged += chunk.length;
        continue;
      }
      const { data: updated, error: writeError } = written.value;
      if (writeError) {
        failed += chunk.length;
        continue;
      }
      const changed = Array.isArray(updated) ? updated.length : 0;
      filled += changed;
      byCategory[category] = (byCategory[category] || 0) + changed;
      unchanged += chunk.length - changed;
    }
  }
  return { filled, failed, unchanged, byCategory };
}
