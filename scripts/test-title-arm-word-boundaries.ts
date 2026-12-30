/**
 * The internship and fresher title arms match WORDS, not substrings, and the fresher arms refuse senior and director
 * titles.
 *
 * Two defects, one row (30 Dec 2026). First, the arms spelled their title match as substrings, one arm per delimiter
 * class (comma, dot, parenthesis, hyphen, slash, ampersand, leading and trailing space): `title.ilike.%coop%` served
 * "Cooperation Manager" and `%intern%` served "Internal Audit". Second, a whole-word match is still not enough for the
 * fresher arms: "Senior Associate Director" IS the word "associate", so a Director appeared under Freshers either way.
 *
 * So each word is one `imatch` arm - `imatch` is PostgREST's `~*`, and `\y` is a word boundary, which covers every
 * delimiter class by construction - and every fresher arm is wrapped in `refuseSeniorTitles()`, which ANDs the
 * senior/lead/director vocabulary from `experienceLevels.ts` around it. This file imports that wrapper rather than
 * copying it, so what it evaluates is the refusal the app runs.
 *
 * What this file holds that a grep could not:
 *
 * 1. It EVALUATES each arm against a title list instead of grepping for the arm's text. A test that greps the string it
 *    asserts matches itself, and it cannot see an arm break when it is concatenated into the `or(...)` list or left
 *    behind at a site nobody re-ran. The six files carry four different fresher word sets, so the word set is pinned per
 *    site: this change swaps the operator and adds a refusal, it does not quietly widen or narrow what a toggle serves.
 * 2. It fails if a substring arm survives anywhere: an `ilike` clause inside one of these arms throws rather than
 *    passing as an unfamiliar-but-fine token.
 * 3. It holds both halves of the row together: the negatives ("Cooperation Manager", "Senior Associate Director",
 *    "Director of Operations") AND the positives ("Associate, Data", "Associate Engineer"). An exclusion that refuses
 *    every associate title would pass every negative by breaking the arm, and that must red here.
 *
 * Offline: reads the source files, no database, no network.
 * Run: node --experimental-strip-types scripts/test-title-arm-word-boundaries.ts
 */
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { refuseSeniorTitles } from "../src/lib/jobs/experienceLevels.ts";

const here = path.dirname(fileURLToPath(import.meta.url));
const root = path.resolve(here, "..");
let failures = 0;
let checks = 0;
function check(name: string, ok: boolean, detail?: string) {
  checks += 1;
  if (ok) return;
  failures += 1;
  console.error(`✗ ${name}${detail ? `\n    ${detail}` : ""}`);
}

const JOB_TYPE = "job_type=internship";
/** The internship word set every site had: job_type, then internship / internships / intern / co-op (and "coop"). */
const INTERNSHIP_SET = [JOB_TYPE, "internship", "internships", "intern", "co-?op"].sort();
/**
 * The fresher word sets as they stood before this change, one per call site. They were never uniform, and unifying them
 * here would change which titles a toggle serves - a different fix from this one.
 */
const A = [JOB_TYPE, "junior", "entry", "associate", "internship", "intern"].sort();
const B = ["junior", "entry", "associate"].sort();
const C = ["junior", "entry", "associate", "graduate", "fresher", "intern"].sort();
const D = [JOB_TYPE, "junior", "entry", "associate", "graduate", "fresher", "internship", "intern"].sort();

const SITES: Array<{ file: string; fresher: string[][] }> = [
  { file: "src/app/api/jobs/recommended/route.ts", fresher: [A] },
  { file: "src/app/api/jobs/search/route.ts", fresher: [A, B] },
  { file: "src/app/api/radar/jobs/route.ts", fresher: [] },
  { file: "src/lib/api/jobs.ts", fresher: [C, D] },
  { file: "src/lib/jobs/searchFilters.ts", fresher: [A, B] },
  { file: "src/lib/jobs/service.ts", fresher: [A] },
];

/** The two scripts that select intern rows outside the app, which had the same substring arms. */
const SCRIPTS: Array<{ file: string; words: string[] }> = [
  { file: "scripts/backfill-internships.ts", words: ["intern", "co-?op", "trainee", "apprentice"] },
  { file: "scripts/diagnose-intern-jobs.ts", words: ["intern", "co-?op"] },
];

type Arm = { raw: string; wrapped: boolean };

/** Every string literal in a file, in order, with the escapes resolved the way the JS engine resolves them. */
function quotedStrings(src: string, quote: string): Array<{ value: string; at: number }> {
  const out: Array<{ value: string; at: number }> = [];
  for (let i = 0; i < src.length; i += 1) {
    if (src[i] !== quote) continue;
    let j = i + 1;
    let value = "";
    while (j < src.length) {
      const ch = src[j];
      if (ch === "\\") { value += src[j + 1] ?? ""; j += 2; continue; }
      if (ch === quote) break;
      value += ch;
      j += 1;
    }
    out.push({ value, at: i });
    i = j;
  }
  return out;
}

