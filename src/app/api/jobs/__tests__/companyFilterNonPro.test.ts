import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

// Owner, 6 Dec: filtering by employer unmasks a locked company, so the predicate is paid-only. The bug was what
// happened to a non-Pro request that carried the param anyway: the route dropped the predicate and returned the whole
// corpus, 579,073 rows that read as a working filter. Both feed routes must answer an empty matched set instead.
// These are source pins because the guard sits inside a request handler; the shape it returns is asserted too.
const SEARCH = readFileSync(resolve(__dirname, "../search/route.ts"), "utf8");
const RECOMMENDED = readFileSync(resolve(__dirname, "../recommended/route.ts"), "utf8");

const GUARD = 'if (!isPro && companyParam && companyParam.trim() && companyParam.toLowerCase() !== "all") {';

describe("company filter on a non-Pro request", () => {
  it("answers an empty matched set on /api/jobs/search rather than the corpus", () => {
    const at = SEARCH.indexOf(GUARD);
    expect(at).toBeGreaterThan(-1);
    const body = SEARCH.slice(at, SEARCH.indexOf("\n    }\n", at));
    expect(body).toContain("jobs: []");
    expect(body).toContain('totalCountScope: "matched"');
    expect(body).toContain("isPro: false");
  });

  it("answers an empty matched set on /api/jobs/recommended too", () => {
    const at = RECOMMENDED.indexOf(GUARD);
    expect(at).toBeGreaterThan(-1);
    const body = RECOMMENDED.slice(at, RECOMMENDED.indexOf("\n    }\n", at));
    expect(body).toContain("jobs: []");
    expect(body).toContain("degraded: false");
  });

  it("keeps the paid rule itself: the predicate still runs only for Pro", () => {
    expect(SEARCH).toContain('if (isPro && companyParam && companyParam.trim() && companyParam.toLowerCase() !== "all") {');
    expect(RECOMMENDED).toContain('if (isPro && companyParam && companyParam.trim() && companyParam.toLowerCase() !== "all") {');
  });

  it("does not degrade or 503 the non-Pro company request", () => {
    for (const src of [SEARCH, RECOMMENDED]) {
      const at = src.indexOf(GUARD);
      const body = src.slice(at, src.indexOf("\n    }\n", at));
      expect(body).not.toContain("degraded: true");
      expect(body).not.toContain("status: 503");
    }
  });
});
