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
export interface PageAttempt {
  index: number;
  status: PageStatus;
  httpStatus: number | null;
  jobsReturned: number;
  /**
   * Why this page is not ok (29 Dec 2026). Optional, because a row written before this field existed is still a
   * valid row: `pages` is jsonb and nothing requires the key.
   *
   * Measured 29 Dec: 89 of 7,955 evidence rows carried an httpStatus and none carried a message, so 336 boards with
   * `page_error` were diagnosable only as "a page failed". The cause was in the adapter's hand and dropped on the
   * floor. It is also what tells a page-cap truncation from a refusal: four adapters record a cap as
   * `status: 'error'` with no status and no message, so both looked identical in the record.
   */
  error?: string | null;
}

export type IncompleteReason =
  | "no_pages" | "page_error" | "page_rate_limited" | "page_timeout" | "page_gap" | "capped"
  | "total_mismatch" | "total_unknown" | "empty_without_reported_total"
  // Row 428 (29 Dec 2026): the board answered, reported no total, and mapping into our schema dropped rows. That is a
  // loss we can name, and naming it is the point - it used to fold into `total_unknown`, which reads as "the source
  // publishes no count" and says nothing about the rows we threw away. Stricter than `total_unknown` everywhere it is
  // read: `total_unknown` has a switch that may let a read close rows, and this reason is not in it.
  | "mapping_loss"
  // A cursor visit (26 Dec 2026) that started or stopped mid-board: a slice of the listing by design, never a whole read.
  | "cursor_partial"
  // 29 Dec 2026: the board answered whole and publishes no total, because its adapter enumerates the entire listing in
  // one request. It is still NOT complete - see WHOLE_BOARD_FAMILIES - but it is not `total_unknown` either: that
  // reason means "we cannot tell", and for these families we can. Naming it is what lets the read be counted as a
  // whole board without letting it close rows.
  | "whole_board_no_total"
  // 29 Dec 2026: the adapter cannot report a total at all - its listing carries no count, by design, and no read of
  // it can ever assert one. That is a different fact from `total_unknown` ("we could not tell") and from
  // `whole_board_no_total` ("the board answered whole and publishes no total"). It is still not complete: a read
  // nobody can bound is not proof of a whole board, so it never closes a row. What it buys is that the reason says
  // WHICH of the three is true, so the 8,889 `total_unknown` boards stop being one undifferentiated number and the
  // adapters that can never pass are visible as a contract gap rather than as a crawl that keeps failing.
  | "total_unassertable";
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

/**
 * Families whose adapter enumerates the whole board in one request, and the sentence that says why.
 *
 * A board in one of these families that returns every page successfully, with no gap, no cap, no mapping loss and no
 * reported total, is a whole-board read whose total is merely unpublished. It is recorded as `whole_board_no_total`.
 *
 * **`complete` stays false.** This is a LABEL, not a verdict, and the two answer different questions:
 *
 *   - the label answers "was the board read whole?" - yes, for these families;
 *   - the verdict answers "may this read close rows?" - and for a read with no provider-proven total the answer stays
 *     no. The Python lane's row-80 gate already rules this way in code
 *     (`scripts/scraper/fetch_stats_aggregator.py:125`: "only a provider-proven total is complete,
 *     single_response_source never qualifies"), and this module agrees with it deliberately. Do not "fix" the
 *     inconsistency by making these complete: that would let the expiry gate close rows on evidence the other lane
 *     refuses to act on, and it would show up as a mystery expiry weeks later.
 *
 *   - `total_unknown` still closes rows when `TOTAL_UNKNOWN_CLOSES` is true (`expiryGate.ts`). That constant ships
 *     false and is pinned by a cell; it is the owner's switch and it waits for his browser sample. Nothing here
 *     touches it, and a board labelled `whole_board_no_total` is not affected by it either way.
 *
 * Adding a family means writing its proof. The cell in `__tests__/fetchEvidence.test.ts` fails on an entry with no
 * sentence, so a family cannot arrive as a bare boolean.
 */
export const WHOLE_BOARD_FAMILIES: ReadonlyMap<string, string> = new Map([
  [
    "workable",
    "One request to apply.workable.com/api/v1/widget/accounts/{slug}?details=true returns the account's whole job " +
      "list: the adapter takes no ctx, has no page parameter and no loop, so one response is the board. Measured: a " +
      "verified sample returned 80 jobs in one response (1global, 13 Dec 2026) and the corpus averages 211 jobs per " +
      "board across 367 boards, so boards far past a 100-item cap come back whole. The residual risk is a widget cap " +
      "above every board we hold; that is not ruled out, it is judged unlikely by those two numbers.",
  ],
  [
    "paylocity",
    "The board is one server-rendered HTML page and its rows are the window.pageData block inside it. The page does " +
      "not paginate and the adapter reads that block once.",
  ],
  [
    "breezy",
    "One request to {slug}.breezy.hr/json?verbose=true returns the whole board, body included: no page parameter, no " +
      "cursor, no loop.",
  ],
  [
    "lever",
    "Paginated, and the end of the listing is provable: it walks limit/skip until a page comes back short or empty, " +
      "and reaching the page ceiling is recorded as an ERROR page rather than a whole one, so a truncated read cannot " +
      "present as complete. The endpoint publishes no total, which is why this family lands here rather than in " +
      "all_pages_ok_total_matches.",
  ],
  ["jazzhr", "One request returns the board's whole listing; the adapter has no pagination and no cursor."],
  ["keka", "One request returns the board's whole listing; the adapter has no pagination and no cursor."],
  [
    "softgarden",
    "One request returns the board's whole listing, and the adapter already writes reportedTotal: null explicitly; " +
      "there is no pagination and no cursor.",
  ],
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
  /**
   * The source is declared to return the whole board in one response (no pagination, no total).
   *
   * Never set in production: no adapter sets it, so it has only ever been exercised by tests. `WHOLE_BOARD_FAMILIES`
   * is the declaration that is actually used, and it deliberately returns an INCOMPLETE verdict - see the comment
   * there for why this flag and the gate answer different questions.
   */
  singleResponseSource?: boolean;
  /** The source family (the config `type`), for the per-family whole-board declaration. */
  family?: string;
  /**
   * This adapter cannot report a total: its listing carries no count and no read of it can assert one (29 Dec 2026).
   * Set by the adapter that knows this about its own endpoint, never inferred from a missing total - a total missing
   * because a page came back short is `total_unknown`, and guessing the difference is what this field exists to
   * stop. Recorded as `total_unassertable`; still not complete, so it never closes a row.
   */
  cannotReportTotal?: boolean;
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
    // 29 Dec 2026: a family whose adapter enumerates the whole board in one request has answered whole; it simply
    // publishes no total. Checked before the single-response exemption because this verdict is the stricter of the
    // two - it stays incomplete - and the stricter one must win when both could apply.
    if (input.family && WHOLE_BOARD_FAMILIES.has(input.family)) {
      return { complete: false, reason: "whole_board_no_total" };
    }
    if (input.singleResponseSource && pages.length === 1 && input.mappedJobs === returned) return { complete: true, reason: "single_response_source" };
    // After the whole-board declaration, because a family that provably answers whole has the stronger fact about
    // it. Before `total_unknown`, because an adapter that cannot report a total has told us which of the two it is.
    if (input.cannotReportTotal) return { complete: false, reason: "total_unassertable" };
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
