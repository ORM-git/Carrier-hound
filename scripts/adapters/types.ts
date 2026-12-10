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
export interface FetchContext {
  report?: AdapterFetchReport;
}

export interface SourceAdapter {
  readonly type: string;
  fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]>;
}
