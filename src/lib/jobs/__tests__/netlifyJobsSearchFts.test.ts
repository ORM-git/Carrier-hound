import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";

// Rows 63/64: the netlify serving function (the LIVE /api/jobs/search path per netlify.toml
// force-redirect) must mirror the Next route's FTS wiring from #952. The helper semantics are
// pinned in searchFts.test.ts; these tests pin the function's call sites so the two serving
// files cannot drift apart again (the function lagged the route once already).
const fn = readFileSync("netlify/functions/jobs-search.ts", "utf8");

describe("netlify jobs-search FTS wiring (rows 63/64)", () => {
  it("imports the shared FTS helper from src/lib/jobs/searchFts", () => {
    expect(fn).toContain('import { ftsOrClause, isFtsUnsupportedError, shouldAttemptFts } from "../../src/lib/jobs/searchFts";');
  });

  it("attempts FTS only on the service-key jobs path with no excluded-skills RPC involvement", () => {
    expect(fn).toContain("shouldAttemptFts({ cleanQuery, targetTable, hasServiceKey, excludedSkillCount: 0, ftsDisabled })");
    expect(fn).toContain("query = query.or(ftsOrClause(cleanQuery));");
  });

  it("keeps the legacy substring predicate as the non-FTS branch", () => {
    expect(fn).toContain("} else if (parts.length > 1) {");
    expect(fn).toContain("description.ilike.%");
  });

  it("has the one-shot legacy fallback on both query paths (windowed and simple)", () => {
    const falls = fn.split("search_vector FTS unavailable; falling back to substring matching").length - 1;
    expect(falls).toBe(2);
    const disables = fn.split("ftsDisabled = true;").length - 1;
    expect(disables).toBe(2);
    expect(fn).toContain("isFirst && queryResult.error && !ftsDisabled && isFtsUnsupportedError(queryResult.error)");
    expect(fn).toContain("let ftsDisabled = false;");
  });
});
