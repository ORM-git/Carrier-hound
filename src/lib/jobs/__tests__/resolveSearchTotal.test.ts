import { describe, it, expect } from "vitest";
import { resolveSearchTotal } from "@/lib/jobs/service";

describe("resolveSearchTotal (client consumer of the search totalCountScope)", () => {
  it("unfiltered_estimate never becomes a displayed total", () => {
    expect(resolveSearchTotal({ totalCount: 17987, totalCountScope: "unfiltered_estimate", jobs: [{}, {}] })).toEqual({ totalCount: 0, totalCountScope: "unfiltered_estimate" });
  });
  it("matched totals are preserved", () => {
    expect(resolveSearchTotal({ totalCount: 504, totalCountScope: "matched", jobs: [] })).toEqual({ totalCount: 504, totalCountScope: "matched" });
  });
  it("older responses without a scope keep their count, falling back to rows length", () => {
    expect(resolveSearchTotal({ totalCount: 12, jobs: [] })).toEqual({ totalCount: 12, totalCountScope: "matched" });
    expect(resolveSearchTotal({ jobs: [{}, {}, {}] })).toEqual({ totalCount: 3, totalCountScope: "matched" });
  });
  it("a degraded answer carries no total: zero is a claim, unknown is the truth", () => {
    expect(resolveSearchTotal({ totalCount: 0, totalCountScope: "matched", degraded: true, jobs: [] })).toEqual({ totalCount: null, totalCountScope: "matched" });
    expect(resolveSearchTotal({ totalCount: null, degraded: true, jobs: [] })).toEqual({ totalCount: null, totalCountScope: "matched" });
  });
  it("a genuine empty result still reports its zero honestly", () => {
    expect(resolveSearchTotal({ totalCount: 0, totalCountScope: "matched", jobs: [] })).toEqual({ totalCount: 0, totalCountScope: "matched" });
  });
});
