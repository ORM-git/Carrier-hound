// @vitest-environment jsdom
// Escape key closes the Pro upsell modal (owner, 3 Dec): same as the close button, no visual change.
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";

vi.mock("@/config/plans", () => ({
  PLAN_PRICING: {
    weekly: { code: "weekly", name: "Weekly", duration_days: 7, price_paise: 39900, price_inr: 399 },
    monthly: { code: "monthly", name: "Monthly", duration_days: 30, price_paise: 49900, price_inr: 499 },
    quarterly: { code: "quarterly", name: "Quarterly", duration_days: 90, price_paise: 219900, price_inr: 2199 },
  },
  formatPriceINR: (n: number) => `₹${n.toLocaleString("en-IN")}`,
}));

import PaywallModal from "../PaywallModal";

afterEach(cleanup);
const user = { id: "u1", email: "t@example.com", user_metadata: {} } as any;

describe("PaywallModal Escape", () => {
  it("Escape while open calls onOpenChange(false), like the close button", () => {
    const onOpenChange = vi.fn();
    render(<PaywallModal open onOpenChange={onOpenChange} user={user} />);
    expect(screen.getByText("Unlock Career Monke Pro")).toBeTruthy();
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onOpenChange).toHaveBeenCalledWith(false);
  });

  it("other keys do not close it", () => {
    const onOpenChange = vi.fn();
    render(<PaywallModal open onOpenChange={onOpenChange} user={user} />);
    fireEvent.keyDown(window, { key: "Enter" });
    fireEvent.keyDown(window, { key: "a" });
    expect(onOpenChange).not.toHaveBeenCalled();
  });

  it("no listener is left once closed", () => {
    const onOpenChange = vi.fn();
    const { rerender } = render(<PaywallModal open onOpenChange={onOpenChange} user={user} />);
    rerender(<PaywallModal open={false} onOpenChange={onOpenChange} user={user} />);
    fireEvent.keyDown(window, { key: "Escape" });
    expect(onOpenChange).not.toHaveBeenCalled();
  });
});
