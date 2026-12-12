import { readFileSync, readdirSync, statSync } from "node:fs";
import { join, relative } from "node:path";
import { describe, expect, it } from "vitest";

/**
 * The product gate is the whole business: a free account that can read unmasked job data
 * has no reason to pay. Entitlement therefore has exactly one source, the server-managed
 * `subscriptions` row behind getServerEntitlement(), and never "this request carried a
 * valid session token".
 *
 * These tests fail if a route starts deciding Pro for itself. The behavioural half lives
 * in src/app/api/jobs/pro/__tests__/company-profile.test.ts (a free account gets 403 and
 * no table is read, on both GET and POST).
 */
const API_ROOT = join(process.cwd(), "src/app/api");

function routeFiles(dir: string): string[] {
  const out: string[] = [];
  for (const entry of readdirSync(dir)) {
    const full = join(dir, entry);
    if (statSync(full).isDirectory()) {
      if (entry === "__tests__") continue;
      out.push(...routeFiles(full));
    } else if (entry === "route.ts") {
      out.push(full);
    }
  }
  return out;
}

/** Ways a route could promote "has a session" into "is Pro". */
const TOKEN_PRESENCE_PATTERNS: Array<[string, RegExp]> = [
  ["isPro = Boolean(user)", /isPro\s*=\s*Boolean\(\s*(user|userId|session|token|authHeader)\b/],
  ["isPro: Boolean(user)", /isPro\s*:\s*Boolean\(\s*(user|userId|session|token|authHeader)\b/],
  ["isPro = !!user", /isPro\s*=\s*!!\s*(user|userId|session|token|authHeader)\b/],
  ["isPro = true", /isPro\s*=\s*true\s*;/],
];

const ENTITLEMENT_IMPORT = /from\s+"@\/lib\/billing\/serverEntitlement"/;
const ENTITLEMENT_CALL = /getServerEntitlement\s*\(/;

describe("Pro entitlement comes from the subscription row, never from a token", () => {
  const files = routeFiles(API_ROOT);
  const rel = (file: string) => relative(API_ROOT, file);

  it("scans the whole API route tree", () => {
    expect(files.length).toBeGreaterThan(50);
    expect(files.some((file) => rel(file) === "jobs/pro/route.ts")).toBe(true);
  });

  // Every route that hands out gated job data, pinned one by one so a regression names
  // the route that broke instead of a generic failure.
  it.each(["jobs/pro/route.ts", "jobs/search/route.ts", "jobs/recommended/route.ts", "jobs/top10/route.ts"])(
    "%s resolves entitlement through getServerEntitlement",
    (path) => {
      const source = readFileSync(join(API_ROOT, path), "utf8");
      expect(source).toMatch(ENTITLEMENT_IMPORT);
      expect(source).toMatch(ENTITLEMENT_CALL);
    }
  );

  it("no /api/jobs route decides isPro without reading the subscription", () => {
    const offenders = files
      .filter((file) => rel(file).startsWith("jobs/"))
      .filter((file) => {
        const source = readFileSync(file, "utf8");
        return /\bisPro\b/.test(source) && !ENTITLEMENT_CALL.test(source);
      })
      .map(rel);
    expect(offenders).toEqual([]);
  });

  it("no API route promotes a valid session token to Pro", () => {
    const offenders: string[] = [];
    for (const file of files) {
      const source = readFileSync(file, "utf8");
      for (const [label, pattern] of TOKEN_PRESENCE_PATTERNS) {
        if (pattern.test(source)) offenders.push(`${rel(file)}: ${label}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});
