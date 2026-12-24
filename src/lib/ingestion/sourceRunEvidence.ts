/**
 * Row 78 wiring helper: turn one TS-pipeline source run into a fetch-evidence-v1 object.
 *
 * Honesty limits of this integration point (scripts/ingest.ts processSource): the adapter
 * call is a black box, so a run that recorded no page attempts is modeled as ONE aggregate page
 * attempt with unknown httpStatus, and reportedTotal is null. Completeness therefore comes from
 * one of two places: an adapter that records its own page attempts and a total, or a source
 * declared single-response (scripts/adapters/singleResponseSources.ts) whose one response mapped
 * cleanly. Everything else is "incomplete", which under guarded-expiry-v1 SHIELDS the board's
 * jobs from expiry. Unknown is never reported as complete.
 *
 * The synthetic page is only synthesized for a declared single-response source (23 Dec 2026).
 * For any other source an empty page list means the adapter recorded nothing, and "no_pages" is
 * the honest verdict: before this, the empty list was passed straight through, which turned every
 * uninstrumented adapter into `no_pages` and hid the difference between "we did not look" and "we
 * looked and cannot prove it".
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
  const report = input.outcome.ok ? input.report : undefined;
  // A declared single-response source that recorded no page attempts is modeled as the one page it made. Any other
  // source with no recorded attempts keeps the empty list, so its verdict stays "no_pages" - we did not look, which
  // is not the same claim as "we looked and cannot prove it".
  const declaredSingle = input.singleResponseSource === true;
  const recorded = report?.pages ?? [];
  const pages = recorded.length > 0
    ? recorded
    : !input.outcome.ok
    ? [{ index: 0, status: "error" as const, httpStatus: null, jobsReturned: 0 }]
    : declaredSingle || !report
    ? [{ index: 0, status: "ok" as const, httpStatus: null, jobsReturned: input.outcome.fetched }]
    : [];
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
