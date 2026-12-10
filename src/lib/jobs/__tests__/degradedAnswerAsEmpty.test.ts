import { describe, it, expect } from "vitest";
import { degradedAnswerBecomesEmpty, filterNarrowsFeed } from "../degradedAnswerAsEmpty";

describe("degradedAnswerBecomesEmpty", () => {
  it("turns a degraded filtered answer with no rows into an empty matched set", () => {
    expect(degradedAnswerBecomesEmpty({ isDegraded: true, rowCount: 0, params: { company: "Particle41" } })).toBe(true);
    expect(degradedAnswerBecomesEmpty({ isDegraded: true, rowCount: 0, params: { search: "engineer" } })).toBe(true);
    expect(degradedAnswerBecomesEmpty({ isDegraded: true, rowCount: 0, params: { salaryMin: 2000000 } })).toBe(true);
  });

  it("keeps the block for an unfiltered failure, which is a real outage", () => {
    expect(degradedAnswerBecomesEmpty({ isDegraded: true, rowCount: 0, params: {} })).toBe(false);
    expect(degradedAnswerBecomesEmpty({ isDegraded: true, rowCount: 0, params: null })).toBe(false);
    expect(degradedAnswerBecomesEmpty({ isDegraded: true, rowCount: 0, params: { company: "", search: "  " } })).toBe(false);
    expect(degradedAnswerBecomesEmpty({ isDegraded: true, rowCount: 0, params: { company: "all" } })).toBe(false);
  });

  it("never discards rows the answer already carries", () => {
    expect(degradedAnswerBecomesEmpty({ isDegraded: true, rowCount: 12, params: { company: "Particle41" } })).toBe(false);
  });

  it("does nothing for a healthy answer", () => {
    expect(degradedAnswerBecomesEmpty({ isDegraded: false, rowCount: 0, params: { company: "Particle41" } })).toBe(false);
  });

  it("counts list and object filters, and ignores the not-a-filter values", () => {
    expect(filterNarrowsFeed({ remoteOnly: true })).toBe(true);
    expect(filterNarrowsFeed({ includedCompanies: ["Particle41"] })).toBe(true);
    expect(filterNarrowsFeed({ includedCompanies: [] })).toBe(false);
    expect(filterNarrowsFeed({ requiredYears: { min: 3 } })).toBe(true);
    expect(filterNarrowsFeed({ datePosted: "all", level: "any", workModel: "" })).toBe(false);
  });
});
