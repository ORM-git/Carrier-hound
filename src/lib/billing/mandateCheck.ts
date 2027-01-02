/**
 * Daily mandate check: Razorpay's auto-renew subscriptions against our plan rows, in both directions (row 339).
 *
 * Our rows follow webhooks. One that never lands leaves the row wrong for good: a plan Razorpay has ended still reads as
 * renewing, a paid month is missing, or a mandate goes on charging with no plan of ours behind it. This compares the two
 * lists and returns findings. It is pure and it only reports. A person repairs.
 */

/** A Razorpay subscription entity. Times are unix seconds. */
export interface ProviderMandate {
  id: string;
  status: string;
  paid_count: number | null;
  current_start: number | null;
  current_end: number | null;
  ended_at: number | null;
  created_at: number;
}

export interface PlanRow {
  subscription_id: string | null;
  /** A checkout this row still waits for. */
  pending: string | null;
  /** False on the row a deleted account leaves behind. */
  has_user: boolean;
  status: string;
  cancel_at_period_end: boolean | null;
  current_period_end: string | null;
  mode: string | null;
}

export type MandateFinding = {
  kind:
    | "MANDATE_NOT_RECORDED"
    | "MANDATE_WITHOUT_ACCOUNT"
    | "ENDED_HERE_LIVE_AT_RAZORPAY"
    | "PAID_PERIOD_NOT_GRANTED"
    | "FAILED_CHARGE_NOT_RECORDED"
    | "ENDED_AT_RAZORPAY_LIVE_HERE"
    | "MANDATE_NOT_AT_RAZORPAY";
  ref: string;
  detail: string;
};

/** Razorpay can still take money on these, now or once the reader fixes the card. `created` is an unanswered checkout. */
const LIVE = new Set(["authenticated", "active", "pending", "halted", "paused"]);
const ENDED = new Set(["cancelled", "completed", "expired"]);
/** Our words for a plan that gives access or is waiting for a renewal. */
const LIVE_HERE = new Set(["active", "trialing", "in_grace_period", "past_due"]);

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;
/** Our plans are 7, 30 or 90 days and Razorpay bills by calendar month, so a quarter can differ by two days. */
const CALENDAR_SLACK_MS = 3 * DAY_MS;

export function checkMandates(input: {
  mandates: ProviderMandate[];
  plans: PlanRow[];
  /** Provider order ids of our checkouts: an auto-renew checkout stores its mandate id there. */
  orderIds: Set<string>;
  nowMs: number;
}): MandateFinding[] {
  const { mandates, orderIds, nowMs } = input;
  // A live key does not see test mandates, so they would all read as missing.
  const plans = input.plans.filter((p) => p.mode !== "test");
  const findings: MandateFinding[] = [];
  const planOf = new Map(plans.filter((p) => p.subscription_id).map((p) => [p.subscription_id!, p]));
  const waitedFor = new Set(plans.map((p) => p.pending).filter(Boolean));
  /** Less than an hour old: its webhook can still be on the way. */
  const inFlight = (seconds: number | null) => seconds !== null && nowMs - seconds * 1000 < HOUR_MS;
  const add = (kind: MandateFinding["kind"], ref: string, detail: string) => findings.push({ kind, ref, detail });

  for (const m of mandates) {
    if (!LIVE.has(m.status) || inFlight(m.created_at)) continue;
    const plan = planOf.get(m.id);
    if (!plan) {
      // Approved and not charged yet: the plan is bound by the first payment, so a checkout of ours is record enough.
      if (!((m.paid_count ?? 0) > 0) && (orderIds.has(m.id) || waitedFor.has(m.id))) continue;
      add("MANDATE_NOT_RECORDED", m.id, `'${m.status}' at Razorpay after ${m.paid_count ?? 0} payments, and no plan of ours names it`);
      continue;
    }
    if (!plan.has_user) {
      add("MANDATE_WITHOUT_ACCOUNT", m.id, `'${m.status}' at Razorpay, and the account behind our plan is gone`);
      continue;
    }

    const periodEnd = Date.parse(plan.current_period_end ?? "");
    if (!LIVE_HERE.has(plan.status) || plan.cancel_at_period_end) {
      // A cancelled plan stays live at Razorpay until the paid period ends, so it is judged a day after that.
      if (plan.cancel_at_period_end && nowMs < periodEnd + DAY_MS) continue;
      add("ENDED_HERE_LIVE_AT_RAZORPAY", m.id, `our plan is '${plan.status}'${plan.cancel_at_period_end ? " and set to end" : ""}, and Razorpay still has it '${m.status}'`);
      continue;
    }
    // Razorpay keeps a mandate `active` only while its charges succeed, so the period it reports is a paid one.
    if (m.status === "active" && m.current_end && (m.paid_count ?? 0) > 0 && !inFlight(m.current_start) && !(periodEnd + CALENDAR_SLACK_MS >= m.current_end * 1000)) {
      add("PAID_PERIOD_NOT_GRANTED", m.id, `paid at Razorpay until ${new Date(m.current_end * 1000).toISOString()}, and our plan ends ${plan.current_period_end ?? "on no date"}`);
    }
    if ((m.status === "pending" || m.status === "halted") && plan.status === "active") {
      add("FAILED_CHARGE_NOT_RECORDED", m.id, `the last charge failed at Razorpay ('${m.status}'), and our plan is still 'active'`);
    }
  }

  const byId = new Map(mandates.map((m) => [m.id, m]));
  for (const [id, plan] of planOf) {
    if (!LIVE_HERE.has(plan.status) || plan.cancel_at_period_end) continue;
    const m = byId.get(id);
    if (!m) add("MANDATE_NOT_AT_RAZORPAY", id, `our plan is '${plan.status}' and renews on it, and Razorpay does not list it`);
    else if (ENDED.has(m.status) && !inFlight(m.ended_at)) {
      add("ENDED_AT_RAZORPAY_LIVE_HERE", id, `'${m.status}' at Razorpay, so it will not renew, and our plan still says that it will`);
    }
  }
  return findings;
}
