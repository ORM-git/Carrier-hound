/**
 * The Pro check and the plan-eligibility check must agree about whether an account owns its plan (30 Dec 2026).
 *
 * They are two answers to one question, read from the same `subscriptions` row by two different rules:
 *   - `getProAccessStatus` (src/lib/billing/subscription.ts) decides whether the app SHOWS the reader as Pro;
 *   - `getOwnedPlan` (src/lib/billing/planEligibility.ts, served as `currentPlan` by /api/billing/plan-eligibility)
 *     decides what /pricing LOCKS, and what the order route refuses to sell again.
 *
 * They disagree today in two classes of row, and nothing caught it: the checklist lane read the live route 30 times as a
 * signed-in Pro account and got `currentPlan: null` on all 30 while the UI showed that account as Pro.
 *
 * This file walks every combination of status, current_period_end and grace_period_end and asserts the two agree. The
 * two classes that do not agree are pinned as cells that assert the DRIFT ITSELF, deliberately: a green run here means
 * the disagreement is exactly where it is named and nowhere else, and the moment someone aligns the two rules those
 * cells go red ("no longer drifts; move it into the agreeing table") - which is the signal to move them, not to delete
 * them. A cell that merely expected failure would also pass if the drift reversed direction; this one cannot.
 *
 * Who this is live for, measured 30 Dec 2026: four rows at `status = active` with `current_period_end = null`, all on
 * `domestic_monthly_199`, and all manual comps - provider manual, amount 0, customer_id and subscription_id null. They
 * read as Pro in the app and as owning nothing in eligibility. No paying reader is affected: every row that carries a
 * provider, a customer_id or a non-zero amount also carries a future period end.
 *
 * The caveat that matters more than the four rows: the branch that makes a comp with no expiry read as Pro is the SAME
 * branch that treats a missing `current_period_end` as unexpired. So a paid subscription that lost its period end - a
 * webhook that failed, a row written by hand - is indistinguishable from a deliberate comp where it matters, and nothing
 * today tells the two apart. The cell at the bottom of this file pins that indistinguishability, so the day someone adds
 * the distinction it goes red and has to be split rather than quietly passing.
 *
 * The direction of the repair is a product decision and is not this file's, and it is still open: it waits on whether
 * `domestic_monthly_199` is a Pro code at all. Until that is answered, two classes are ALLOWED to disagree here, and
 * that permission is recorded in the cells below rather than left to be reconstructed from the diff. aligning eligibility to the Pro rule says a
 * reader in grace owns their plan and cannot buy it again; aligning the other way says grace means they no longer own
 * it and may buy. Whichever is chosen, both sides move together after this file exists.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const state = vi.hoisted(() => ({ row: null as any }));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: async () => ({ data: { session: { user: { id: "u-agree" } } }, error: null }),
      getUser: async () => ({ data: { user: { id: "u-agree" } }, error: null }),
    },
    from: () => {
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        order: () => chain,
        limit: () => chain,
        maybeSingle: async () => ({ data: state.row, error: null }),
        then: (resolve: any) => resolve({ data: state.row, error: null }),
      };
      return chain;
    },
  }),
}));

import { getProAccessStatus, invalidateProAccessCache } from "@/lib/billing/subscription";
import { getOwnedPlan } from "@/lib/billing/planEligibility";

/** The same shape the route reads: `.select().eq().order().limit().maybeSingle()`. */
const adminFor = (row: any) => {
  const chain: any = {
    select: () => chain,
    eq: () => chain,
    order: () => chain,
    limit: () => chain,
    maybeSingle: async () => ({ data: row, error: null }),
  };
  return { from: () => chain };
};

const NOW = new Date("2026-12-30T03:00:00.000Z");
const FUTURE = "2027-01-15T00:00:00.000Z";
const PAST = "2026-11-15T00:00:00.000Z";
// Only the eligibility read takes NOW as an argument; the Pro check reads the clock itself. Freezing the clock at NOW
// puts both on the same day, so FUTURE stays ahead and PAST stays behind whenever this file runs.
vi.setSystemTime(NOW);

const STATUSES = ["active", "trialing", "in_grace_period", "past_due", "canceled", "unpaid"] as const;
const PERIODS = [null, PAST, FUTURE] as const;
const GRACES = [null, PAST, FUTURE] as const;

type Case = {
  status: string;
  current_period_end: string | null;
  grace_period_end: string | null;
  /**
   * The one class where the rules still disagree, as read off both implementations on 30 Dec 2026:
   *  - in grace with a future grace_period_end: the Pro rule says Pro, eligibility has no grace branch at all.
   *
   * There used to be a second: active or trialing with a NULL current_period_end, where the Pro rule treated a missing
   * period as unexpired and eligibility required one. Both sides now read the row through subscriptionState.ts, which
   * classifies a manual grant with no period as live and a provider row with no period as broken - so those cells assert
   * agreement, and this file's three tripwires for them became three cells that pin the absence of the drift they were
   * written to catch.
   */
  drift: boolean;
};

