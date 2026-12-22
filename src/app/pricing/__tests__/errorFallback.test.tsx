// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, afterEach } from "vitest";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { PLANS, PAID_PLANS_DISPLAY_ORDER, formatPriceINR } from "@/config/plans";
import PricingError from "../error";

afterEach(() => cleanup());

/**
 * The blank page, 22 Dec: a throw anywhere in the /pricing segment replaced it with nothing while the sidebar
 * survived. These cells pin the two things the fallback owes a reader: the real prices, and no offer to sell them a
 * plan it could not check.
 */
describe("/pricing renders a usable page instead of nothing when the segment throws", () => {
  const renderFallback = (reset = vi.fn()) => {
    render(<PricingError error={new Error("segment threw")} reset={reset} />);
    return { reset };
  };

  it("shows every paid plan at the price the page itself would charge", () => {
    renderFallback();

    for (const id of PAID_PLANS_DISPLAY_ORDER) {
      const plan = PLANS.find((p) => p.id === id)!;
      const price = screen.getByTestId(`pricing-fallback-price-${id}`);
      // The number comes from the same config the checkout reads, not from a placeholder in the boundary.
      expect(price.textContent).toBe(formatPriceINR(plan.price));
      expect(price.textContent).toContain(plan.price.toLocaleString("en-IN"));
    }
  });

  it("says the plan state could not be read, and asks for a reload rather than a purchase", () => {
    const { reset } = renderFallback();

    expect(screen.getByTestId("pricing-fallback-note").textContent).toMatch(/couldn't load your plan details/i);
    expect(screen.getByTestId("pricing-fallback-note").textContent).toMatch(/reload before you buy/i);

    // No purchase path: the one button is the reload. A boundary that cannot read the owned plan must not sell.
    const buttons = screen.getAllByRole("button");
    expect(buttons).toHaveLength(1);
    expect(buttons[0]).toBe(screen.getByTestId("pricing-fallback-reload"));
    expect(screen.queryByRole("button", { name: /buy|pay|checkout|continue|upgrade/i })).toBeNull();

    fireEvent.click(buttons[0]);
    expect(reset).toHaveBeenCalledTimes(1);
  });
});
