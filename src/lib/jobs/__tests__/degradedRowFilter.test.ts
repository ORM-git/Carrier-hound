import { describe, expect, it } from "vitest";
import { cheapRowMatchesStrictFilters, filterCheapRows, hasAnyStrictFilter } from "../degradedRowFilter";

/**
 * The matrix found the Recommended route answering 200 with rows that contradicted the active chips after its
 * pool timed out (country=US + jobType=full-time returned 8 rows, 8 of them not full-time). These tests pin the
 * guard that stops a degraded page from contradicting the chips: a row that cannot be shown to satisfy a filter
 * is dropped, and nothing surviving means the route fails closed instead of lying.
 */

const NOW = Date.parse("2026-12-11T10:00:00Z");
const fullTime = { title: "Senior Software Engineer", job_type: "full-time", country_code: "US", remote: false, remote_scope: "onsite", category: "engineering", posted_at: "2026-12-11T09:00:00Z", salary_min: 140000 };

describe("hasAnyStrictFilter", () => {
  it("is false for the empty and all-valued shapes the bar sends when nothing is chosen", () => {
    expect(hasAnyStrictFilter({})).toBe(false);
    expect(hasAnyStrictFilter({ category: "", jobType: "all", countryCode: "", level: "all", date: "" })).toBe(false);
  });
  it("is true as soon as one filter carries a value", () => {
    expect(hasAnyStrictFilter({ jobType: "full-time" })).toBe(true);
    expect(hasAnyStrictFilter({ remoteOnly: true })).toBe(true);
  });
});

describe("cheapRowMatchesStrictFilters", () => {
  it("passes everything when no filter is set", () => {
    expect(cheapRowMatchesStrictFilters({ title: "Anything" }, {}, NOW)).toBe(true);
  });

  it("drops a row whose job type contradicts the chip (the measured regression)", () => {
    const row = { ...fullTime, job_type: "job" };
    expect(cheapRowMatchesStrictFilters(row, { jobType: "full-time" }, NOW)).toBe(false);
    expect(cheapRowMatchesStrictFilters(fullTime, { jobType: "full-time" }, NOW)).toBe(true);
    expect(cheapRowMatchesStrictFilters(fullTime, { jobType: "full-time,contract" }, NOW)).toBe(true);
  });

  it("honours the country chip, including the remote-anywhere sentinel and a blank country", () => {
    expect(cheapRowMatchesStrictFilters(fullTime, { countryCode: "US" }, NOW)).toBe(true);
    expect(cheapRowMatchesStrictFilters({ ...fullTime, country_code: "XX" }, { countryCode: "US" }, NOW)).toBe(true);
    expect(cheapRowMatchesStrictFilters({ ...fullTime, country_code: "DE" }, { countryCode: "US" }, NOW)).toBe(false);
    expect(cheapRowMatchesStrictFilters({ ...fullTime, country_code: "" }, { countryCode: "US" }, NOW)).toBe(false);
  });

  it("drops an onsite row from a remote or hybrid chip", () => {
    expect(cheapRowMatchesStrictFilters(fullTime, { workModel: "remote,hybrid" }, NOW)).toBe(false);
    expect(cheapRowMatchesStrictFilters({ ...fullTime, remote: true, remote_scope: "remote" }, { workModel: "remote,hybrid" }, NOW)).toBe(true);
  });

  it("drops a staff title from an intern/new-grad level chip", () => {
    expect(cheapRowMatchesStrictFilters({ ...fullTime, title: "Junior Recruiter", job_type: "job" }, { level: "intern, entry" }, NOW)).toBe(true);
    expect(cheapRowMatchesStrictFilters({ ...fullTime, title: "Staff Software Engineer" }, { level: "intern, entry" }, NOW)).toBe(false);
  });

  it("keeps a NULL posted_at out of an active date window, like the SQL does", () => {
    expect(cheapRowMatchesStrictFilters({ ...fullTime, posted_at: "2026-12-09T09:00:00Z" }, { date: "24h" }, NOW)).toBe(false);
    expect(cheapRowMatchesStrictFilters(fullTime, { date: "24h" }, NOW)).toBe(true);
    expect(cheapRowMatchesStrictFilters({ ...fullTime, posted_at: null }, { date: "24h" }, NOW)).toBe(false);
  });

  it("matches the category chip by stored value or by its whole-word title terms", () => {
    expect(cheapRowMatchesStrictFilters(fullTime, { category: "marketing" }, NOW)).toBe(false);
    expect(cheapRowMatchesStrictFilters({ ...fullTime, category: "marketing" }, { category: "marketing" }, NOW)).toBe(true);
    expect(cheapRowMatchesStrictFilters({ ...fullTime, category: "other", title: "SEO Manager" }, { category: "marketing" }, NOW)).toBe(true);
    // A synthetic chip the mirror cannot verify is never a pass.
    expect(cheapRowMatchesStrictFilters(fullTime, { category: "trending" }, NOW)).toBe(false);
  });

  it("drops a row with no salary from a minimum-salary chip", () => {
    expect(cheapRowMatchesStrictFilters(fullTime, { salaryMin: "100000" }, NOW)).toBe(true);
    expect(cheapRowMatchesStrictFilters({ ...fullTime, salary_min: 90000 }, { salaryMin: "100000" }, NOW)).toBe(false);
    expect(cheapRowMatchesStrictFilters({ ...fullTime, salary_min: null }, { salaryMin: "100000" }, NOW)).toBe(false);
  });

  it("requires every filter at once", () => {
    const filters = { countryCode: "US", jobType: "full-time" };
    expect(cheapRowMatchesStrictFilters(fullTime, filters, NOW)).toBe(true);
    expect(cheapRowMatchesStrictFilters({ ...fullTime, job_type: "job" }, filters, NOW)).toBe(false);
  });
});

describe("filterCheapRows", () => {
  it("returns the rows untouched when nothing is filtered", () => {
    const rows = [{ job_type: "job" }, { job_type: "full-time" }];
    expect(filterCheapRows(rows, {}, NOW)).toHaveLength(2);
  });

  it("keeps only the survivors, and can leave nothing (the caller then fails closed)", () => {
    const rows = [
      { ...fullTime, job_type: "job" },
      { ...fullTime, job_type: "job" },
      { ...fullTime, job_type: "full-time" },
    ];
    expect(filterCheapRows(rows, { jobType: "full-time" }, NOW)).toHaveLength(1);
    expect(filterCheapRows(rows, { jobType: "full-time", countryCode: "DE" }, NOW)).toHaveLength(0);
  });
});