/**
 * Every arm in a file, as the running code sees it, and whether `refuseSeniorTitles()` wraps it. Reading the wrapper out
 * of the source is the point: an arm that lost its refusal comes back here as a bare string, and the cells below say so.
 */
function armsIn(rel: string): Arm[] {
  // Line by line: these files are large, and a whole-file scan cannot tell a quote in a comment or a regex literal from
  // the start of a string, which shifts every pairing after it. An arm is always on one line.
  const lines = fs.readFileSync(path.join(root, rel), "utf8").split("\n");
  const out: Arm[] = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (!line.includes("imatch")) continue;
    const before = lines.slice(Math.max(0, i - 3), i + 1).join("\n");
    for (const { value, at } of quotedStrings(line, '"').concat(quotedStrings(line, "'"))) {
      if (!/^(job_type\.eq\.internship|title\.imatch\.)/.test(value)) continue;
      const upTo = before.slice(0, before.length - (line.length - at));
      out.push({ raw: value, wrapped: /refuseSeniorTitles\(\s*$/.test(upTo) });
    }
  }
  return out;
}

/** What an arm selects, as a sorted token list. An `ilike` clause is a substring arm that survived, so it throws. */
function signature(arm: string): string[] {
  const tokens = arm.split(",").map((clause) => {
    if (clause === "job_type.eq.internship") return JOB_TYPE;
    const m = /^title\.imatch\.\\y(.+)\\y$/.exec(clause);
    if (m) return m[1];
    throw new Error(`arm clause this change does not model: ${clause}`);
  });
  return tokens.sort();
}

function splitTop(s: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let quote: string | null = null;
  let cur = "";
  for (let i = 0; i < s.length; i += 1) {
    const ch = s[i];
    if (quote) {
      cur += ch;
      if (ch === quote && s[i - 1] !== "\\") quote = null;
      continue;
    }
    if (ch === '"' || ch === "'") { quote = ch; cur += ch; continue; }
    if (ch === "(") depth += 1;
    if (ch === ")") depth -= 1;
    if (ch === "," && depth === 0) { out.push(cur); cur = ""; continue; }
    cur += ch;
  }
  if (cur.trim()) out.push(cur);
  return out;
}

/**
 * Evaluates a PostgREST logic expression against a row, for the operators these arms use.
 *
 * `imatch` is `~*`, so PostgreSQL's `\y` is JavaScript's `\b` - both mean "a word boundary". Anything else throws, so a
 * future arm using an operator this evaluator does not model fails loudly instead of passing quietly.
 */
function evaluate(expr: string, row: Record<string, unknown>): boolean {
  const t = expr.trim();
  if (t.startsWith("and(") && t.endsWith(")")) return splitTop(t.slice(4, -1)).every((c) => evaluate(c, row));
  if (t.startsWith("or(") && t.endsWith(")")) return splitTop(t.slice(3, -1)).some((c) => evaluate(c, row));
  // A bare comma list is the shape `.or()` takes: OR across the clauses.
  const parts = splitTop(t);
  if (parts.length > 1) return parts.some((p) => evaluate(p, row));
  const m = /^([a-z_]+)\.((?:not\.)?[a-z]+)\.(.*)$/i.exec(t);
  if (!m) throw new Error(`clause this evaluator does not model: ${t}`);
  const [, col, op, raw] = m;
  const value = raw.replace(/^"(.*)"$/s, "$1");
  const cell = String(row[col] ?? "");
  const test = (v: string): boolean => {
    if (op.endsWith("imatch")) return new RegExp(v.replace(/\\y/g, "\\b"), "i").test(cell);
    if (op.endsWith("ilike")) {
      const body = v.replace(/[.*+?^${}()|[\]\\]/g, "\\$&").replace(/%/g, ".*").replace(/_/g, ".");
      return new RegExp(`^${body}$`, "i").test(cell);
    }
    if (op.endsWith("eq")) return cell === v;
    if (op.endsWith("neq")) return cell !== v;
    if (op.endsWith("is")) return v === "null" ? cell === "" : cell === v;
    throw new Error(`operator this cell does not model: ${op}`);
  };
  const result = test(value);
  return op.startsWith("not.") ? !result : result;
}

/** The expression the app actually runs for one arm: wrapped when the source wraps it. */
const expressionFor = (arm: Arm) => (arm.wrapped ? refuseSeniorTitles(arm.raw) : arm.raw);

const found = SITES.map(({ file }) => ({ file, arms: armsIn(file) }));

