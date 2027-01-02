import { describe, expect, it } from "vitest";
import {
  applySubscriptionCorrections,
  compareSubscription,
  planFromProviderList,
  planSubscriptionReconciliation,
  shouldReconcile,
  type DbSubscriptionRow,
  type ProviderRead,
} from "../subscriptionReconcile";

const NOW = Date.parse("2027-01-02T12:00:00Z");
const soon = Math.floor(Date.parse("2027-02-02T12:00:00Z") / 1000);
const past = Math.floor(Date.parse("2026-12-02T12:00:00Z") / 1000);

const row = (over: Partial<DbSubscriptionRow> = {}): DbSubscriptionRow => ({
  id: "sub-row-1",
  user_id: "u1",
  plan_id: "plan_monthly",
  status: "active",
  current_period_end: "2027-02-02T12:00:00.000Z",
  grace_period_end: null,
  cancel_at_period_end: false,
  provider: "razorpay",
  customer_id: "cust_1",
  subscription_id: "sub_PROVIDER1",
  updated_at: "2027-01-02T11:00:00.000Z",
  ...over,
});

const state = (over: Record<string, unknown> = {}): ProviderRead => ({
  kind: "state",
  subscription: { id: "sub_PROVIDER1", status: "active", plan_id: "plan_monthly", current_end: soon, ...over } as any,
});

