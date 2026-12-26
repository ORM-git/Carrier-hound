/**
 * Row 78 wiring helper: turn one TS-pipeline source run into a fetch-evidence-v1 object.
 *
 * Honesty limits of this integration point (scripts/ingest.ts processSource): the adapter
 * call is a black box, so a run whose adapter recorded no page accounting is modeled as ONE
 * aggregate page attempt with unknown httpStatus, and singleResponseSource defaults to false -
 * meaning completeness is "incomplete" (total_unknown) for it, which under guarded-expiry-v1
 * SHIELDS the board's jobs from expiry. Only a source declared single-response (with evidence),
 * or one that reports its pages and a total, can produce a complete verdict from this layer.
 * Unknown is never reported as complete.
 *
 * A report whose `pages` array is empty is not page evidence. `prepareFetchContext` creates the
 * object every adapter writes into, so an adapter that writes nothing leaves it empty - and an
 * empty array would read as `no_pages`, "this fetch produced no pages", which is the opposite of
 * what happened: it fetched and mapped, we simply have no accounting for it. Those runs fall back
 * to the aggregate single page and keep any total the adapter did report. Before this, `no_pages`
 * meant "no accounting" and the reason column conflated the two.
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
  report?: { pages: PageAttempt[]; reportedTotal: number | null; cursor?: { partial: boolean } };
  /** A per-source or per-run cap stopped ingestion early. */
  capped?: boolean;
}

export function buildSourceRunEvidence(input: SourceRunEvidenceInput): FetchEvidence {
  // Adapter evidence only counts for a successful run; a failed run is always one error page.
  const report = input.outcome.ok ? input.report : undefined;
  // A report with no pages is not page evidence (see the header): fall back to the aggregate single page, and keep
  // the total the adapter reported, so a single-request source that reports a total can still earn `complete`.
  const reportedPages = report?.pages ?? [];
  const pages = reportedPages.length > 0
    ? reportedPages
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
    cursorPartial: report?.cursor?.partial ?? false,
  });
}
