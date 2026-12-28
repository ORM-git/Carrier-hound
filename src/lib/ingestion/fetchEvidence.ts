/**
 * Row 78: per-fetch evidence for one board, shared shape for the TS and Python pipelines.
 * Wired: the expiry gate (expiryGate.ts) and the read-acceptance classifier (readAcceptance.ts) both read this
 * vocabulary, so a reason added below reaches them and the sets they own must list it. (This header said "OFFLINE
 * CONTRACT, unwired" until 29 Dec 2026, which was stale.) It decides one question only:
 * was this fetch provably the COMPLETE board? A later row (80 guarded expiry, 81 adaptive cadence)
 * may expire jobs only on complete evidence. Anything unknown is "incomplete"; a zero-job response,
 * a failed page, a cap, a page gap or a total mismatch never counts as proof that jobs are gone.
 */
export const FETCH_EVIDENCE_VERSION = "fetch-evidence-v1";

export type PageStatus = "ok" | "error" | "rate_limited" | "timeout";
export interface PageAttempt { index: number; status: PageStatus; httpStatus: number | null; jobsReturned: number }

export type IncompleteReason =
  | "no_pages" | "page_error" | "page_rate_limited" | "page_timeout" | "page_gap" | "capped"
  | "total_mismatch" | "total_unknown" | "empty_without_reported_total"
  // Row 428 (29 Dec 2026): the board answered, reported no total, and mapping into our schema dropped rows. That is a
  // loss we can name, and naming it is the point - it used to fold into `total_unknown`, which reads as "the source
  // publishes no count" and says nothing about the rows we threw away. Stricter than `total_unknown` everywhere it is
  // read: `total_unknown` has a switch that may let a read close rows, and this reason is not in it.
  | "mapping_loss"
  // A cursor visit (26 Dec 2026) that started or stopped mid-board: a slice of the listing by design, never a whole read.
  | "cursor_partial";
/**
 * Reasons that mean a board's read failed outright, as distinct from finished-but-unproven. The
 * source-health gate counts these as failures and readAcceptance treats them as interrupted reads.
 * One definition, in the module that owns the vocabulary, so the gate and the evaluator cannot drift:
 * when the Python lane began recording a measured 429 as page_rate_limited, a gate that still asked
 * only for page_error would have moved every rate-limited board to its liveness branch and gone quiet.
 */
export const FAILED_READ_REASONS: ReadonlySet<string> = new Set<IncompleteReason>([
  "page_error",
  "page_rate_limited",
  // 28 Dec 2026: the failure path records the class it actually met instead of always saying `page_error`, so a
  // timed-out read is `page_timeout` now. Without this line the source-health gate and the dead-target scan would
  // stop counting a timed-out board as failing and move it onto the liveness branch, where it goes quiet: a
  // diagnostic that hides the failure is worse than the blank evidence it replaces. The set is the contract, and the
  // cell in sourceRunEvidence.test.ts pins that every class the mapper can produce is still counted here.
  "page_timeout",
]);

export type Completeness =
  | { complete: true; reason: "all_pages_ok_total_matches" | "single_response_source" }
  | { complete: false; reason: IncompleteReason };

export interface CompletenessInput {
  pages: readonly PageAttempt[];
  /** Total the source itself reported (count field / last page marker). null when the source gives none. */
  reportedTotal: number | null;
  /** Jobs that survived mapping into our schema. Fewer than returned means mapping dropped some. */
  mappedJobs: number;
  /** A run/page cap stopped the fetch early. */
  capped?: boolean;
  /** The source is declared to return the whole board in one response (no pagination, no total). */
  singleResponseSource?: boolean;
  /**
   * A cursor visit that did not both start at the top of the listing and reach its end (26 Dec 2026). Such a visit is
   * a slice of the board, so the rows it lacks say nothing about whether they are gone: it is never complete, whatever
   * its pages and total say. A failed page still reports as that failure, since it is the stronger fact.
   */
  cursorPartial?: boolean;
}

export function evaluateBoardCompleteness(input: CompletenessInput): Completeness {
  const pages = [...input.pages].sort((a, b) => a.index - b.index);
  if (pages.length === 0) return { complete: false, reason: "no_pages" };
  for (const p of pages) {
    if (p.status !== "ok") return { complete: false, reason: `page_${p.status}` as IncompleteReason };
  }
  if (input.cursorPartial) return { complete: false, reason: "cursor_partial" };
  if (pages.some((p, i) => p.index !== i)) return { complete: false, reason: "page_gap" };
  if (input.capped) return { complete: false, reason: "capped" };
  const returned = pages.reduce((n, p) => n + p.jobsReturned, 0);
  if (input.reportedTotal === null) {
    if (returned === 0) return { complete: false, reason: "empty_without_reported_total" };
    // Row 428: fewer rows mapped than the board returned is a mapping loss, whether or not the source publishes a
    // total. Checked before the single-response exemption, because a source that returns its whole listing in one
    // response and loses rows in mapping is not a whole read either.
    if (input.mappedJobs < returned) return { complete: false, reason: "mapping_loss" };
    if (input.singleResponseSource && pages.length === 1 && input.mappedJobs === returned) return { complete: true, reason: "single_response_source" };
    return { complete: false, reason: "total_unknown" };
  }
  if (returned !== input.reportedTotal || input.mappedJobs !== input.reportedTotal) return { complete: false, reason: "total_mismatch" };
  return { complete: true, reason: "all_pages_ok_total_matches" };
}

export interface FetchEvidenceInput extends CompletenessInput {
  source: string;
  board: string;
  pipeline: "ts" | "python";
  schemaMappingVersion: string;
  startedAt: string;
  finishedAt: string;
}
export interface FetchEvidence {
  version: typeof FETCH_EVIDENCE_VERSION;
  source: string;
  board: string;
  pipeline: "ts" | "python";
  schemaMappingVersion: string;
  startedAt: string;
  finishedAt: string;
  pages: PageAttempt[];
  reportedTotal: number | null;
  mappedJobs: number;
  completeness: Completeness;
}

function iso(label: string, v: string): number {
  const t = Date.parse(v);
  if (!v || Number.isNaN(t)) throw new Error(`${label} must be an ISO timestamp`);
  return t;
}

export function buildFetchEvidence(input: FetchEvidenceInput): FetchEvidence {
  if (!input.schemaMappingVersion.trim()) throw new Error("schemaMappingVersion is required");
  const s = iso("startedAt", input.startedAt);
  const f = iso("finishedAt", input.finishedAt);
  if (f < s) throw new Error("finishedAt is before startedAt");
  return {
    version: FETCH_EVIDENCE_VERSION,
    source: input.source,
    board: input.board,
    pipeline: input.pipeline,
    schemaMappingVersion: input.schemaMappingVersion,
    startedAt: input.startedAt,
    finishedAt: input.finishedAt,
    pages: [...input.pages].sort((a, b) => a.index - b.index),
    reportedTotal: input.reportedTotal,
    mappedJobs: input.mappedJobs,
    completeness: evaluateBoardCompleteness(input),
  };
}
