import { describe, expect, it } from "vitest";
import { applicantCountIngestColumns as f, applicantKeysUniform as uni } from "../applicantCountIngest";

const NOW = new Date("2026-12-06T00:00:00Z");
describe("row 86 applicant count ingest", () => {
  it("writes a sourced integer with provenance", () => {
    expect(f({ applicantCount: 42 }, "ashby", NOW)).toEqual({ applicant_count: 42, applicant_count_source: "ashby", applicant_count_at: NOW.toISOString() });
  });
  it("accepts numeric strings incl. commas and zero", () => {
    expect(f({ applicants: "1,234" }, "x", NOW).applicant_count).toBe(1234);
    expect(f({ applicant_count: 0 }, "x", NOW).applicant_count).toBe(0);
  });
  it("never manufactures a count", () => {
    for (const bad of [undefined, null, "", "Be among the first", "low", -1, 1.5, NaN, "12 applicants", {}]) {
      expect(f({ applicants: bad }, "x", NOW)).toEqual({});
    }
    expect(f({}, "x", NOW)).toEqual({});
  });
  it("mixed batches are not bulk-upserted (would null stored counts); uniform ones are", () => {
    expect(uni([{ applicant_count: 1 }, { title: "a" }])).toBe(false);
    expect(uni([{ applicant_count: 1 }, { applicant_count: 2 }])).toBe(true);
    expect(uni([{ title: "a" }, { title: "b" }])).toBe(true);
    expect(uni([])).toBe(true);
  });
});
