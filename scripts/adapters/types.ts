import { NormalizedJob, SourceConfig } from '../types';

/**
 * Row 78: what an adapter can honestly say about how complete its last fetch was. An adapter fills
 * this ONLY from evidence the provider itself returned (page results, a reported total). Absent report
 * means "unknown", which the evidence layer treats as incomplete.
 */
export interface AdapterFetchReport {
  pages: { index: number; status: 'ok' | 'error' | 'rate_limited' | 'timeout'; httpStatus: number | null; jobsReturned: number }[];
  /** Total the provider reported for the whole board, or null when it reports none. */
  reportedTotal: number | null;
  /**
   * source_job_ids whose body this fetch obtained with a request of its own (a per-posting detail GET). The pipeline
   * compares this with what it managed to write, so a body that was paid for and then dropped is counted rather than
   * disappearing into "fetched". Adapters whose list response already carries the body do not set it: nothing extra
   * was spent, so nothing can be wasted.
   */
  detailFetchedIds?: string[];
}
/** What we already hold for one posting, so an adapter can reuse a detail instead of refetching it. */
export interface KnownJob {
  description: string | null;
  salary_min: number | null;
  salary_max: number | null;
  currency: string | null;
  salary_period: string | null;
  salary_text: string | null;
}

export interface FetchContext {
  report?: AdapterFetchReport;
  /** The budget the pipeline races this fetch against, so an adapter can pace itself and still return rows. */
  timeoutMs?: number;
  /** Rows already stored for this source, keyed by source_job_id. Filled only for adapters that declare preloadsKnownJobs. */
  knownJobs?: Map<string, KnownJob>;
  /**
   * When set, the only source_job_ids worth a detail request of their own. The description backfill sets it to the
   * stored rows that still have no body: a detail fetched for any other posting is dropped on arrival, and it spends
   * the same per-board budget. Absent (the hourly ingest) means every unseen posting may be fetched, as before.
   */
  detailOnly?: ReadonlySet<string>;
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
}

export interface SourceAdapter {
  readonly type: string;
  /** Set when fetchJobs can reuse a stored detail; the pipeline then preloads knownJobs for this source. */
  readonly preloadsKnownJobs?: boolean;
  fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]>;
}
