import { describe, it, expect } from "vitest";
import { locationFilterNeedsTheTable } from "../locationViewGuard";

// jobs_public.location is a CASE over the viewer's plan: empty on every row an unpaid viewer reads (0 of 754,399 rows
// filled, measured 21 Dec, while city is filled on 568,511). A location filter run there can only match nothing, and
// the reader would see an empty page that reads as "no jobs in San Francisco" instead of a refusal.
describe("a location filter refuses the view", () => {
  it("refuses when a real location term meets jobs_public", () => {
    expect(locationFilterNeedsTheTable("jobs_public", "San Francisco")).toBe(true);
    expect(locationFilterNeedsTheTable("jobs_public", "  Bengaluru ")).toBe(true);
  });

  it("does not refuse the jobs table - the column is real there", () => {
    expect(locationFilterNeedsTheTable("jobs", "San Francisco")).toBe(false);
  });

  it("does not refuse when no location was asked for", () => {
    // "All" is the filter bar's empty state, not a term: it must not turn a guest's normal read into a 503.
    for (const empty of ["", "   ", null, undefined, "all", "All"]) {
      expect(locationFilterNeedsTheTable("jobs_public", empty as any)).toBe(false);
    }
  });
});
