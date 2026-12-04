// @vitest-environment jsdom
// Popup copy (owner, 2 Dec): plain words, minimalistic, brand spelled as the site header
// ("career monke" -> "Career Monke" in running text), no technical terms like "career endpoints".
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";

const planState = vi.hoisted(() => ({ intro: undefined as number | undefined }));
vi.mock("@/config/plans", () => ({
  PLAN_PRICING: {
    weekly: { code: "weekly", name: "Weekly", duration_days: 7, price_paise: 39900, price_inr: 399 },
    monthly: {
      code: "monthly",
      name: "Monthly",
      duration_days: 30,
      price_paise: 49900,
      price_inr: 499,
      get intro_price_inr() { return planState.intro; },
    },
    quarterly: { code: "quarterly", name: "Quarterly", duration_days: 90, price_paise: 219900, price_inr: 2199 },
  },
  formatPriceINR: (n: number) => `₹${n.toLocaleString("en-IN")}`,
}));

import PaywallModal from "../PaywallModal";

afterEach(cleanup);
const user = { id: "u1", email: "t@example.com", user_metadata: {} } as any;

describe("PaywallModal copy", () => {
  it("plain-words title, subtitle and short bullets; no technical jargon", () => {
    planState.intro = undefined;
    render(<PaywallModal open onOpenChange={() => {}} user={user} />);
    expect(screen.getByText("Unlock Career Monke Pro")).toBeTruthy();
    const sub = screen.getByText(/Jobs straight from company career pages that you won't find on job boards, with verified salary ranges and official apply links/);
    expect(sub.textContent).not.toContain("endpoint");
    expect(screen.getByText("Full job descriptions from the employer.")).toBeTruthy();
    expect(screen.getByText("Verified salary details where listed.")).toBeTruthy();
    expect(screen.getByText("Apply links to the company's own site.")).toBeTruthy();
    // no first-period intro note while pricing ships no intro price
    expect(screen.queryByText(/First 30 days/)).toBeNull();
  });

  it("shows the intro note from plan config once the pricing change lands", () => {
    planState.intro = 499;
    render(<PaywallModal open onOpenChange={() => {}} user={user} />);
    expect(screen.getByText("First 30 days ₹499")).toBeTruthy();
  });
});
