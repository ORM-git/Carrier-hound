/**
 * Read acceptance: which source reads are strong enough evidence for a job to expire.
 *
 * The unseen rule in cleanup.ts expires a job when `last_seen_at` falls outside the window. That rule treats
 * absence from a read as proof the board dropped the role, and absence is only proof when the read that missed it
 * was complete. A read that timed out, lost a page, was rate limited, was capped, or never ran at all proves
 * nothing about the board. Counting any of those as a miss deletes live jobs, and the per-source time budget makes
 * those reads routine rather than rare, so the verdict gates the rule instead of annotating it.
 *
 * The verdict is deliberately not a boolean. "interrupted" (the read started and did not finish), "unproven" (it
 * finished, but the source reports no total so exhaustiveness cannot be shown) and "unread" (no read inside the
 * window at all) fail differently, and a cleanup log that cannot tell them apart cannot be acted on.
 *
 * Only "complete" authorizes a destructive decision. Everything else shields the board's rows.
 *
 * 23 Dec 2026: the gate covers three decisions now, not one. The unseen expiry, the `expires_at` expiry and the
 * permanent purge all asked "is this row gone?", and all three answered it from something weaker than a read - an
 * absence, a date computed as last fetch + 7 days, and a date 14 days old. A date is not evidence about a board, and a
 * purge has no undo. The `posted_at` maximum stays ungated on purpose: it is retention policy ("a stale posting goes"),
 * not a claim about what the board lists.
 *
 * 24 Dec 2026: a shield is a shield on ONE rule, not an exemption from the rest. The gate on `expires_at` returned
 * early, so a row past that date on an unreadable board never reached the `posted_at` maximum - the one rule that is
 * retention policy, and the one that exists precisely so an unreadable board still drains. Every shield now falls
 * through to the rules below it.
 */
import type { FetchEvidence, IncompleteReason } from "./fetchEvidence";

export const READ_ACCEPTANCE_VERSION = "read-acceptance-v1";

export type ReadVerdict =
  | "complete"
  | "interrupted"
  | "unproven"
  /** Whole board read, no total published (29 Dec 2026). Not `complete`: it never closes rows. */
  | "whole_board"
  | "unread"
  | "unattributed";

/** Reasons that mean the read did not finish: it errored, lost a page, was throttled, was capped, or never started. */
export const INTERRUPTED_REASONS: ReadonlySet<string> = new Set<IncompleteReason>([
  "no_pages",
  "page_error",
  "page_rate_limited",
  "page_timeout",
  "page_gap",
  "capped",
]);

/**
 * Reasons that mean the read finished and DID see the whole board, on a shape that cannot publish a total.
 *
 * A set of its own, so a cleanup pass can tell "whole, unpriced" from "finished, unproven" - the first is a board we
 * read completely and the second is a board we cannot judge. Neither closes rows: `unseenExpiryAllowed` admits only
 * `complete` and `unattributed`, and that is deliberate (29 Dec 2026). The verdict and the label answer different
 * questions; see `WHOLE_BOARD_FAMILIES` in fetchEvidence.ts for the full argument.
 */
export const WHOLE_BOARD_REASONS: ReadonlySet<string> = new Set<IncompleteReason>(["whole_board_no_total"]);

/** Reasons that mean the read finished but cannot prove the board was seen whole. */
const UNPROVEN_REASONS: ReadonlySet<string> = new Set<IncompleteReason>([
  "total_unknown",
  "total_mismatch",
  "empty_without_reported_total",
  // Row 428 (29 Dec 2026): the read finished and dropped rows in mapping. Unproven, like the other two arithmetic
  // reasons - the board answered, so this is not an interruption, and it is certainly not proof of the whole board.
  "mapping_loss",
  // A cursor visit's slice (26 Dec 2026): finished as planned, not failed, and never proof of the whole board.
  "cursor_partial",
  // 29 Dec 2026: the adapter cannot report a total, so no read of that board can ever be proven whole. Finished, not
  // failed - it belongs here, not in INTERRUPTED_REASONS, and it must never reach unseenExpiryAllowed.
  "total_unassertable",
]);

/** One persisted fetch-evidence row, as cleanup reads it. */
export interface BoardRead {
  source: string;
  board: string;
  complete: boolean;
  completenessReason: string;
  finishedAt: string;
}

/** A board's identity across the two spellings in this corpus: `greenhouse:spacex` and `greenhouse-spacex`. */
export function boardKey(source: string, board: string): string {
  return `${source}:${board}`.toLowerCase();
}

