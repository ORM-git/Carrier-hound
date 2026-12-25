/**
 * The ingest write for the years pair the feed reads.
 *
 * The extractor itself is covered by the shared fixture contract (`required-years-cases.json`, driven by both the
 * TypeScript and the Python suites). What is tested here is the part this module adds: that nothing is written when
 * the body states no requirement, and that a value written always carries its provenance.
 */
import { describe, it, expect } from "vitest";
import { requiredYearsIngestColumns } from "../requiredYearsIngest";

describe("requiredYearsIngestColumns", () => {
  it("writes the pair the filter reads, with provenance, when the body states a range", () => {
    expect(requiredYearsIngestColumns({ description: "2-4 years of experience with React" })).toEqual({
      min_experience_years: 2,
      max_experience_years: 4,
      experience_years_source: "description",
    });
  });

  it("writes a minimum with a null maximum for an open-ended requirement", () => {
    expect(requiredYearsIngestColumns({ description: "3+ years of experience in backend development" })).toEqual({
      min_experience_years: 3,
      max_experience_years: null,
      experience_years_source: "description",
    });
  });

  it("writes nothing at all when the body states no requirement", () => {
    // The empty object is the contract: a row that keeps its existing value survives an upsert that did not
    // re-derive it. A pair of nulls here would erase what the Python pipeline had written.
    expect(requiredYearsIngestColumns({ description: "We are a fast-growing team building developer tools." })).toEqual({});
  });

  it("writes nothing for a company-age sentence", () => {
    expect(requiredYearsIngestColumns({ description: "Founded over 20 years ago, we specialize in logistics." })).toEqual({});
  });

  it("refuses to replace a bound an ATS supplied", () => {
    // The backfill refuses this row and the ingest has to agree with it. A value whose source is not "description"
    // did not come from this body, so a description-derived bound must not overwrite it.
    expect(
      requiredYearsIngestColumns({ description: "3+ years of experience" }, { existingSource: "ats" })
    ).toEqual({});
  });

  it("replaces its own earlier derivation, and writes when nothing is there", () => {
    expect(
      requiredYearsIngestColumns({ description: "3+ years of experience" }, { existingSource: "description" })
    ).toEqual({ min_experience_years: 3, max_experience_years: null, experience_years_source: "description" });
    expect(requiredYearsIngestColumns({ description: "3+ years of experience" }, { existingSource: null })).toEqual({
      min_experience_years: 3,
      max_experience_years: null,
      experience_years_source: "description",
    });
  });

  it("writes nothing when there is no body to read", () => {
    expect(requiredYearsIngestColumns({ description: null })).toEqual({});
    expect(requiredYearsIngestColumns({})).toEqual({});
    expect(requiredYearsIngestColumns(null)).toEqual({});
    expect(requiredYearsIngestColumns(undefined)).toEqual({});
  });
});
