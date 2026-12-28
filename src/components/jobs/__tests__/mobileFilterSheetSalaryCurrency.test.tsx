// @vitest-environment jsdom
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import MobileFilterSheet from "../MobileFilterSheet";
import type { JobFilterValues } from "../JobFilterBar";
import { salaryBelowFloor, salaryMinToUsdYearly } from "@/lib/salary/minFilter";

const baseFilters: JobFilterValues = {
  location: "",
  category: "",
  countryCode: "",
  jobType: "",
  level: "",
  experience: "",
  workModel: "",
  datePosted: "",
  salaryMin: "",
  sourceType: "",
  company: "",
  sort: "match",
};

const USD_LABELS = ["$50k+", "$80k+", "$100k+", "$120k+", "$150k+", "$200k+"];
const INR_LABELS = ["₹5L+", "₹8L+", "₹12L+", "₹15L+", "₹20L+", "₹30L+"];

describe("MobileFilterSheet minimum-salary bands follow the reader's currency", () => {
  const realFetch = global.fetch;

  beforeEach(() => {
    global.fetch = vi.fn(
      async () =>
        new Response(JSON.stringify({ categories: [] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
    ) as typeof fetch;
  });

  afterEach(() => {
    cleanup();
    global.fetch = realFetch;
  });

  it("offers rupee bands for an Indian profile currency and a 5L floor keeps Indian listings", () => {
    const onApply = vi.fn();
    render(
      <MobileFilterSheet
        isOpen
        onClose={() => {}}
        filters={baseFilters}
        onApply={onApply}
        onResetAll={() => {}}
        activeCount={0}
        salaryCurrency="INR"
      />
    );

    for (const label of INR_LABELS) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
    for (const label of USD_LABELS) {
      expect(screen.queryByRole("button", { name: label })).toBeNull();
    }

    fireEvent.click(screen.getByRole("button", { name: "₹5L+" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    expect(onApply).toHaveBeenCalledTimes(1);
    const applied = onApply.mock.calls[0][0] as JobFilterValues;
    expect(applied.salaryMin).toBe("500000");

    const indianListing = { salary_min: 600_000, currency: "INR", salary_period: "yearly" };
    const inrFloorUsd = salaryMinToUsdYearly(Number(applied.salaryMin), "INR");
    const usd50kFloorUsd = salaryMinToUsdYearly(50_000, "USD");
    expect(salaryBelowFloor(indianListing, inrFloorUsd)).toBe(false);
    expect(salaryBelowFloor(indianListing, usd50kFloorUsd)).toBe(true);
  });

  it("still offers the six dollar bands for a USD profile currency", () => {
    const onApply = vi.fn();
    render(
      <MobileFilterSheet
        isOpen
        onClose={() => {}}
        filters={baseFilters}
        onApply={onApply}
        onResetAll={() => {}}
        activeCount={0}
        salaryCurrency="USD"
      />
    );

    for (const label of USD_LABELS) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
    for (const label of INR_LABELS) {
      expect(screen.queryByRole("button", { name: label })).toBeNull();
    }

    fireEvent.click(screen.getByRole("button", { name: "$50k+" }));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));

    expect(onApply).toHaveBeenCalledTimes(1);
    const applied = onApply.mock.calls[0][0] as JobFilterValues;
    expect(applied.salaryMin).toBe("50000");
  });

  it("falls back to the country default when no profile currency is set", () => {
    render(
      <MobileFilterSheet
        isOpen
        onClose={() => {}}
        filters={{ ...baseFilters, countryCode: "IN" }}
        onApply={() => {}}
        onResetAll={() => {}}
        activeCount={0}
      />
    );

    for (const label of INR_LABELS) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
    for (const label of USD_LABELS) {
      expect(screen.queryByRole("button", { name: label })).toBeNull();
    }
  });

  it("prefers the profile currency over the country default", () => {
    const { rerender } = render(
      <MobileFilterSheet
        isOpen
        onClose={() => {}}
        filters={{ ...baseFilters, countryCode: "IN" }}
        onApply={() => {}}
        onResetAll={() => {}}
        activeCount={0}
        salaryCurrency="USD"
      />
    );

    for (const label of USD_LABELS) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
    expect(screen.queryByRole("button", { name: "₹5L+" })).toBeNull();

    rerender(
      <MobileFilterSheet
        isOpen
        onClose={() => {}}
        filters={{ ...baseFilters, countryCode: "US" }}
        onApply={() => {}}
        onResetAll={() => {}}
        activeCount={0}
        salaryCurrency="INR"
      />
    );

    for (const label of INR_LABELS) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
    expect(screen.queryByRole("button", { name: "$50k+" })).toBeNull();
  });

  it("falls back to USD when neither profile currency nor country is set", () => {
    render(
      <MobileFilterSheet
        isOpen
        onClose={() => {}}
        filters={baseFilters}
        onApply={() => {}}
        onResetAll={() => {}}
        activeCount={0}
      />
    );

    for (const label of USD_LABELS) {
      expect(screen.getByRole("button", { name: label })).toBeTruthy();
    }
    expect(screen.queryByRole("button", { name: "₹5L+" })).toBeNull();
  });
});
