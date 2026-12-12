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
   * Set when the adapter stopped before the end of the board (page cap, size cap). Absent = not truncated.
   * `reportedTotal` is null when the provider reported no usable total: a board that fills every page without
   * saying how many jobs it has is treated as incomplete rather than complete.
   */
  truncated?: { fetched: number; reportedTotal: number | null } | null;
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
  /** Injectable clock, so a deadline can be tested without waiting for it. */
  now?: () => number;
}

export interface SourceAdapter {
  readonly type: string;
  /** Set when fetchJobs can reuse a stored detail; the pipeline then preloads knownJobs for this source. */
  readonly preloadsKnownJobs?: boolean;
  fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]>;
}
