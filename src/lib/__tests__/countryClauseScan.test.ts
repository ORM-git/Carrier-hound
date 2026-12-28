// Repo-wide guard for the country rule. A per-file list cannot see a seventh file, and a stray third
// builder is exactly the bug this work removed, so this walks all of src/ instead. Paths resolve from the
// repo root (this file lives at src/lib/__tests__/), not from process.cwd().
// The scan reads code and not comments, and stripComments() below is what makes that true.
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
  "src/app/api/radar/jobs/route.ts": "radar city drawer: one country picker, equality on country_code is the intended shape, no clause is built",
  "src/app/api/jobs/categories/route.ts": "narrows the live per-category counts by country: the same one-code equality the feed applies to rows, so an option's count matches what selecting it would show. No clause is built - the value is a parameter, not a concatenation",
  "src/lib/cache/categoryCountSnapshot.ts": "reads one stored count row for a (country, job type) pair: one-code equality on the snapshot table, never a clause over jobs",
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

/** The first token that matches wins, so a comment opener inside a string or a regex never opens a comment. */
const TOKENS = new RegExp(
  [
    String.raw`(["'])(?:\\.|(?!\1)[^\\\n])*\1?`, // ends with its line, so an apostrophe in JSX text cannot run on
    "`(?:\\\\[\\s\\S]|[^\\\\`])*`",
    // A regex literal, told from a division by what stands before it: /\//g holds two slashes and is not a comment.
    String.raw`(?<=(?:[(,=:[!&|?{};+]|=>|\breturn|\bcase)\s*)\/(?![*/])(?:\\.|\[(?:\\.|[^\]\\\n])*\]|[^/\\\n[])+\/`,
    String.raw`(?<!:)\/\/[^\n]*`, // not after a colon: that is a URL in JSX text
    String.raw`\/\*[\s\S]*?\*\/`,
  ].join("|"),
  "g",
);

/** Blanks each comment with spaces and keeps every newline, so a reported line is still the real line. */
const stripComments = (text: string) =>
  text.replace(TOKENS, (token) => (/^\/[/*]/.test(token) ? token.replace(/[^\n]/g, " ") : token));

const readTree = () =>
  walk(SRC).map((abs) => ({ rel: path.relative(ROOT, abs).split(path.sep).join("/"), text: fs.readFileSync(abs, "utf8") }));

const sources = (files = readTree()) =>
  files.filter((f) => !isTest(f.rel)).map((f) => ({ rel: f.rel, text: stripComments(f.text) }));

const lineOf = (text: string, index: number) => text.slice(0, index).split("\n").length;

const CLAUSE_LITERAL = /[`"'][^`"'\n]*country_code\.(eq|in)\b/g;
const OR_LITERAL = /\.or\(\s*[`"'][^`"'\n]*country_code/g;
const CONCATENATION = /\$\{[^}]*\}\s*,\s*country_code\.|\bcountry_code\.\$\{/g;

const offendersIn = (files: ReturnType<typeof sources>, pattern: RegExp) =>
  files
    .filter((f) => f.rel !== CLAUSE_OWNER)
    .flatMap((f) => Array.from(f.text.matchAll(pattern), (m) => `${f.rel}:${lineOf(f.text, m.index ?? 0)}`));

const callers = (files = sources()) =>
  files
    .filter((f) => /\.(eq|in)\(\s*["']country_code["']/.test(f.text))
    .map((f) => f.rel)
    .sort();

describe("no file builds its own country clause", () => {
  it("no string literal outside countries.ts contains country_code.eq or country_code.in", () => {
    expect(offendersIn(sources(), CLAUSE_LITERAL)).toEqual([]);
  });

  it("no .or() call outside countries.ts takes a literal containing country_code", () => {
    expect(offendersIn(sources(), OR_LITERAL)).toEqual([]);
  });

  it("nothing outside countries.ts builds a country clause by concatenation", () => {
    expect(offendersIn(sources(), CONCATENATION)).toEqual([]);
  });
});

describe("every direct country_code constraint is a known, explained site", () => {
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

describe("the scan reads code, not comments", () => {
  const REL = "src/lib/fixture.ts";
  const file = (...lines: string[]) => sources([{ rel: REL, text: lines.join("\n") }]);
  const CODE = 'const clause = "country_code.eq.IN";';

  it("a comment that holds a backtick and country_code.eq is not an offender", () => {
    expect(offendersIn(file("// The arms: `country_code.eq.IN`, then `country_code.in.(IN,US)`."), CLAUSE_LITERAL)).toEqual([]);
  });

  it("a comment that spells .or( with country_code is not an offender", () => {
    expect(offendersIn(file('// It was .or("country_code.is.null") before.'), OR_LITERAL)).toEqual([]);
  });

  it("a comment that spells the concatenated form is not an offender", () => {
    expect(offendersIn(file("/** Never `${a},country_code.eq` or `country_code.${op}`. */"), CONCATENATION)).toEqual([]);
  });

  it('a comment that spells .eq("country_code", ...) does not make its file a caller', () => {
    expect(callers(file('// The feed calls .eq("country_code", code).'))).toEqual([]);
    expect(callers(file('query.eq("country_code", code);'))).toEqual([REL]);
  });

  it("code that builds the clause is still an offender, in each kind of string", () => {
    const code = file("const a = 'country_code.eq.IN';", CODE, "query.or(`country_code.in.(${codes})`);", "const b = `country_code.${op}`;");
    expect(offendersIn(code, CLAUSE_LITERAL)).toEqual([`${REL}:1`, `${REL}:2`, `${REL}:3`]);
    expect(offendersIn(code, OR_LITERAL)).toEqual([`${REL}:3`]);
    expect(offendersIn(code, CONCATENATION)).toEqual([`${REL}:4`]);
  });

  it("a URL inside a string does not open a comment", () => {
    const code = file(`const url = "https://example.com"; ${CODE}`, `const cdn = "//cdn.example.com"; ${CODE}`);
    expect(offendersIn(code, CLAUSE_LITERAL)).toEqual([`${REL}:1`, `${REL}:2`]);
  });

  it("a comment opener inside a string does not open a comment", () => {
    const code = file(`const glob = "it's src/**/*.ts"; ${CODE}`, "const other = 'a \"/* b';", CODE, "const c = `/*`;", CODE, "/* end */");
    expect(offendersIn(code, CLAUSE_LITERAL)).toEqual([`${REL}:1`, `${REL}:3`, `${REL}:5`]);
  });

  it("slashes and quotes inside a regex literal are not a comment or a string", () => {
    const code = file(`const a = raw.replace(/\\//g, "_"); ${CODE}`, "const b = raw.split(/`/);", "// Then `country_code.eq.IN`.");
    expect(offendersIn(code, CLAUSE_LITERAL)).toEqual([`${REL}:1`]);
  });

  it("a URL in JSX text does not open a comment, and an apostrophe there does not hide the next one", () => {
    const code = file(`<p>e.g. https://example.com</p>; ${CODE}`, "<p>Don't</p>", "// Then `country_code.eq.IN`.");
    expect(offendersIn(code, CLAUSE_LITERAL)).toEqual([`${REL}:1`]);
  });

  it("a block comment across lines does not move the reported line", () => {
    expect(offendersIn(file("/*", " * `country_code.eq.IN`", " */", "", CODE), CLAUSE_LITERAL)).toEqual([`${REL}:5`]);
  });
});
