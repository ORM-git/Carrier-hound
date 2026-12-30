/**
 * One reading of "does this subscription row own a plan right now" (30 Dec 2026).
 *
 * Two definitions disagreed. `subscription.ts` treated a NULL `current_period_end` as unexpired, so the account was
 * Pro; `planEligibility.ts` failed a NULL period, so `/api/billing/plan-eligibility` answered that the account owned
 * nothing and the pricing page offered every plan - including to a comped reader the owner had already given Pro.
 *
 * The rows in question are all `provider: "manual"`, amount 0, no customer id, with the reason in metadata: a grant,
 * not a purchase. So the disagreement was not a payments incident, and it is not fixed by making one side win. What was
 * missing is a distinction the row already carries:
 *
 *   live      the period end is in the future (or a manual grant with no period at all: a comp does not expire)
 *   expired   there was a period and it passed
 *   inactive  a status that does not mean an active plan
 *   broken    a provider subscription with no readable period. It is not a live plan and it is not "owns nothing"
 *             either: a paid row that lost its period is a data fault, and it must read as one instead of being
 *             quietly resolved in whichever direction the reader happened to ask from.
 *
 * This module imports nothing, so the table-driven test can walk it directly.
 */

/** The columns the reading needs. A caller may pass more; a caller may pass fewer, and a missing one reads as absent. */
export interface SubscriptionRowLike {
  status?: string | null;
  current_period_end?: string | null;
  provider?: string | null;
  customer_id?: string | null;
  subscription_id?: string | null;
}

export type SubscriptionReading =
  | { state: "none" }
  | { state: "live"; expiresAt: string | null; manual: boolean }
  | { state: "expired"; expiresAt: string }
  | { state: "inactive"; status: string }
  | { state: "broken"; reason: string };

const ACTIVE_STATUSES = new Set(["active", "trialing"]);

/** True when the row looks like a grant someone made by hand rather than a subscription a provider manages. */
function isManualGrant(row: SubscriptionRowLike): boolean {
  const provider = (row.provider || "").trim().toLowerCase();
  if (provider === "manual") return true;
  // No provider, no customer, no subscription id: nothing a checkout ever wrote.
  return !provider && !row.customer_id && !row.subscription_id;
}

/** True when the row carries the marks of a provider-managed subscription. */
function isProviderSubscription(row: SubscriptionRowLike): boolean {
  const provider = (row.provider || "").trim().toLowerCase();
  if (provider && provider !== "manual") return true;
  return Boolean(row.customer_id || row.subscription_id);
}

export function readSubscriptionState(row: SubscriptionRowLike | null | undefined, now: Date = new Date()): SubscriptionReading {
  if (!row) return { state: "none" };
  const status = (row.status || "").trim().toLowerCase();
  if (!ACTIVE_STATUSES.has(status)) return { state: "inactive", status: status || "none" };

  const raw = row.current_period_end;
  const end = raw ? new Date(raw) : null;
  const endValid = Boolean(end && !Number.isNaN(end.getTime()));

  if (endValid) {
    const iso = (end as Date).toISOString();
    if ((end as Date).getTime() > now.getTime()) {
      return { state: "live", expiresAt: iso, manual: isManualGrant(row) };
    }
    return { state: "expired", expiresAt: iso };
  }

  // An active row with no readable period. A grant owns its plan for as long as it stands; a provider subscription
  // without a period is a fault, and saying so is the whole point of this branch.
  if (isProviderSubscription(row)) {
    return { state: "broken", reason: raw ? "unreadable-period-end" : "no-period-end" };
  }
  return { state: "live", expiresAt: null, manual: true };
}

/** The question the app gate asks: may this reader use Pro features right now? */
export function ownsPlanNow(row: SubscriptionRowLike | null | undefined, now: Date = new Date()): boolean {
  return readSubscriptionState(row, now).state === "live";
}

/** The question plan eligibility asks: which plan does this reader own, and until when (null = no expiry). */
export function ownedPlanFromRow(
  row: SubscriptionRowLike | null | undefined,
  now: Date = new Date()
): { owned: boolean; expiresAt: string | null; broken: boolean; reason?: string } {
  const reading = readSubscriptionState(row, now);
  if (reading.state === "live") return { owned: true, expiresAt: reading.expiresAt, broken: false };
  if (reading.state === "broken") return { owned: false, expiresAt: null, broken: true, reason: reading.reason };
  return { owned: false, expiresAt: null, broken: false };
}
