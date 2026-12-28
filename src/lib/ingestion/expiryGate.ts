/**
 * Which board reads may close a stored job (26 Dec 2026).
 *
 * The disappearance path closed every stored row a board read did not list, guarded only by the adapter's own claims
 * (job count, partial flag, failed pages). It never read the completeness verdict the same run computes and stores in
 * job_fetch_evidence. Measured over the 24 hours to 26 Dec (43,007 closures, joined case-insensitively on the board id):
 * 23,846 were on boards whose latest read was all_pages_ok_total_matches, 12,332 on total_unknown, 6,734 on
 * total_mismatch, and 95 on boards with no evidence row at all. So 44.6% of closures came from reads nobody could
 * show were whole, and 6,734 of those are reads whose own arithmetic did not add up.
 *
 * The rule: a read closes rows only when its verdict is complete. Every incomplete reason shields - total_mismatch,
 * page_error, page_rate_limited, page_timeout, page_gap, capped, no_pages, empty_without_reported_total, mapping_loss
 * (29 Dec 2026, and deliberately not in the switch below) - and so does a
 * missing verdict. total_unknown is the one reason that is unprovable rather than broken (the board answered, it just
 * publishes no total), so it has its own switch, TOTAL_UNKNOWN_CLOSES, shielding until the owner's browser sample of
 * closures says otherwise.
 */
import type { Completeness } from "./fetchEvidence";

/** One switch. false = a total_unknown read never closes a row. Flip only on the sample's evidence. */
export const TOTAL_UNKNOWN_CLOSES = false;

export function closeAllowedByVerdict(
  verdict: Completeness | null | undefined,
  totalUnknownCloses: boolean = TOTAL_UNKNOWN_CLOSES,
): boolean {
  if (!verdict) return false;
  if (verdict.complete) return true;
  return verdict.reason === "total_unknown" && totalUnknownCloses;
}

/** The verdict's reason, for a log line or a skipped-board record. */
export function verdictReason(verdict: Completeness | null | undefined): string {
  return verdict ? verdict.reason : "no_verdict";
}
