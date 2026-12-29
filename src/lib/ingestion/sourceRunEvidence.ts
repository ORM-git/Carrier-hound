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

/**
 * The class of a failed fetch, in the page-status vocabulary that already exists.
 *
 * 28 Dec 2026: a failed source run used to be recorded as one page with `status: 'error'` and nothing else, so a
 * board that timed out every fire for a week left evidence that said an error happened and could not say which kind.
 * The reason is derived from the status by `evaluateBoardCompleteness` (`page_${status}`), so naming the class here is
 * what puts it in the record.
 */
export type FetchErrorClass = "timeout" | "rate_limited" | "error";

export type SourceRunOutcome =
  | { ok: true; fetched: number; mapped: number }
  | { ok: false; errorClass?: FetchErrorClass; httpStatus?: number | null };

/**
 * What went wrong, as far as the error itself can say.
 *
 * Deliberately conservative: an error nobody can place is `error`, never `timeout`, because the class decides whether
 * the source-health gate counts the board as failing and a wrong `timeout` would be a quiet lie about a board.
 */
export function classifyFetchError(err: unknown): { errorClass: FetchErrorClass; httpStatus: number | null } {
  const e = (err ?? {}) as { message?: string; name?: string; httpStatus?: number; cause?: { code?: string } };
  const status = typeof e.httpStatus === "number" && Number.isFinite(e.httpStatus) ? e.httpStatus : null;
  const text = `${e.name ?? ""} ${e.message ?? ""} ${e.cause?.code ?? ""}`;
  if (status === 429 || /rate.?limit|too many requests|HTTP error 429/i.test(text)) {
    return { errorClass: "rate_limited", httpStatus: status ?? 429 };
  }
  if (
    status === 408 ||
    e.name === "TimeoutError" ||
    e.name === "AbortError" ||
    /timeout|timed out|aborted|ETIMEDOUT|UND_ERR_HEADERS_TIMEOUT/i.test(text)
  ) {
    return { errorClass: "timeout", httpStatus: status };
  }
  return { errorClass: "error", httpStatus: status };
}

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
    : [{
        index: 0,
        status: (input.outcome.errorClass ?? "error") as PageAttempt["status"],
        httpStatus: input.outcome.httpStatus ?? null,
        jobsReturned: 0,
        // The class is the cause this path has in hand: a timeout, a 429 and an unexpected body are different facts
        // and the row used to record none of them.
        error: input.outcome.errorClass ?? null,
      }];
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
    // The family decides the whole-board label (29 Dec 2026): a board from a family whose adapter enumerates the
    // whole listing in one request is recorded as `whole_board_no_total` rather than `total_unknown`, which says we
    // cannot tell. The verdict stays incomplete either way - the label is not permission to close rows.
    family: input.source,
    cursorPartial: report?.cursor?.partial ?? false,
  });
}