const label = (c: Case) =>
  `${c.status} period=${c.current_period_end ?? "null"} grace=${c.grace_period_end ?? "null"}`;

const CASES: Case[] = [];
for (const status of STATUSES) {
  for (const period of PERIODS) {
    for (const grace of GRACES) {
      const inGrace = status === "in_grace_period" && grace === FUTURE;
      CASES.push({ status, current_period_end: period, grace_period_end: grace, drift: inGrace });
    }
  }
}

const rowFor = (c: Case) => ({
  plan_id: "plan_monthly",
  status: c.status,
  current_period_end: c.current_period_end,
  grace_period_end: c.grace_period_end,
});

const read = async (c: Case) => readRow(rowFor(c));

const readRow = async (row: any) => {
  state.row = row;
  invalidateProAccessCache();
  const pro = await getProAccessStatus("u-agree");
  const owned = await getOwnedPlan(adminFor(row), "u-agree", NOW);
  expect(owned.ok, `the eligibility read failed for ${JSON.stringify(row)}, so there is nothing to compare`).toBe(true);
  return { pro: pro.isPro, owns: owned.ok && owned.plan !== null };
};

beforeEach(() => {
  state.row = null;
  invalidateProAccessCache();
});

describe("the Pro check and plan eligibility agree about ownership", () => {
  const agreeing = CASES.filter((c) => !c.drift);
  const drifting = CASES.filter((c) => c.drift);

  it.each(agreeing.map((c) => [label(c), c] as const))("%s", async (_name, c) => {
    const { pro, owns } = await read(c);
    // One question, two readers. If this fails, one of them changed without the other - which is how a paying reader
    // ends up told they own nothing, or sold a plan they already hold.
    expect(owns, `${label(c)}: Pro says ${pro}, plan eligibility says ${owns}`).toBe(pro);
  });

  it.each(drifting.map((c) => [label(c), c] as const))("%s (known drift)", async (_name, c) => {
    const { pro, owns } = await read(c);
    // Pinned as the drift it is, not as agreement: the app shows this reader as Pro and /pricing offers them the plan.
    // When the two rules are aligned, this cell fails as "expected to fail but passed" - rewrite it into the agreeing
    // table above rather than deleting it.
    expect({ pro, owns }, `${label(c)} no longer drifts; move it into the agreeing table`).toEqual({ pro: true, owns: false });
  });
});

describe("a comp with no expiry and a paid row that lost its period are now told apart", () => {
  /**
   * This file existed because nothing distinguished them: a manual comp legitimately has no period end, a paid
   * subscription whose webhook failed has no period end too, and the Pro rule treated both as unexpired - so where it
   * mattered, whether the reader is Pro and what they may buy, the two were the same row.
   *
   * The cell that pinned that gap said it must be SPLIT, not deleted, the day the code learned the difference. It has:
   * `subscriptionState.ts` classifies a grant with no period as live and a provider row with no period as broken, so
   * this is the split - two answers where there was one, and the second is a fault rather than an empty account.
   */
  const comp = {
    plan_id: "domestic_monthly_199", status: "active", current_period_end: null, grace_period_end: null,
    provider: "manual", amount: 0, customer_id: null, subscription_id: null,
  };
  const paidLostPeriod = {
    plan_id: "plan_monthly", status: "active", current_period_end: null, grace_period_end: null,
    provider: "razorpay", amount: 49900, customer_id: "cust_1", subscription_id: "sub_1",
  };

  it("a manual comp owns its plan on both sides, and a provider row with no period is broken on both", async () => {
    // A grant with no period owns its plan: the app shows Pro and eligibility agrees. Before this change eligibility
    // answered "owns nothing" and offered every plan to a reader the owner had already given Pro.
    const a = await readRow(comp);
    expect(a, `a comp with no expiry: ${JSON.stringify(a)}`).toEqual({ pro: true, owns: true });

    // A provider row with no readable period is not "owns nothing" either. It is a fault: the app does not grant Pro,
    // and eligibility fails closed rather than reading it as a free account that can be sold the plan it paid for.
    state.row = paidLostPeriod;
    invalidateProAccessCache();
    const pro = await getProAccessStatus("u-agree");
    const owned = await getOwnedPlan(adminFor(paidLostPeriod), "u-agree", NOW);
    expect(pro.isPro, `a paid row that lost its period end: ${JSON.stringify({ isPro: pro.isPro })}`).toBe(false);
    expect(owned.ok).toBe(false);
    expect(!owned.ok && owned.broken, "a provider row with no period must read as broken, not as an empty account").toBe(true);
  });
});