describe("subscription reconciliation against the provider (row 339)", () => {
  // The live shape: the webhook that said cancelled never arrived, so the row still reads active and the reader keeps a
  // plan they ended. The provider's own state is the truth, and writing it down is a record fix.
  it("corrects a status a missed webhook left behind, and touches nothing else", () => {
    const { correction, disagreement } = compareSubscription(row(), state({ status: "cancelled" }), NOW);
    expect(disagreement).toBeNull();
    expect(correction).not.toBeNull();
    expect(correction!.fields).toEqual({ status: "cancelled" });
    // The allow-list is the whole guarantee: no plan, no amount, no user.
    expect(Object.keys(correction!.fields)).toEqual(["status"]);
  });

  // The other direction: a renewal that landed at Razorpay and never reached our period end.
  it("takes the provider's period end when ours is behind it", () => {
    const renewed = Math.floor(Date.parse("2027-03-02T12:00:00Z") / 1000);
    const { correction, disagreement } = compareSubscription(row(), state({ current_end: renewed }), NOW);
    expect(disagreement).toBeNull();
    expect(correction!.fields.current_period_end).toBe("2027-03-02T12:00:00.000Z");
    expect(correction!.fields.status).toBeUndefined();
  });

  it("says nothing when the two already agree", () => {
    const { correction, disagreement } = compareSubscription(row(), state(), NOW);
    expect(correction).toBeNull();
    expect(disagreement).toBeNull();
  });

  // A plan change is what the reader bought, not a typo: it is never a correction.
  it("records a plan difference and refuses to change the plan", () => {
    const { correction, disagreement } = compareSubscription(row(), state({ plan_id: "plan_quarterly" }), NOW);
    expect(correction).toBeNull();
    expect(disagreement!.kind).toBe("plan_differs");
    expect(disagreement!.detail).toContain("plan_quarterly");
  });

  it("records a subscription the provider has never heard of, and does not delete or expire the row", () => {
    const { correction, disagreement } = compareSubscription(row(), { kind: "missing" }, NOW);
    expect(correction).toBeNull();
    expect(disagreement!.kind).toBe("provider_subscription_missing");
  });

  // A failed read is not a missing subscription: the difference is the whole reason this is two kinds.
  it("records a failed provider read as a read that failed, not as a missing subscription", () => {
    const { correction, disagreement } = compareSubscription(row(), { kind: "error", reason: "502 from the provider" }, NOW);
    expect(correction).toBeNull();
    expect(disagreement!.kind).toBe("provider_read_failed");
    expect(disagreement!.detail).toContain("502");
  });

  it("records a provider row that calls itself live with a period that already ended", () => {
    const { correction, disagreement } = compareSubscription(row({ current_period_end: null }), state({ current_end: past }), NOW);
    expect(correction).toBeNull();
    expect(disagreement!.kind).toBe("provider_period_in_past");
  });

  it("asks the provider about open plans and recently changed rows, and never about a hand grant", () => {
    expect(shouldReconcile(row(), NOW, { recentMs: 86_400_000 })).toBe(true);
    expect(shouldReconcile(row({ status: "cancelled", updated_at: "2027-01-02T09:00:00.000Z" }), NOW, { recentMs: 86_400_000 })).toBe(true);
    expect(shouldReconcile(row({ status: "cancelled", updated_at: "2026-11-01T09:00:00.000Z" }), NOW, { recentMs: 86_400_000 })).toBe(false);
    expect(shouldReconcile(row({ provider: "manual", customer_id: null, subscription_id: null }), NOW, { recentMs: 86_400_000 })).toBe(false);
  });

  it("plans one correction and one disagreement across a batch, and never reads a row with no provider id", () => {
    const plan = planSubscriptionReconciliation({
      rows: [row(), row({ id: "sub-row-2", subscription_id: "sub_PROVIDER2" }), row({ id: "sub-row-3", subscription_id: null })],
      reads: {
        sub_PROVIDER1: state({ status: "cancelled" }),
        sub_PROVIDER2: { kind: "missing" },
      },
      nowMs: NOW,
    });
    expect(plan.corrections.map((c) => c.subscriptionId)).toEqual(["sub-row-1"]);
    expect(plan.disagreements.map((d) => d.kind).sort()).toEqual(["no_provider_subscription_id", "provider_subscription_missing"]);
  });

  // The batch shape the daily job uses: one provider list, our rows, and the same split.
  it("plans from the provider's whole list: corrects what it can, records what it cannot", () => {
    const plan = planFromProviderList({
      rows: [
        row(),
        row({ id: "sub-row-2", subscription_id: "sub_PROVIDER2", status: "past_due", current_period_end: "2027-02-02T12:00:00.000Z" }),
        row({ id: "sub-row-3", subscription_id: "sub_GONE" }),
      ],
      providerSubscriptions: [
        { id: "sub_PROVIDER1", status: "cancelled", plan_id: "plan_monthly", current_end: soon },
        { id: "sub_PROVIDER2", status: "active", plan_id: "plan_monthly", current_end: soon },
      ],
      nowMs: NOW,
    });
    expect(plan.corrections.map((c) => [c.subscriptionId, c.fields.status])).toEqual([
      ["sub-row-1", "cancelled"],
      ["sub-row-2", "active"],
    ]);
    expect(plan.disagreements.map((d) => d.kind)).toEqual(["provider_subscription_missing"]);
  });

  // The executor is the only place a reconciliation result reaches the database, so it is the place the money guard has
  // to hold: a caller that builds a correction carrying a plan or an amount must get a refusal, not a write.
  it("writes only the four record columns, and refuses a correction that names anything else", async () => {
    const writes: any[] = [];
    const supabase = {
      from: (table: string) => ({
        update: (values: any) => ({
          eq: async (column: string, value: string) => {
            writes.push({ table, values, column, value });
            return { error: null };
          },
        }),
      }),
    };
    const result = await applySubscriptionCorrections(supabase as any, [
      { subscriptionId: "sub-row-1", userId: "u1", fields: { status: "cancelled" }, because: "provider cancelled" },
      { subscriptionId: "sub-row-2", userId: "u2", fields: { plan_id: "plan_quarterly", amount_paise: 0 } as any, because: "x" },
    ]);
    expect(result.applied).toEqual(["sub-row-1"]);
    expect(result.refused).toEqual([{ subscriptionId: "sub-row-2", columns: ["plan_id", "amount_paise"] }]);
    expect(writes).toHaveLength(1);
    expect(writes[0].values).toEqual({ status: "cancelled" });
  });
});
