// @vitest-environment node
//
// The app gate and plan eligibility must not disagree about one subscription row (30 Dec 2026).
//
// They did. `subscription.ts` treated a NULL `current_period_end` as unexpired, so a comped account was Pro;
// `planEligibility.ts` failed a NULL period, so `/api/billing/plan-eligibility` said the account owned nothing and the
// pricing page offered every plan to a reader the owner had already given Pro. Nothing compared the two readings, which
// is why they were free to drift, so this file walks every combination of the fields they classify on and asserts the
// two answers agree - and names the states where agreement alone is not enough.
//
// Table-driven on purpose: a cell per interesting case would have been written from the same belief that produced the
// defect. The table is the belief, written out.
import { describe, expect, it } from "vitest";
import { getOwnedPlan } from "@/lib/billing/planEligibility";
import { ownedPlanFromRow, ownsPlanNow, readSubscriptionState } from "@/lib/billing/subscriptionState";

const NOW = new Date("2026-12-30T12:00:00Z");
const FUTURE = "2027-01-30T12:00:00Z";
const PAST = "2026-11-30T12:00:00Z";

const STATUSES = ["active", "trialing", "canceled", "past_due", "in_grace_period", "none", ""];
const PERIODS: Array<string | null> = [FUTURE, PAST, null];
const IDENTITIES = [
  { label: "manual grant", provider: "manual", customer_id: null, subscription_id: null },
  { label: "provider subscription", provider: "stripe", customer_id: "cus_1", subscription_id: "sub_1" },
  { label: "no identity", provider: null, customer_id: null, subscription_id: null },
];

/** A Supabase-shaped client that answers every read with one row. */
function clientWith(row: Record<string, unknown> | null) {
  const chain: any = {
    select: () => chain,
    eq: () => chain,
    order: () => chain,
    limit: () => chain,
    maybeSingle: async () => ({ data: row, error: null }),
  };
  return { from: () => chain };
}

/** One tuple per combination, so the cell's name says which combination failed without a nested-path placeholder. */
const cases: Array<[string, string, string, Record<string, unknown>]> = STATUSES.flatMap((status) =>
  PERIODS.flatMap((period) =>
    IDENTITIES.map(
      (identity): [string, string, string, Record<string, unknown>] => [
        status || "(empty)",
        period === null ? "(none)" : period,
        identity.label,
        {
          plan_id: "monthly",
          status,
          current_period_end: period,
          provider: identity.provider,
          customer_id: identity.customer_id,
          subscription_id: identity.subscription_id,
        },
      ]
    )
  )
);

describe("one row, two readings: the app gate and plan eligibility agree", () => {
  it.each(cases)(
    "status=%s period=%s identity=%s",
    async (_status, _period, _identity, row) => {
      const appGateSaysPro = ownsPlanNow(row, NOW);
      const eligibility = await getOwnedPlan(clientWith(row) as any, "user-1", NOW);

      // A row that cannot be read fails closed, and both sides say "broken" rather than one of them saying "free".
      const broken = readSubscriptionState(row, NOW).state === "broken";
      if (broken) {
        expect(appGateSaysPro).toBe(false);
        expect(eligibility.ok).toBe(false);
        expect(!eligibility.ok && eligibility.broken).toBe(true);
        return;
      }
      // Otherwise the route must never answer "cannot read" for a row the app gate calls Pro, and vice versa.
      expect(eligibility.ok).toBe(true);
      const eligibilitySaysOwned = eligibility.ok && eligibility.plan !== null;
      expect(eligibilitySaysOwned).toBe(appGateSaysPro);

      // And the pure reading both of them use says the same thing, so a future caller cannot get a third answer.
      expect(ownedPlanFromRow(row, NOW).owned).toBe(appGateSaysPro);
    }
  );
});

describe("the rows that made the two disagree", () => {
  it("a manual grant with no period owns its plan, and owns it with no expiry", async () => {
    const row = { plan_id: "monthly", status: "active", current_period_end: null, provider: "manual", customer_id: null, subscription_id: null };
    const reading = readSubscriptionState(row, NOW);
    expect(reading.state).toBe("live");
    expect(reading.state === "live" && reading.expiresAt).toBeNull();

    const eligibility = await getOwnedPlan(clientWith(row) as any, "user-1", NOW);
    expect(eligibility.ok && eligibility.plan).toEqual({ code: "monthly", expiresAt: null });
  });

  it("a provider subscription with no period is broken, not owned and not empty", async () => {
    const row = { plan_id: "monthly", status: "active", current_period_end: null, provider: "stripe", customer_id: "cus_1", subscription_id: "sub_1" };
    expect(readSubscriptionState(row, NOW)).toEqual({ state: "broken", reason: "no-period-end" });
    expect(ownsPlanNow(row, NOW)).toBe(false);

    // Fail closed: nothing is sold, and the answer is not "you own nothing" either - the route says it could not check.
    const eligibility = await getOwnedPlan(clientWith(row) as any, "user-1", NOW);
    expect(eligibility.ok).toBe(false);
    expect(!eligibility.ok && eligibility.broken).toBe(true);
    expect(!eligibility.ok && eligibility.reason).toBe("no-period-end");
  });

  it("an expired period is not owned on either side", async () => {
    const row = { plan_id: "monthly", status: "active", current_period_end: PAST, provider: "stripe", customer_id: "cus_1", subscription_id: "sub_1" };
    expect(ownsPlanNow(row, NOW)).toBe(false);
    const eligibility = await getOwnedPlan(clientWith(row) as any, "user-1", NOW);
    expect(eligibility.ok && eligibility.plan).toBeNull();
  });
});
