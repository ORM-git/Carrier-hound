import { NormalizedJob, SourceConfig } from '../types';

/**
 * Row 78: what an adapter can honestly say about how complete its last fetch was. An adapter fills
 * this ONLY from evidence the provider itself returned (page results, a reported total). Absent report
 * means "unknown", which the evidence layer treats as incomplete.
 */
export interface AdapterFetchReport {
  // Same contract as PageAttempt in src/lib/ingestion/fetchEvidence.ts, field for field: a field added to one and
  // not the other is how a cause gets dropped between the adapter and the row.
  pages: { index: number; status: 'ok' | 'error' | 'rate_limited' | 'timeout'; httpStatus: number | null; jobsReturned: number; error?: string | null }[];
  /** Total the provider reported for the whole board, or null when it reports none. */
  reportedTotal: number | null;
  /** Where a cursor visit started and stopped (26 Dec 2026). Absent for every visit that ran without a cursor. */
  cursor?: CursorVisitReport;
  /**
   * Rows the response carried but the board does not list (`isListed: false`), so their absence is not a fetch gap.
   * Counted separately from what the adapter dropped on purpose for a bad row, which IS a gap (23 Dec).
   */
  unlistedRows?: number;
  /**
   * source_job_ids whose body this fetch obtained with a request of its own (a per-posting detail GET). The pipeline
   * compares this with what it managed to write, so a body that was paid for and then dropped is counted rather than
   * disappearing into "fetched". Adapters whose list response already carries the body do not set it: nothing extra
   * was spent, so nothing can be wasted.
   */
  detailFetchedIds?: string[];
  /**
   * Listing rows this fetch saw and did not consult for a body, with the reason it stopped. Reported so the drain can
   * print "not fetched" separately from "empty at the source": one means we stopped, the other means there was nothing.
   */
  unfetched?: { count: number; reason: 'cap' | 'ceiling' | 'budget' | 'blocked' | 'parse_error' };
  /**
   * Postings whose body this fetch obtained and rejected for being under DESCRIPTION_STUB_FLOOR (400 characters). They
   * are not returned, so they never reach the drain's empty count - the floor made that call, the source did not stay
   * silent, and the two must not print as the same number.
   */
  belowFloor?: number;
}
/** What we already hold for one posting, so an adapter can reuse a detail instead of refetching it. */
export interface KnownJob {
  description: string | null;
  /**
   * This row's stored body is being re-read on purpose on this visit (the freshness refresh), so it must be fetched
   * and must not be reused - and it goes LAST, behind every new row and every stored row with no usable body (23 Dec).
   * The mark is in memory only: it is set by the preload and never written to a table, so nothing about the schema
   * changes. Before it existed the preload dropped these rows from the map, which made a refresh indistinguishable
   * from a posting the feed had never seen and let it jump the queue ahead of a row with no body at all.
   */
  refresh?: boolean;
  /**
   * The posting date the pipeline already holds, so an adapter can tell a row that needs one from a row that has one.
   * CareerPlug (23 Dec 2026) is the reason: its list carries no date, the posting page's JSON-LD does, and fetching
   * that page for 19,836 rows that already carry a date would cost more than the whole source is worth per run.
   */
  posted_at?: string | null;
  salary_min: number | null;
  salary_max: number | null;
  currency: string | null;
  salary_period: string | null;
  salary_text: string | null;
}

/**
 * How the last request for one posting's own page ended (row 335, `jobs.description_fetch_result`).
 *
 *   ok     - it answered and carried text
 *   empty  - it answered and carried none
 *   failed - no usable answer: an error, a refusal or a timeout
 *
 * A posting nobody asked for this run has no result, and that is not a fourth value: nothing is written for it.
 */
export type DescriptionFetchResult = 'ok' | 'empty' | 'failed';

export interface FetchContext {
  report?: AdapterFetchReport;
  /** Set by adapters that ask for postings one at a time, keyed by the source_job_id the row is written under. */
  descriptionResults?: Map<string, DescriptionFetchResult>;
  /** The budget the pipeline races this fetch against, so an adapter can pace itself and still return rows. */
  timeoutMs?: number;
  /** Rows already stored for this source, keyed by source_job_id. Filled only for adapters that declare preloadsKnownJobs. */
  knownJobs?: Map<string, KnownJob>;
  /** Injectable clock, so a deadline can be tested without waiting for it. */
  now?: () => number;
  /**
   * Set by an adapter that knows the rows it returns are only part of this board's listing (22 Dec 2026).
   *
   * Disappearance detection expires a stored row when the board did not return it, so a subset returned as if it were
   * the whole listing is a licence to expire live jobs - which is how a Rippling re-read expired 124 rows that were
   * still on their boards. An adapter that cannot read the whole listing this run says so here, and the pipeline
   * skips expiry for that board instead of reading the subset as an absence.
   */
  partialListing?: boolean;
  /**
   * Set by an adapter that read the whole listing but only part of the bodies (29 Dec 2026).
   *
   * The two are different questions and one flag answered both. Rippling's v1 fallback returns every posting on the
   * board and fills a body for a subset of them (the 24h reuse window, the cap, the deadline). Declaring that a
   * partial *listing* blocked expiry - correctly - but it also blocked the board's `job_board_seen` row, which is a
   * liveness stamp and not a removal decision. 495 rippling boards were read in seven days and not one was stamped,
   * so their jobs expired on their dates after a clean read. This flag carries the body subset; `partialListing`
   * keeps its meaning and still blocks expiry.
   */
  partialBodies?: boolean;
  /**
   * What this adapter had to do instead of reading the board the normal way (29 Dec 2026).
   *
   * Rippling is the case that forced it: ats.rippling.com answers a host-wide Cloudflare challenge (403,
   * `cf-mitigated: challenge`) to the human pages and to the v2 board API alike, so every board is read from
   * api.rippling.com's v1 list instead. That works, and until now the only trace was a warning line in the middle of
   * the run log, so nothing that reads the run's record could tell a board read through a fallback from one read the
   * normal way. The string is the reason, and the ingest counts it per source type.
   */
  degradedRead?: string;
  /**
   * Read this board from a saved position, at most `pageBudget` listing pages this visit (26 Dec 2026). Absent: the
   * adapter reads the whole listing as it always has. Only adapters that declare supportsCursor read it.
   */
  cursor?: CursorVisitPlan;
}

