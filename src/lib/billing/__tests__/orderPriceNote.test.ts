import { describe, expect, it } from "vitest";
import { orderPriceNote } from "@/lib/billing/orderPriceNote";
import { PLAN_PRICING } from "@/config/plans";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Bug 8: an order-history amount that no longer matches the plan's price read as today's price.
describe("orderPriceNote", () => {
  it("speaks up when the plan's current price differs from what the order cost", () => {
    const weekly = PLAN_PRICING.weekly.price_paise;
    const note = orderPriceNote("weekly", weekly - 10000);
    expect(note).toContain("what this order cost at the time");
    expect(note).toContain("current price is different");
  });

  it("prints no number", () => {
    const note = orderPriceNote("weekly", PLAN_PRICING.weekly.price_paise - 10000) || "";
    expect(note).not.toMatch(/\d/);
  });

  it("stays quiet when the amount matches the current price", () => {
    expect(orderPriceNote("weekly", PLAN_PRICING.weekly.price_paise)).toBeNull();
    expect(orderPriceNote("monthly", PLAN_PRICING.monthly.price_paise)).toBeNull();
  });

  it("stays quiet for an add-on or an unknown plan", () => {
    expect(orderPriceNote(null, 49900)).toBeNull();
    expect(orderPriceNote("resume_pack", 49900)).toBeNull();
  });

  it("does not invent a note from a missing amount", () => {
    expect(orderPriceNote("weekly", Number.NaN)).toBeNull();
  });

  it("the payment history renders it", () => {
    const src = readFileSync(resolve(__dirname, "../../../components/billing/PaymentHistory.tsx"), "utf8");
    expect(src).toContain("orderPriceNote(order.plan_code,order.amount_paise)");
    expect(src).toContain('data-testid="order-price-note"');
  });
});
