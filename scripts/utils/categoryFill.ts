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

/** Rows examined per ingest run. Small on purpose: this is a repair, not a sweep. */
export const CATEGORY_FILL_DEFAULT_LIMIT = 200;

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
  byCategory: Record<string, number>;
}

/**
 * Read a bounded page of unclassified active rows, classify them, and write.
 *
 * Oldest first: the rows the Python writer left behind are the ones that have been wrong longest, and a newest-first
 * order would starve them behind the steady trickle of new NULLs. The write is guarded by `category is null` so a row
 * that the ingest classified between the read and the write is never overwritten.
 */
export async function fillMissingCategories(
  supabase: any,
  opts: { limit?: number; dryRun?: boolean } = {}
): Promise<CategoryFillResult> {
  const limit = Math.max(1, Math.min(opts.limit ?? CATEGORY_FILL_DEFAULT_LIMIT, 2000));
  const { data, error } = await supabase
    .from("jobs")
    .select("id, title")
    .is("category", null)
    .eq("is_active", true)
    .not("title", "is", null)
    .order("created_at", { ascending: true })
    .limit(limit);
  if (error) throw new Error(`category fill read failed: ${error.message}`);

  const plan = planCategoryFill((data || []) as CategoryFillRow[]);
  const byCategory: Record<string, number> = {};
  let filled = 0;
  let failed = 0;
  if (opts.dryRun) return { ...plan, filled: 0, failed: 0, byCategory };

  for (const w of plan.writes) {
    const { error: writeError } = await supabase
      .from("jobs")
      .update({ category: w.category, category_source: "rules" })
      .eq("id", w.id)
      .is("category", null);
    if (writeError) {
      failed++;
      continue;
    }
    filled++;
    byCategory[w.category] = (byCategory[w.category] || 0) + 1;
  }
  return { ...plan, filled, failed, byCategory };
}
