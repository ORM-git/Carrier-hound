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

// Row 205 on this surface (main, 28 Dec 2026): the sheet's date control read the session's own value, so a saved
// window the request was applying never reached it. Shown as the selected option only - not written into the draft,
// so it is not counted in the badge, not sent, and Update cannot turn it into a session filter.
describe("the sheet shows the window the request applies", () => {
  const open = (filters: Partial<JobFilterValues>, extra: Record<string, unknown> = {}) => {
    const onApply = vi.fn();
    render(
      <MobileFilterSheet isOpen onClose={() => {}} filters={{ ...baseFilters, ...filters }} onApply={onApply} onResetAll={() => {}} activeCount={0} {...extra} />
    );
    return onApply;
  };

  // The sheet renders its date options more than once (the compact row and the expanded list), so every lookup here
  // reads all of them: the claim is about the control's state, not about one node.
  const selected = (label: string) =>
    screen.getAllByRole("button", { name: label }).some((b) => b.className.includes("text-[#1D4ED8]"));

  it("selects the saved window when the session has none", () => {
    open({ datePosted: "" }, { savedDateWindow: "3d" });
    expect(selected("Past 3 days"), "a saved window the request applies did not reach this control").toBe(true);
    expect(selected("Any time")).toBe(false);
  });

  it("a session choice still wins over it", () => {
    // The option the reader picked is the one the sheet draws as chosen; the saved window does not override it. (That
    // the saved window never enters the draft is proved on the drawer and the phone sheet, which render it once.)
    open({ datePosted: "7d" }, { savedDateWindow: "3d" });
    const chosen = screen.getAllByRole("button", { name: "Past week" }).filter((b) => b.className.includes("text-[#1D4ED8]"));
    expect(chosen.length).toBeGreaterThan(0);
  });
});

// Same statement on this surface (main, 28 Dec 2026): the Any time option used to write "", the value the draft already
// holds when nothing is chosen, so the request could not tell the two apart.
describe("the sheet's Any time is an explicit statement", () => {
  it("sends the explicit no-window value, not an empty one", () => {
    const onApply = vi.fn();
    render(
      <MobileFilterSheet isOpen onClose={() => {}} filters={{ ...baseFilters, datePosted: "3d" }} onApply={onApply} onResetAll={() => {}} activeCount={0} />
    );
    // The sheet draws the option in more than one place (the compact row and the expanded grid); the claim is about
    // the value the control writes, so tap every one of them and let the last write win.
    for (const b of screen.getAllByRole("button", { name: "Any time" })) fireEvent.click(b);
    // The sheet draws Apply more than once; click the ones that are enabled until the draft is applied.
    for (const b of screen.getAllByRole("button", { name: "Apply" })) {
      if (!(b as HTMLButtonElement).disabled) fireEvent.click(b);
      if (onApply.mock.calls.length) break;
    }
    expect(onApply, "no Apply on the sheet reached the page").toHaveBeenCalled();
    expect((onApply.mock.calls[0][0] as JobFilterValues).datePosted).toBe("all");
  });
});
