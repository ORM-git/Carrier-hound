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
 * rows, and only those (1 Jan 2027). It used to take a row with a category and no `category_source` as well, and
 * re-derive it from the title alone. 118,626 rows are in that state and about 25% of them would change category, so
 * that half was a reclassification running inside a fill. A row that has a category keeps it here, stamped or not.
 *
 * Three rules this file exists to keep:
 *  - one classifier. `detectCategory` is the only function that decides a category here; Python does not compute one.
 *  - nothing is replaced. The read and the write both require `category` to be NULL.
 *  - a bounded run. `limit` caps the rows examined per call, and the count of what was filled is returned.
 */
import { CATEGORY_MODEL_VERSION, detectCategory } from "./sanitizer";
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
 * The frame is one population: rows with no category at all. A category with no `category_source` is not in it (1 Jan
 * 2027): the missing stamp says nobody recorded which rules chose the value, not that the value is missing.
 *
 * Newest first (29 Dec 2026). The order was oldest-first while a legacy backlog existed, so the rows that had been
 * wrong longest healed first. Measured on production on 28 Dec: that backlog is drained, and the queue is now the rows
 * the Python lane inserts, which are the NEWEST rows in the table. Oldest-first then walks the whole filled corpus to
 * reach them - `EXPLAIN ANALYZE` on the ascending read did not finish inside a 60-second statement timeout, planning
 * to walk 95,929 rows for 1,000, while the same statement descending finished in 827 ms with a 20.3% hit rate. So the
 * walk was the failure: "category fill read failed: upstream request timeout" on three of five consecutive ingest runs
 * (#405, #407, #408) while #404 and #406 filled 1,000 rows each.
 *
 * Newest first is still the order, but no longer one unbounded walk (31 Dec 2026): a fire read the newest rows and a
 * rotating share of the rest, each with its own part of the budget, so new arrivals could not starve the rest however
 * many there were. That split was a workaround for a predicate no index answered, and it cost a row up to 64 hours.
 *
 * Now the queue is read as a queue (1 Jan 2027): one keyset walk down `created_at` over the rows that need a category -
 * no head, no slices, no rotation - so a row's wait is the queue divided by the limit.
 *
 * What makes that fast is the SIZE OF THE QUEUE, not an index, and that is a condition rather than a conclusion.
 * Measured 1 Jan 2027 against production data with 518 rows waiting: a 100-row page took 4,157 ms and read 104 index
 * rows, the pages after it took 22.6 ms and 19.2 ms, so the first page's cost is cold heap access rather than the order;
 * a full fill is about 4.5 s against 119 s and 141 s for the slice walk this replaced. At that size the planner refuses
 * both partial indexes on this predicate and falls back to an incremental sort, and the sort costs nothing because there
 * are hundreds of rows to sort. **If the queue ever reaches tens of thousands of rows, that incremental sort becomes the
 * cost and a partial index on this predicate becomes the fix** - so the absence of one is a fact about today's queue
 * size, not a rule to keep when the queue grows. The timing is of the query shape against production data, not of a live
 * run: the ingest run at head 30270d247 on 1 Jan 2027 did not carry this read.
 *
 * The split's constants and helpers below stay exported and tested; they have no production caller, and removing them is
 * a separate change.
 *
 * The write is guarded by `category is null`, the same predicate as the read, so a row that gets a category between the
 * read and the write is never overwritten, whoever wrote it and whether or not they stamped it.
 */
/**
 * Rows one response may carry, whatever the caller asked for (29 Dec 2026).
 *
 * Measured against production: `limit=2000` returns 1000 rows and HTTP 200. The gateway caps the response, so every
 * budget above this was a budget the pass believed it had. It also made `truncated` a lie - it is computed as
 * `rows.length >= limit`, and 1000 >= 2000 is false, so a read that stopped at a third of its budget reported itself
 * complete. Paging at the cap and keeping the budget as a budget is what makes the number honest.
 */
export const CATEGORY_FILL_PAGE = 1000;

/**
 * How much of the table one repair request may read (31 Dec 2026).
 *
 * `limit` bounds the rows a request RETURNS. It never bounded the rows it reads: the predicate was then
 * `category IS NULL OR category_source IS NULL`, which no index answers, so Postgres walked the table and tested
 * every row until 1,000 matched. While the queue was dense that stopped early. Once it thinned out, fewer than 1,000
 * rows match anywhere and the walk only ends at the end of the table: production showed the same statement still
 * reading at 119 s and 141 s, and one that was given up on after about 175 s, having filled nothing.
 *
 * So the repair names a range an existing index can cut, and the predicate filters inside that range:
 *  - the head, every fire: the newest CATEGORY_FILL_HEAD_ROWS rows by `created_at`, which is where new arrivals are;
 *  - the tail, every fire: at least CATEGORY_FILL_SLICES_PER_FIRE of 256 slices of the primary key. Ids are random uuids, so
 *    a slice is about 1/256 of the table whatever its age. The slices rotate with the clock, so the pass needs no stored
 *    cursor. At one fire per two-hour slot these eight alone cover the whole table every 64 hours. While the queue is
 *    short a fire reads further, see CATEGORY_FILL_MAX_SLICES_PER_FIRE.
 *
 * The split above is history: `readRepairQueue` reads neither a head nor a tail since 1 Jan 2027, and no index carries
 * the walk it makes now. The constant is kept for the cells that describe the shape it belonged to; no production path
 * reads it.
 */
export const CATEGORY_FILL_HEAD_ROWS = 5000;
export const CATEGORY_FILL_SLICES = 256;
export const CATEGORY_FILL_SLICES_PER_FIRE = 8;
export const CATEGORY_FILL_SLOT_MS = 2 * 60 * 60 * 1000;

/**
 * The part of a fire's budget the tail always has, however full the head is (1 Jan 2027).
 *
 * The tail used to run only when the head came up short. On a busy table the head always filled, so the tail never ran,
 * and it is the only read that can see a row older than the head's window. Half, because both sides lose the same when
 * both are full: the head's window is re-read on the next fire, and a Python row is normally classified in its own run,
 * while a tail row that is passed over waits a whole rotation. Neither side wastes the other's part: what the head
 * leaves goes to the tail, and what the tail leaves goes back to the head.
 *
 * Since the queue is read in one walk there is no head and no tail to split (1 Jan 2027), so this share and the two slice constants
 * below describe the shape that was replaced. They stay exported and tested; no production path reads them.
 */
export const CATEGORY_FILL_TAIL_SHARE = 0.5;

/**
 * The most slices one fire may read, when the slices it has read leave room in the tail's budget (1 Jan 2027).
 *
 * Eight slices hold 1/32 of the queue. With 756 rows waiting in 745,000 that is about 24 rows a fire, so the yield and
 * not the budget set the pace: 64 hours to clear 756 rows. So a fire goes on to later slices until the tail's budget is
 * full or it has read this many. The budget filling up is the measure of the queue; counting the queue would cost the
 * scan the slices exist to avoid. The two ends follow from the constants, for a budget of 500:
 *  - 500 x 256 / 32 = 4,000 waiting or fewer: all 32 slices, and the queue clears in 8 slots, 16 hours;
 *  - 500 x 256 / 8 = 16,000 waiting or more: the first eight fill the budget and nothing further is read;
 *  - in between, about 500 x 256 / waiting slices.
 *
 * 32 and not more because of what a fire examines: a slice is about 2,910 active rows, and a scan of the active rows
 * measured 29.6 microseconds a row, so 32 slices are about 2.8 s a fire against 0.7 s for eight.
 */
export const CATEGORY_FILL_MAX_SLICES_PER_FIRE = 32;

/** The primary-key slices whose turn it is at `now`, the first ones a fire reads. `to` is exclusive, and null on the last slice. */
export function categoryFillSlices(now: number): Array<{ from: string; to: string | null }> {
  const bound = (n: number) => `${n.toString(16).padStart(2, "0")}000000-0000-0000-0000-000000000000`;
  const groups = CATEGORY_FILL_SLICES / CATEGORY_FILL_SLICES_PER_FIRE;
  const first = (Math.floor(now / CATEGORY_FILL_SLOT_MS) % groups) * CATEGORY_FILL_SLICES_PER_FIRE;
  return Array.from({ length: CATEGORY_FILL_SLICES_PER_FIRE }, (_, i) => ({
    from: bound(first + i),
    to: first + i + 1 < CATEGORY_FILL_SLICES ? bound(first + i + 1) : null,
  }));
}

/**
 * Every slice the fire at `now` may read, in order: its own turn, then turns spread evenly over the rest of the rotation.
 *
 * Spread, because the next fire's own turn is the one right after this one. Reading straight on would read 24 of the 32
 * slices again two hours later. Eight slots apart, eight fires in a row read all 256 slices once each. A fire's own turn
 * never depends on the queue, so a long queue cannot keep any slice waiting longer than the 64 hours it waits today.
 *
 * No production caller since 1 Jan 2027: the repair reads the queue in one walk, so nothing reaches further into the
 * rotation. Kept with its cells, per the same rule as the constants above.
 */
export function categoryFillReach(now: number): Array<{ from: string; to: string | null }> {
  const turns = CATEGORY_FILL_MAX_SLICES_PER_FIRE / CATEGORY_FILL_SLICES_PER_FIRE;
  const slotsApart = CATEGORY_FILL_SLICES / CATEGORY_FILL_MAX_SLICES_PER_FIRE;
  return Array.from({ length: turns }, (_, turn) => categoryFillSlices(now + turn * slotsApart * CATEGORY_FILL_SLOT_MS)).flat();
}

/**
 * The unclassified rows, read by keyset instead of by offset into a sort (29 Dec 2026).
 *
 * The read this replaced was `order by created_at` over the whole queue with a `limit`, which cannot page a backlog:
 * Postgres sorts the matching set and the gateway gives up first. Production shows the cost - `category fill: category
 * fill read failed: upstream request timeout` on 28 Dec at 10:21, 15:05 and 17:08, and a queue that had not moved in
 * five hours. A keyset reads from a position instead: the first page is still a sort-free walk down `created_at`, and
 * every page after it starts where the last one stopped, so the work per page is the page and not the backlog.
 *
 * The order is unchanged (newest first, or oldest first when the caller scopes to a run), and `id` breaks ties so two
 * rows written in the same millisecond cannot make a page repeat or skip.
 */
async function readUnclassified(
  supabase: any,
  opts: { since?: string; limit: number; ascending: boolean }
): Promise<{ rows: CategoryFillRow[]; truncated: boolean }> {
  const rows: CategoryFillRow[] = [];
  let cursor: { created_at: string; id: string } | null = null;
  while (rows.length < opts.limit) {
    const pageSize = Math.min(CATEGORY_FILL_PAGE, opts.limit - rows.length);
    // Filters first, then the order and the page: the builder is thenable at `.limit()`, so anything chained after it
    // is a property of the promise, not of the query.
    let query = supabase
      .from("jobs")
      .select("id, title, created_at")
      .is("category", null)
      .eq("is_active", true)
      .not("title", "is", null);
    // The cursor's own instant is also stated as a plain bound. The `or` below cannot be an index condition, so on its
    // own every page after the first re-reads the walk from the start and throws those rows away.
    const from: string | undefined = opts.ascending && cursor ? cursor.created_at : opts.since;
    if (from) query = query.gte("created_at", from);
    if (cursor && !opts.ascending) query = query.lte("created_at", cursor.created_at);
    if (cursor) {
      // The same shape as keysetAfterFilter in src/lib/pagination/cursor.ts, minus the null arm: jobs.created_at is
      // not null, so there is no null bucket to keep ahead of the cursor.
      const within = opts.ascending
        ? `created_at.gt.${cursor.created_at},and(created_at.eq.${cursor.created_at},id.gt.${cursor.id})`
        : `created_at.lt.${cursor.created_at},and(created_at.eq.${cursor.created_at},id.lt.${cursor.id})`;
      query = query.or(within);
    }
    const { data, error } = await query
      .order("created_at", { ascending: opts.ascending })
      .order("id", { ascending: opts.ascending })
      .limit(pageSize);
    if (error) throw new Error(`category fill read failed: ${error.message}`);
    const page = (data || []) as Array<CategoryFillRow & { created_at: string }>;
    rows.push(...page.map((row) => ({ id: row.id, title: row.title })));
    if (page.length < pageSize) return { rows, truncated: false };
    const last = page[page.length - 1];
    cursor = { created_at: last.created_at, id: last.id };
  }
  return { rows, truncated: true };
}

/**
 * The repair pass's read: the queue itself, newest first (1 Jan 2027).
 *
 * This used to be the newest CATEGORY_FILL_HEAD_ROWS rows and this fire's slices of the rest. Both shapes, the head and
 * the sliced tail, existed because the predicate then answered to no index: an unbounded walk over
 * `category IS NULL OR category_source IS NULL` timed out, so the pass named a range an index could cut and filtered
 * inside it. The queue this walk reads is a different population and a small one - 518 rows on 1 Jan 2027 - so it stops
 * as soon as the limit is full, and its cost is the heap pages of the rows it returns, not a scan of the table. That
 * stops being true as the queue grows: see the module header for the size at which a partial index on this predicate
 * becomes the fix again.
 *
 * A read that fails is still an error: nothing is written when the only read fails, and the caller reports it.
 */
async function readRepairQueue(
  supabase: any,
  opts: { limit: number }
): Promise<{ rows: CategoryFillRow[]; tailError: string | null }> {
  // The queue itself, newest first, once (1 Jan 2027).
  //
  // Before this, a fire read the newest CATEGORY_FILL_HEAD_ROWS rows and then eight of the 256 primary-key slices of
  // everything older, so a row could wait 64 hours for its turn and each slice walked about 2,900 rows to find the
  // three that matched. That shape existed only because the predicate had no index and an unbounded walk timed out.
  // One keyset walk down `created_at` returns the newest `limit` rows that need a category, and nothing needs to be
  // sliced: measured against production data on 1 Jan 2027, the first 100-row page took 4,157 ms and the next two
  // 22.6 ms and 19.2 ms, on a queue of 518 rows.
  const { rows } = await readUnclassified(supabase, { limit: opts.limit, ascending: false });
  return { rows, tailError: null };
}

export async function fillMissingCategories(
  supabase: any,
  opts: { limit?: number; dryRun?: boolean; now?: number } = {}
): Promise<CategoryFillResult> {
  const limit = Math.max(1, Math.min(opts.limit ?? CATEGORY_FILL_DEFAULT_LIMIT, 2000));
  const { rows, tailError } = await readRepairQueue(supabase, { limit });

  const plan = planCategoryFill(rows);
  if (opts.dryRun) {
    if (tailError) throw new Error(tailError);
    return { ...plan, filled: 0, failed: 0, unchanged: 0, byCategory: {} };
  }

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

  const written = await applyCategoryPlan(supabase, idsByCategory);
  if (tailError) throw new Error(`${tailError} (after filling ${written.filled} of ${rows.length} rows read)`);
  return { ...plan, ...written };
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
  // The same keyset read as the repair sweep, oldest first and scoped to the run that inserted the rows (29 Dec 2026).
  // `truncated` now means the budget ran out with the queue still full, which is the only thing it was ever meant to
  // say; before, a 5,000 budget read 1,000 rows and reported itself complete.
  const { rows, truncated } = await readUnclassified(supabase, { since, limit, ascending: true });
  const plan = planCategoryFill(rows);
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
 * a row this writes is a row that had no category, and it comes out with one and with its provenance.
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
            // The version travels with the category (1 Jan 2027). This was the one writer that recorded a category and
            // its source and not the rules version that chose it, so every row it classified - which is every row the
            // Python lane inserts, because that lane classifies through fillCategoriesForRun - landed with a category,
            // `category_source: "rules"`, and a null `category_model_version`. A null there says "unknown provenance",
            // and 53,120 active rows carry it while the rewrite that looks for an OLD version cannot see any of them.
            .update({ category, category_source: "rules", category_model_version: CATEGORY_MODEL_VERSION })
            .in("id", chunk)
            .is("category", null)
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
