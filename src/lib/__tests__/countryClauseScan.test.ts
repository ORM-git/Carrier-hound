// Repo-wide guard for the country rule. A per-file list cannot see a seventh file, and a stray third
// builder is exactly the bug this work removed, so this walks all of src/ instead. Paths resolve from the
// repo root (this file lives at src/lib/__tests__/), not from process.cwd().
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const SRC = path.join(ROOT, "src");

/** The one module allowed to spell a country clause, plus tests, which are allowed to assert on the strings. */
const CLAUSE_OWNER = "src/lib/countries.ts";
const isTest = (rel: string) => rel.includes("__tests__") || /\.(test|spec)\.tsx?$/.test(rel);

/**
 * Files allowed to constrain country_code directly, with the reason. Anything not on this list that calls
 * .eq("country_code", ...) or .in("country_code", ...) fails until someone adds it here and says why.
 */
const DIRECT_EQUALITY_ALLOWED: Record<string, string> = {
  "src/app/api/jobs/search/route.ts": "consumes countryFilter()",
  "src/app/api/jobs/recommended/route.ts": "consumes explicitCountryConstraint() and savedCountriesOrClause()",
  "src/app/api/jobs/pro/route.ts": "consumes countryFilter()",
  "src/lib/jobs/service.ts": "consumes countryFilter() at both call sites",
  "src/lib/jobs/searchFilters.ts": "consumes countryFilter() for the live query and the capture recorder",
  "src/lib/api/jobs.ts": "consumes countryFilter(); script-only searchJobs path",
  "src/components/JobRadarGlobe.tsx": "client-side radar query: one picker code, equality on country_code is the intended shape, no clause is built",
  "src/app/api/jobs/categories/route.ts": "narrows the live per-category counts by country: the same one-code equality the feed applies to rows, so an option's count matches what selecting it would show. No clause is built - the value is a parameter, not a concatenation",
};

function walk(dir: string, out: string[] = []): string[] {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name === "node_modules" || entry.name === ".next") continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) walk(full, out);
    else if (/\.(ts|tsx)$/.test(entry.name)) out.push(full);
  }
  return out;
}

const sources = () =>
  walk(SRC)
    .map((abs) => ({ rel: path.relative(ROOT, abs).split(path.sep).join("/"), text: fs.readFileSync(abs, "utf8") }))
    .filter((f) => !isTest(f.rel));

const lineOf = (text: string, index: number) => text.slice(0, index).split("\n").length;

describe("no file builds its own country clause", () => {
  it("no string literal outside countries.ts contains country_code.eq or country_code.in", () => {
    const offenders: string[] = [];
    for (const f of sources()) {
      if (f.rel === CLAUSE_OWNER) continue;
      for (const m of Array.from(f.text.matchAll(/[`"'][^`"'\n]*country_code\.(eq|in)\b/g))) {
        offenders.push(`${f.rel}:${lineOf(f.text, m.index ?? 0)}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("no .or() call outside countries.ts takes a literal containing country_code", () => {
    const offenders: string[] = [];
    for (const f of sources()) {
      if (f.rel === CLAUSE_OWNER) continue;
      for (const m of Array.from(f.text.matchAll(/\.or\(\s*[`"'][^`"'\n]*country_code/g))) {
        offenders.push(`${f.rel}:${lineOf(f.text, m.index ?? 0)}`);
      }
    }
    expect(offenders).toEqual([]);
  });

  it("nothing outside countries.ts builds a country clause by concatenation", () => {
    const offenders: string[] = [];
    for (const f of sources()) {
      if (f.rel === CLAUSE_OWNER) continue;
      for (const m of Array.from(f.text.matchAll(/\$\{[^}]*\}\s*,\s*country_code\.|\bcountry_code\.\$\{/g))) {
        offenders.push(`${f.rel}:${lineOf(f.text, m.index ?? 0)}`);
      }
    }
    expect(offenders).toEqual([]);
  });
});

describe("every direct country_code constraint is a known, explained site", () => {
  const callers = () =>
    sources()
      .filter((f) => /\.(eq|in)\(\s*["']country_code["']/.test(f.text))
      .map((f) => f.rel)
      .sort();

  it("the set of files constraining country_code directly is exactly the allowlist", () => {
    expect(callers()).toEqual(Object.keys(DIRECT_EQUALITY_ALLOWED).sort());
  });

  it("every allowlist entry still exists in the tree", () => {
    const present = new Set(sources().map((f) => f.rel));
    for (const rel of Object.keys(DIRECT_EQUALITY_ALLOWED)) expect(present.has(rel), rel).toBe(true);
  });

  it("every allowlist entry has a reason", () => {
    for (const [rel, why] of Object.entries(DIRECT_EQUALITY_ALLOWED)) expect(why.length, rel).toBeGreaterThan(20);
  });
});
