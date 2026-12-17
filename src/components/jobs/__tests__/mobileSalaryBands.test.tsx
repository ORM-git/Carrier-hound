// @vitest-environment jsdom
// The six salary floors this sheet offers are numbers in the reader's own money. They used to be dollars for
// everyone, so an Indian reader's cheapest floor was $50k+, about 42 lakh rupees, and using it took every Indian
// listing off the page. These pin the bands, the labels, the value that is stored, and the chip that reads it back.
import React from "react";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import MobileFilterSheet from "../MobileFilterSheet";
import type { JobFilterValues } from "../JobFilterBar";
import { salaryFloorLabel } from "@/lib/jobs/filterValueLabels";
import { readerSalaryCurrency, salaryFloorBands, salaryFloorOptionLabel } from "@/lib/salary/bands";

afterEach(cleanup);

const filters: JobFilterValues = {
  location: "",
  category: "",
  level: "",
  jobType: "",
  workModel: "",
  datePosted: "all",
  salaryMin: "",
  hidden: false,
  sort: "match",
};

const open = (extra: Record<string, unknown> = {}) => {
  const onApply = vi.fn();
  render(
    <MobileFilterSheet
      isOpen
      onClose={() => {}}
      filters={filters}
      onApply={onApply}
      onResetAll={() => {}}
      activeCount={0}
      hiddenCount={0}
      {...extra}
    />
  );
  return onApply;
};

/** Every salary amount button on the sheet, in the order it is drawn. */
const amountButtons = () =>
  screen
    .getAllByRole("button")
    .filter((b) => /^(\$|₹|£|€)/.test((b.textContent || "").trim()));

describe("the sheet's salary floors follow the reader's currency", () => {
  it("an INR reader gets lakh bands, not dollar amounts", () => {
    open({ salaryCurrency: "INR" });
    expect(amountButtons().map((b) => b.textContent?.trim())).toEqual([
      "₹5L+",
      "₹8L+",
      "₹12L+",
      "₹15L+",
      "₹20L+",
      "₹30L+",
    ]);
    expect(screen.queryByText("$50k+")).toBeNull();
  });

  it("picking a band stores the amount in rupees, and the chip reads it back in rupees", () => {
    const onApply = open({ salaryCurrency: "INR" });
    fireEvent.click(screen.getByText("₹12L+"));
    fireEvent.click(screen.getByRole("button", { name: "Apply" }));
    expect(onApply).toHaveBeenCalledTimes(1);
    expect(onApply.mock.calls[0][0].salaryMin).toBe("1200000");
    // The label the bar and the Current filters panel render for that stored value.
    expect(salaryFloorLabel("1200000", "INR")).toBe("₹12L+/year");
  });

  it("a reader with no saved currency takes their country's default", () => {
    open({ salaryCurrency: null, readerCountryCode: "IN" });
    expect(amountButtons().map((b) => b.textContent?.trim())).toEqual([
      "₹5L+",
      "₹8L+",
      "₹12L+",
      "₹15L+",
      "₹20L+",
      "₹30L+",
    ]);
  });

  it("a reader with no currency and no country keeps the dollar bands, unchanged", () => {
    open({ salaryCurrency: null, readerCountryCode: null });
    expect(amountButtons().map((b) => b.textContent?.trim())).toEqual([
      "$50k+",
      "$80k+",
      "$100k+",
      "$120k+",
      "$150k+",
      "$200k+",
    ]);
  });

  it("an unknown country falls back to the dollar bands rather than to nothing", () => {
    open({ salaryCurrency: null, readerCountryCode: "ZZ" });
    expect(amountButtons()).toHaveLength(6);
    expect(amountButtons()[0].textContent?.trim()).toBe("$50k+");
  });

  it("a currency with no bands of its own keeps the dollar amounts under its own symbol", () => {
    open({ salaryCurrency: "GBP" });
    expect(amountButtons().map((b) => b.textContent?.trim())).toEqual([
      "£50k+",
      "£80k+",
      "£100k+",
      "£120k+",
      "£150k+",
      "£200k+",
    ]);
  });

  it("stays six amount buttons plus Any, in the same grid", () => {
    open({ salaryCurrency: "INR" });
    expect(amountButtons()).toHaveLength(6);
    expect(screen.getByText("Any")).toBeTruthy();
    // Same control, same place: the grid class is the one the dollar version used.
    expect(amountButtons()[0].parentElement?.className).toContain("grid grid-cols-2");
  });
});

describe("the band table and the currency it is read in", () => {
  it("keeps USD exactly as it was and gives INR lakh scale", () => {
    expect(salaryFloorBands("USD").amounts).toEqual([50000, 80000, 100000, 120000, 150000, 200000]);
    expect(salaryFloorBands("inr").amounts).toEqual([500000, 800000, 1200000, 1500000, 2000000, 3000000]);
    expect(salaryFloorBands("inr").currency).toBe("INR");
  });

  it("labels a floor in the currency's own shorthand", () => {
    expect(salaryFloorOptionLabel(500000, "INR")).toBe("₹5L+");
    expect(salaryFloorOptionLabel(50000, "USD")).toBe("$50k+");
    // A currency with no band row of its own is still labelled, never left blank.
    expect(salaryFloorOptionLabel(50000, "CHF")).toBe("CHF 50k+");
  });

  it("prefers the reader's saved currency over their country, and falls back to the country default", () => {
    expect(readerSalaryCurrency({ salaryCurrency: "GBP", countryCode: "IN" })).toBe("GBP");
    expect(readerSalaryCurrency({ salaryCurrency: null, countryCode: "IN" })).toBe("INR");
    expect(readerSalaryCurrency({ salaryCurrency: "", countryCode: "" })).toBe("USD");
    expect(readerSalaryCurrency(null)).toBe("USD");
  });
});