/**
 * The board key for a job's `source_id`.
 *
 * `jobs.source_id` is written as `greenhouse:spacex` by the ingest and as `greenhouse-spacex` by older rows and by
 * the config file, and evidence rows carry the two halves separately. Normalizing here is what lets one evidence
 * row speak about both spellings; a job whose id cannot be split keeps its whole id as the key and simply matches
 * nothing, which reads as "unread" and shields it.
 */
export function sourceIdToBoardKey(sourceId: string | null | undefined): string | null {
  if (!sourceId) return null;
  const id = String(sourceId).trim();
  if (!id) return null;
  const colon = id.indexOf(":");
  if (colon > 0) return id.toLowerCase();
  const dash = id.indexOf("-");
  if (dash > 0) return `${id.slice(0, dash)}:${id.slice(dash + 1)}`.toLowerCase();
  return id.toLowerCase();
}

export function classifyRead(complete: boolean, reason: string): ReadVerdict {
  if (complete) return "complete";
  if (INTERRUPTED_REASONS.has(reason)) return "interrupted";
  if (WHOLE_BOARD_REASONS.has(reason)) return "whole_board";
  if (UNPROVEN_REASONS.has(reason)) return "unproven";
  // An unrecognised incomplete reason is not proof of anything either. Unknown shields.
  return "unproven";
}

/**
 * The most recent read per board.
 *
 * Newest wins on `finishedAt`. A row whose timestamp will not parse still counts as a read: it is evidence that a
 * read happened, and dropping it would turn a malformed timestamp into an expiry.
 */
export function lastReadsByBoard(rows: readonly BoardRead[]): Map<string, BoardRead> {
  const out = new Map<string, BoardRead>();
  for (const row of rows) {
    const key = boardKey(row.source, row.board);
    const held = out.get(key);
    if (!held) {
      out.set(key, row);
      continue;
    }
    const heldAt = Date.parse(held.finishedAt);
    const rowAt = Date.parse(row.finishedAt);
    if (!Number.isFinite(heldAt) || (Number.isFinite(rowAt) && rowAt >= heldAt)) out.set(key, row);
  }
  return out;
}

export function verdictForRead(read: BoardRead | undefined): ReadVerdict {
  if (!read) return "unread";
  return classifyRead(read.complete, read.completenessReason);
}

/**
 * Whether this verdict lets the unseen rule expire a row.
 *
 * Only a complete read authorizes an expiry on the strength of a job being absent from it. "unattributed" is the
 * exception and it is not a read at all: the row carries no board identity, so no read is being treated as
 * authoritative about it and the unseen rule keeps its old reach. There are 402+ active rows like that (legacy
 * rows written before `source_id`), and shielding them would freeze them for no evidence at all.
 */
export function unseenExpiryAllowed(verdict: ReadVerdict): boolean {
  return verdict === "complete" || verdict === "unattributed";
}

/** A read-acceptance lookup for one cleanup pass: source id in, verdict out. */
export type ReadAcceptanceIndex = (job: { source_id?: string | null }) => ReadVerdict;

/**
 * Build the lookup a cleanup pass hands to `decideExpiry`.
 *
 * `rows` is every fetch-evidence row for the boards in this pass, inside the unseen window. Nothing else is
 * consulted: a board with no row inside the window is "unread", which shields it. That is the whole point - the
 * crawl does not visit every board every cycle, and a board it did not visit must not lose its jobs to the rule
 * that reads absence as death.
 */
export function buildReadAcceptance(rows: readonly BoardRead[]): ReadAcceptanceIndex {
  const byBoard = lastReadsByBoard(rows);
  return (job) => {
    const key = sourceIdToBoardKey(job.source_id);
    if (!key) return "unattributed";
    return verdictForRead(byBoard.get(key));
  };
}

/** Narrow a raw evidence row into a BoardRead, so a caller does not have to trust the shape it selected. */
export function toBoardRead(row: Record<string, unknown>): BoardRead | null {
  const source = typeof row.source === "string" ? row.source : "";
  const board = typeof row.board === "string" ? row.board : "";
  if (!source || !board) return null;
  return {
    source,
    board,
    complete: row.complete === true,
    completenessReason: typeof row.completeness_reason === "string" ? row.completeness_reason : "unknown",
    finishedAt: typeof row.finished_at === "string" ? row.finished_at : "",
  };
}

/** The completeness verdict a freshly built FetchEvidence carries, for callers that hold one instead of a row. */
export function verdictForEvidence(evidence: FetchEvidence): ReadVerdict {
  return classifyRead(evidence.completeness.complete, evidence.completeness.reason);
}
