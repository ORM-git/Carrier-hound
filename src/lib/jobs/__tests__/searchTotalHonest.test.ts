import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { resolveSearchTotal } from "@/lib/jobs/service";

// A failed request did not count anything, so it must not report a total, and a successful request that says
// "not counted" (totalCount: null) must not have that null replaced with the rows it happened to carry. One page
// printed as the whole result ("We found 25 roles") is the same lie as a zero on a 503, and it is how the flag-on
// list reaches the banner.

describe("resolveSearchTotal keeps an unknown total unknown", () => {
  it("keeps an explicit null null instead of substituting the loaded rows", () => {
    expect(resolveSearchTotal({ totalCount: null, jobs: new Array(25).fill({}) })).toEqual({
      totalCount: null,
      totalCountScope: "matched",
    });
  });

  it("keeps a real total", () => {
    expect(resolveSearchTotal({ totalCount: 585042, jobs: new Array(25).fill({}) }).totalCount).toBe(585042);
  });

  it("falls back to the rows only when the response carries no total field at all", () => {
    expect(resolveSearchTotal({ jobs: new Array(7).fill({}) }).totalCount).toBe(7);
  });

  it("an unfiltered estimate is still reported as unknown, as before", () => {
    expect(resolveSearchTotal({ totalCount: 900, totalCountScope: "unfiltered_estimate", jobs: [] })).toEqual({
      totalCount: 0,
      totalCountScope: "unfiltered_estimate",
    });
  });
});

describe("no degraded answer claims a total", () => {
  const routes = [
    "src/app/api/jobs/search/route.ts",
    "src/app/api/jobs/recommended/route.ts",
  ];

  it.each(routes)("%s has no degraded body with totalCount 0", (file) => {
    const source = readFileSync(path.join(process.cwd(), file), "utf8");
    // Any object literal that declares degraded: true must not also declare totalCount: 0. A tenth body drifting
    // back in a month fails here.
    const offenders = source
      .split("\n")
      .map((line, i) => ({ line, i: i + 1 }))
      .filter(({ line }) => /degraded:\s*true/.test(line) && /totalCount:\s*0\b/.test(line));
    expect(offenders).toEqual([]);
  });
});
