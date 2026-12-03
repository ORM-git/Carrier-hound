import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { ftsOrClause, isFtsUnsupportedError, shouldAttemptFts, SEARCH_FTS_CONFIG } from "../searchFts";

describe("rows 63/64 search FTS wiring (offline)", () => {
  it("pins the tsvector config to the held owner-SQL column definition ('english')", () => {
    // Parity with docs/proposed/executable/20261201a-c (row 63 trigger/backfill/GIN),
    // which is a separate pending patch; do not read those files here.
    expect(SEARCH_FTS_CONFIG).toBe("english");
  });

  it("single word: FTS OR the exact legacy 5-field ilike predicate", () => {
    expect(ftsOrClause("react")).toBe(
      'search_vector.wfts(english)."react",title.ilike.%react%,company.ilike.%react%,location.ilike.%react%,category.ilike.%react%,description.ilike.%react%',
    );
  });

  it("multi word: FTS OR the legacy AND-of-per-word-ORs, words under 2 chars dropped like legacy", () => {
    expect(ftsOrClause("react developer")).toBe(
      'search_vector.wfts(english)."react developer",and(' +
        "or(title.ilike.%react%,company.ilike.%react%,location.ilike.%react%,category.ilike.%react%,description.ilike.%react%)," +
        "or(title.ilike.%developer%,company.ilike.%developer%,location.ilike.%developer%,category.ilike.%developer%,description.ilike.%developer%))",
    );
    // "a" is under 2 chars: legacy treats this as single-word on the full string
    expect(ftsOrClause("a react")).toContain('search_vector.wfts(english)."a react",title.ilike.%a react%');
  });

  it("collapses whitespace and trims before embedding", () => {
    expect(ftsOrClause("  senior   designer ")).toContain('search_vector.wfts(english)."senior designer"');
  });

  it("attempts FTS only on the service-key jobs path without the excluded-skills RPC", () => {
    const base = { cleanQuery: "react", targetTable: "jobs", hasServiceKey: true, excludedSkillCount: 0, ftsDisabled: false };
    expect(shouldAttemptFts(base)).toBe(true);
    expect(shouldAttemptFts({ ...base, cleanQuery: " " })).toBe(false);
    expect(shouldAttemptFts({ ...base, ftsDisabled: true })).toBe(false);
    expect(shouldAttemptFts({ ...base, hasServiceKey: false })).toBe(false);
    expect(shouldAttemptFts({ ...base, targetTable: "jobs_public" })).toBe(false);
    expect(shouldAttemptFts({ ...base, excludedSkillCount: 2 })).toBe(false);
  });

  it("classifies only missing-column/fts errors as FTS-unsupported", () => {
    expect(isFtsUnsupportedError({ code: "42703", message: "column jobs.search_vector does not exist" })).toBe(true);
    expect(isFtsUnsupportedError({ code: "PGRST204", message: "Could not find the 'search_vector' column" })).toBe(true);
    expect(isFtsUnsupportedError({ message: "column search_vector does not exist" })).toBe(true);
    expect(isFtsUnsupportedError({ code: "57014", message: "canceling statement due to statement timeout" })).toBe(false);
    expect(isFtsUnsupportedError({ code: "PGRST116", message: "0 rows" })).toBe(false);
    expect(isFtsUnsupportedError(null)).toBe(false);
    expect(isFtsUnsupportedError("search_vector")).toBe(false);
  });

  it("the route actually wires the helpers and the one-shot fallback", () => {
    const route = fs.readFileSync("src/app/api/jobs/search/route.ts", "utf8");
    expect(route).toContain('from "@/lib/jobs/searchFts"');
    expect(route).toContain("query.or(ftsOrClause(cleanQuery))");
    expect((route.match(/isFtsUnsupportedError\(queryResult\.error\)/g) || []).length).toBe(2);
  });
});