for (const { file, arms } of found) {
  const expectedFresher = SITES.find((s) => s.file === file)!.fresher.map((s) => s.join("|")).sort();
  const internship = arms.filter((a) => a.raw.startsWith("job_type.eq.internship"));
  const fresher = arms.filter((a) => a.raw.startsWith("title.imatch."));

  check(`${file}: carries one internship arm`, internship.length === 1, `${internship.length}`);
  check(`${file}: the internship arm is the word set it had`, JSON.stringify(internship.map((a) => signature(a.raw))) === JSON.stringify([INTERNSHIP_SET]), JSON.stringify(internship.map((a) => signature(a.raw))));
  check(`${file}: carries the fresher arms it had, as words not substrings`, JSON.stringify(fresher.map((a) => signature(a.raw).join("|")).sort()) === JSON.stringify(expectedFresher), `expected ${expectedFresher.join(" / ")}\n    actual   ${fresher.map((a) => signature(a.raw).join("|")).join(" / ")}`);
  check(`${file}: every fresher arm is wrapped in refuseSeniorTitles()`, fresher.every((a) => a.wrapped), `${fresher.filter((a) => !a.wrapped).length} bare`);
}

// Titles the arms exist for. A narrowing that loses one of these is a different wrong answer.
const INTERNSHIP_YES = ["Coop, Data", "Coop.", "Coop - Summer 2026", "Co-op Analyst", "Coop Student", "Intern, Data", "Data Intern", "Software Engineering Intern", "Summer Internship 2026"];
// Titles the row was filed about. A substring arm serves all of them.
const NOT_INTERNSHIP = ["Cooperation Manager", "Cooperative Bank Officer", "Internal Audit Manager", "International Sales Lead", "Coopervision Account Manager"];
// The second half of the row: a Director under Freshers, however the associate word is spelled.
const NOT_FRESHER = ["Senior Associate Director", "Director of Operations", "VP of Operations", "Head of Talent", "Principal Associate", "Staff Associate Engineer"];

for (const { file, arms } of found) {
  for (const arm of arms.filter((a) => a.raw.startsWith("job_type.eq.internship"))) {
    const expr = expressionFor(arm);
    for (const title of INTERNSHIP_YES) {
      check(`${file}: internships still matches ${JSON.stringify(title)}`, evaluate(expr, { title, job_type: null }), expr);
    }
    for (const title of NOT_INTERNSHIP) {
      check(`${file}: internships does not match ${JSON.stringify(title)}`, !evaluate(expr, { title, job_type: null }), expr);
    }
    check(`${file}: a stored job_type of internship still matches whatever the title says`, evaluate(expr, { title: "Programme", job_type: "internship" }), expr);
  }

  for (const arm of arms.filter((a) => a.raw.startsWith("title.imatch."))) {
    const expr = expressionFor(arm);
    for (const title of NOT_INTERNSHIP) {
      check(`${file}: freshers does not match ${JSON.stringify(title)}`, !evaluate(expr, { title, job_type: null }), expr);
    }
    for (const title of NOT_FRESHER) {
      check(`${file}: freshers does not match ${JSON.stringify(title)}`, !evaluate(expr, { title, job_type: null }), expr);
    }
    const words = signature(arm.raw);
    // The positives the refusal must not take with it. "Associate, Data" and "Associate Engineer" are the pair that
    // makes an over-broad exclusion fail: refusing every associate title would pass every negative above.
    for (const [word, title] of [
      ["junior", "Junior Developer"],
      ["entry", "Entry Level Analyst"],
      ["associate", "Associate Engineer"],
      ["associate", "Associate, Data"],
      ["graduate", "Graduate Analyst"],
      ["fresher", "Fresher Software Engineer"],
      ["intern", "Data Intern"],
      ["internship", "Summer Internship 2026"],
    ] as const) {
      if (!words.includes(word)) continue;
      check(`${file}: freshers still matches ${JSON.stringify(title)} (arm carries "${word}")`, evaluate(expr, { title, job_type: null }), expr);
    }
  }
}

// The scripts that select the same rows outside the app: same word boundary, same refusal, or a backfill picks a
// different set from the one the toggle serves - one filter meaning two things again.
for (const { file, words } of SCRIPTS) {
  const arms = armsIn(file);
  check(`${file}: carries the intern arm at every call site`, arms.length >= 1 && new Set(arms.map((a) => a.raw)).size === 1, `${arms.length}: ${arms.map((a) => a.raw).join(" / ")}`);
  const arm = arms[0];
  if (!arm) continue;
  const expr = expressionFor(arm);
  check(`${file}: the arm is word-bounded`, !/%/.test(arm.raw), arm.raw);
  check(`${file}: the arm is wrapped in refuseSeniorTitles()`, arm.wrapped, arm.raw);
  check(`${file}: the arm keeps the words it had`, JSON.stringify(signature(arm.raw)) === JSON.stringify([...words].sort()), JSON.stringify(signature(arm.raw)));
  for (const title of ["Co-op Analyst", "Data Intern", "Coop, Data"]) {
    check(`${file}: matches ${JSON.stringify(title)}`, evaluate(expr, { title, job_type: null }), expr);
  }
  for (const title of ["Cooperation Manager", "Internal Audit Manager", "Senior Associate Director"]) {
    check(`${file}: does not match ${JSON.stringify(title)}`, !evaluate(expr, { title, job_type: null }), expr);
  }
}

console.log(`\n${checks - failures} passed, ${failures} failed`);
if (failures > 0) process.exit(1);
