/**
 * Row 78 wiring helper: turn one TS-pipeline source run into a fetch-evidence-v1 object.
 *
 * Honesty limits of this integration point (scripts/ingest.ts processSource): the adapter
 * call is a black box, so the run is modeled as ONE aggregate page attempt with unknown
 * httpStatus, reportedTotal is always null, and singleResponseSource defaults to false -
 * meaning completeness is almost always "incomplete" here, which under guarded-expiry-v1
 * SHIELDS the board's jobs from expiry. Only a source later declared single-response (with
 * evidence) can produce a complete verdict from this layer; real page attempts need the
 * adapter interface follow-up. Unknown is never reported as complete.
 */
import { buildFetchEvidence, type FetchEvidence, type PageAttempt } from "./fetchEvidence";

/** Mapping version for the TS ingestion pipeline. Bump when the job mapping changes. */
export const TS_INGEST_MAPPING_VERSION = "ts-ingest-map-v1";

export type SourceRunOutcome =
  | { ok: true; fetched: number; mapped: number }
  | { ok: false };

export interface SourceRunEvidenceInput {
  source: string;
  board: string;
  startedAt: string; // ISO
  finishedAt: string; // ISO
  outcome: SourceRunOutcome;
  /** Declare only with proof the source returns the whole board in one response. Default false. */
  singleResponseSource?: boolean;
  /** Adapter-reported page evidence (row 78). When present it replaces the aggregate single-page model. */
  report?: { pages: PageAttempt[]; reportedTotal: number | null };
  /** A per-source or per-run cap stopped ingestion early. */
  capped?: boolean;
}

export function buildSourceRunEvidence(input: SourceRunEvidenceInput): FetchEvidence {
  // Adapter evidence only counts for a successful run; a failed run is always one error page.
  // A report nobody wrote into (no page, no total) says nothing, so it is the same as no report: adapters that do not
  // account for pages must stay "total_unknown" rather than read as "no_pages", a fetch that never happened.
  const written = input.report && (input.report.pages.length > 0 || input.report.reportedTotal !== null);
  const report = input.outcome.ok && written ? input.report : undefined;
  const pages = report
    ? report.pages
    : input.outcome.ok
    ? [{ index: 0, status: "ok" as const, httpStatus: null, jobsReturned: input.outcome.fetched }]
    : [{ index: 0, status: "error" as const, httpStatus: null, jobsReturned: 0 }];
  return buildFetchEvidence({
    source: input.source,
    board: input.board,
    pipeline: "ts",
    schemaMappingVersion: TS_INGEST_MAPPING_VERSION,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    pages,
    reportedTotal: report ? report.reportedTotal : null,
    capped: input.capped ?? false,
    mappedJobs: input.outcome.ok ? input.outcome.mapped : 0,
    singleResponseSource: input.singleResponseSource ?? false,
  });
}