/** Where one visit of a cursor board starts. src/lib/ingestion/boardCursor.ts plans it from the saved row. */
export interface CursorVisitPlan {
  /** First listing offset this visit owns: 0 at the top, else where the last visit stopped. */
  startrow: number;
  /** Listing pages this visit may request, the boundary re-read included. */
  pageBudget: number;
  /**
   * The last page the previous visit read, re-read first so the stitch can be checked: its offset and the job ids it
   * held in order. null on the first visit of a pass.
   */
  boundary: { startrow: number; ids: string[] } | null;
}

/** What one cursor visit read. */
export interface CursorVisitReport {
  /** Offset of the first page this visit owns (the boundary re-read excluded). */
  startrow: number;
  /** Offset the next visit starts at, or null when this visit reached the end of the listing. */
  nextStartrow: number | null;
  /** The last page this visit read: the next visit re-reads it to check the stitch. */
  lastPage: { startrow: number; ids: string[] } | null;
  /** The boundary re-read showed the same ids in the same order (true), something else (false), or there was none (null). */
  boundaryMatched: boolean | null;
  /** Not one whole read: the visit did not start at offset 0, or did not reach the end. */
  partial: boolean;
}

/**
 * What an adapter's return value must mean to the description drain.
 *
 * The drain prints one line per source and computes it from what fetchJobs returns
 * (`scripts/backfill-source-descriptions.ts`) plus the counters the adapter reports: `fetched` is the length of the
 * returned array, and "came back with no body at the source" starts as the returned postings whose description is
 * empty. Neither a complete return nor a filtered one makes those numbers honest on its own - what does is the return
 * staying complete (rule 1) and the counters saying what was and was not fetched (rules 2 and 3). 22 Dec 2026:
 * softgarden returned every listing row with `description: ''`, 1,446 of them had never been fetched past a
 * 12-per-board cap, and the drain read a cap as a property of the source.
 *
 * 1. Return every posting the listing carried, with a **null** body where this run fetched none - never an empty
 *    string - and declare the board a partial listing (`ctx.partialListing = true`) when the fetch was a subset of it.
 *    The return stays complete on purpose, and both halves of that have cost us already. A posting dropped from the
 *    return is a posting the pipeline stops heartbeating, so the 7-day cleanup expires a row we still hold; and a
 *    subset returned as if it were the whole listing is how disappearance detection expired 124 live Rippling rows on
 *    22 Dec as "verified removed from the source" while they were still on their boards. A null body says "not
 *    consulted this run". It does not say the source has nothing.
 * 2. Report what you did not fetch as not fetched: `ctx.report.unfetched = { count, reason }`, with reason one of
 *    'cap', 'ceiling', 'budget', 'blocked', 'parse_error'. The drain prints it as its own number and subtracts it from
 *    the no-body count, so a reader can tell "we stopped" from "there was nothing" without opening a page.
 * 3. A body you fetched and rejected is not an empty body. A body under DESCRIPTION_STUB_FLOOR is not returned - the
 *    drain would write it - and it is not counted as empty at the source either: it goes in `ctx.report.belowFloor`,
 *    which the drain prints as its own number and subtracts from the no-body count. That was the floor's decision, not
 *    the source's silence. (Rippling expo: 8 of 16 postings carry a 177-185 character styled placeholder with no text.)
 * 4. A board you cannot read is not a board with nothing on it, and the refusal is the one exception to rule 1 - but
 *    it is only available to an adapter that looked at the whole board. Refuse (`throw` with `noBodyAtSource = true`
 *    and return no rows) only when there was no body for any posting you requested AND you requested the whole board.
 *    A board sampled under a cap cannot be refused, whatever it returned. The drain subtracts that board's entire
 *    `missing` from its candidate count when a refusal lands, so a refusal drawn from a sample would report the board's
 *    whole backlog as nothing-at-source - a fact about our cap written as a fact about the source, and real backlog
 *    removed from the count. `noBodyAtSource` is a statement about the requests this run made, never a conclusion
 *    drawn from the return value.
 * 5. A block is a block. A 403, 429 or challenge on the body endpoint is never an empty description.
 * 6. A parse failure is a parse failure. A page that came back but yielded nothing where the same template yields
 *    text elsewhere is a bug to surface, not an empty posting.
 * 7. List mode is a fetch. When the list payload carries the body, the list read is the fetch, and rules 1-6 apply
 *    unchanged - including rule 1's null: a list that carries no body for a posting returns null, not ''.
 */
export interface SourceAdapter {
  readonly type: string;
  /** Set when fetchJobs can reuse a stored detail; the pipeline then preloads knownJobs for this source. */
  readonly preloadsKnownJobs?: boolean;
  /** Reads FetchContext.cursor: can start mid-listing and stop at a page budget (26 Dec 2026). */
  readonly supportsCursor?: boolean;
  fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]>;
}
