import { describe, expect, it } from "vitest";
import { dropZeroScoringRows } from "../pageAdmission";
import { scoreJobRecommendation } from "../recommendations";

const NOW = Date.parse("2026-12-13T20:00:00Z");
const answers = { roles: ["Frontend Developer"], experienceLevel: "senior", remotePreference: "remote", locations: ["United States"], employmentTypes: ["full-time"], categories: ["engineering"] } as never;
const row = (over: Record<string, unknown>) => ({
  id: "x", title: "Frontend Developer", location: "Remote", remote: true, remote_scope: "worldwide", job_type: "full-time",
  category: "engineering", country_code: "US", posted_at: new Date(NOW - 864e5).toISOString(), ...over,
});

describe("a DB-paged page drops its zero-scoring rows", () => {
  it("keeps the rows that score and drops the row that scores exactly 0", () => {
    const match = row({ id: "match" });
    // Wrong role, wrong field, not eligible for the reader's country and not remote: every part is 0.
    const zero = row({ id: "zero", title: "Warehouse Operative", category: "logistics", remote: false, remote_scope: "onsite", country_code: "NG", location: "Lagos, Nigeria" });
    expect(scoreJobRecommendation(zero as never, answers, NOW).score).toBe(0);
    const served = dropZeroScoringRows([zero, match], () => answers, false, NOW);
    expect(served.map((r) => r.id)).toEqual(["match"]);
  });
  it("keeps every row when nothing can be scored: no answers is not a measured zero", () => {
    const rows = [row({ id: "a" }), row({ id: "b", title: "Warehouse Operative", category: "logistics" })];
    expect(dropZeroScoringRows(rows, () => null, false, NOW)).toHaveLength(2);
  });
  it("keeps a row whose score cannot be computed, rather than dropping it silently", () => {
    const rows = [row({ id: "a" })];
    expect(dropZeroScoringRows(rows, () => answers, true, NOW)).toHaveLength(1);
  });
});
