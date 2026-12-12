import { SubscriptionStatus } from "./types";

/**
 * The single decision table for Pro entitlement, shared by the browser reader
 * (subscription.ts, anon key + the user's own JWT, subject to RLS) and the server
 * reader (serverEntitlement.ts, service role). Two readers of one table had been
 * drifting apart; the rule that decides what a row means lives here so it cannot
 * drift again.
 *
 * Three outcomes, not two:
 *
 *   pro      - the row grants Pro. Either a live period, a live grace window, or
 *              a grant with no end date (the owner writes those by hand:
 *              provider 'manual', amount 0, metadata note; the older ones have no
 *              provider at all). Such a grant is deliberate and must stay Pro;
 *              expiring it would be a regression.
 *   free     - the row says the subscription is over (period ended, or the status
 *              is canceled / past_due / unpaid).
 *   unknown  - the row does not answer the question: a missing row the reader
 *              cannot vouch for, or an active row with no period end on a
 *              provider that always sets one. Malformed is never Pro, and never
 *              silently Free either: it is surfaced as unknown and logged by the
 *              caller so it can be found.
 */

export type EntitlementReason =
  | "active"
  | "trialing"
  | "grace"
  | "perpetual_grant"
  | "expired"
  | "inactive"
  | "malformed"
  | "no_row";

export interface SubscriptionRowLike {
  status?: string | null;
  plan_id?: string | null;
  provider?: string | null;
  current_period_end?: string | null;
  grace_period_end?: string | null;
}

export interface EntitlementDecision {
  isPro: boolean;
  status: SubscriptionStatus;
  reason: EntitlementReason;
  /** True when this answer is the row's own answer and can be cached / trusted as final. */
  isDefinitive: boolean;
  expirationDate?: string;
  graceDaysLeft?: number;
}

/**
 * What a missing row means depends on who is asking. The service role sees every
 * row, so for the server an absent row is the final answer "no subscription". The
 * browser reader sees only what RLS returns, and an empty result there is an
 * absence of evidence, not evidence of absence - so it stays unknown and the
 * server settles it.
 */
export type EmptyRowMeaning = "free" | "unknown";

export function decideEntitlement(
  sub: SubscriptionRowLike | null | undefined,
  now: Date = new Date(),
  emptyRowMeans: EmptyRowMeaning = "unknown"
): EntitlementDecision {
  if (!sub) {
    return emptyRowMeans === "free"
      ? { isPro: false, status: "none", reason: "no_row", isDefinitive: true }
      : { isPro: false, status: "unknown", reason: "no_row", isDefinitive: false };
  }

  const nowMs = now.getTime();
  const periodEnd = sub.current_period_end ? new Date(sub.current_period_end) : null;
  const graceEnd = sub.grace_period_end ? new Date(sub.grace_period_end) : null;

  // 1. Grace window after a failed payment.
  if (sub.status === "in_grace_period" && graceEnd) {
    const diffMs = graceEnd.getTime() - nowMs;
    if (diffMs > 0) {
      return {
        isPro: true,
        status: "in_grace_period",
        reason: "grace",
        isDefinitive: true,
        expirationDate: graceEnd.toISOString(),
        graceDaysLeft: Math.max(0, Math.ceil(diffMs / (1000 * 60 * 60 * 24))),
      };
    }
  }

  // 1b. A grace window that has already closed is over, whatever the status string still says.
  if (sub.status === "in_grace_period" && graceEnd && graceEnd.getTime() <= nowMs) {
    return {
      isPro: false,
      status: "canceled",
      reason: "expired",
      isDefinitive: true,
      expirationDate: graceEnd.toISOString(),
    };
  }

  // 2. Live subscription.
  if (sub.status === "active" || sub.status === "trialing") {
    if (periodEnd) {
      if (periodEnd.getTime() > nowMs) {
        return {
          isPro: true,
          status: sub.status,
          reason: sub.status === "trialing" ? "trialing" : "active",
          isDefinitive: true,
          expirationDate: periodEnd.toISOString(),
        };
      }
      // The period ran out and nothing renewed it.
      return {
        isPro: false,
        status: "canceled",
        reason: "expired",
        isDefinitive: true,
        expirationDate: periodEnd.toISOString(),
      };
    }

    // No period end on an active row. A manual grant may be open-ended: the owner writes
    // those by hand and means them to last. A row with NO provider is the same thing, older:
    // the 6 December batch of hand-made grants carries neither a provider nor a period end,
    // and the public jobs view still counts those rows as paid, so calling them malformed
    // would make the app and the view disagree about the same user. Every provider that
    // writes subscriptions itself (razorpay above all) always sets a period end, so a null
    // there still means something failed.
    if (sub.provider === "manual" || !sub.provider) {
      return {
        isPro: true,
        status: sub.status,
        reason: "perpetual_grant",
        isDefinitive: true,
      };
    }

    return {
      isPro: false,
      status: "unknown",
      reason: "malformed",
      isDefinitive: false,
    };
  }

  // 3. Explicitly inactive: canceled, past_due, unpaid, or anything unrecognized.
  return {
    isPro: false,
    status: (sub.status as SubscriptionStatus) || "none",
    reason: "inactive",
    isDefinitive: true,
    expirationDate: periodEnd ? periodEnd.toISOString() : undefined,
  };
}

// --- end of decision table ---
