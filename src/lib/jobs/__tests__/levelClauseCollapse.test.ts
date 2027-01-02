// The level clause collapsed into fewer predicates must select exactly the rows it selected before. It runs in CI with
// the rest of the unit suite; the SQL it exercises is PGlite, so nothing here reaches a real database.
//
// The search's mid-level clause sent six `title !~*` conditions and eight `title !~~*` groups, and production measured a
// keyword search at 6.7-14.5 s inside that stack. The collapse is only a fix if the row set is the same, so this cell
// runs the clause main sends today and the clause this branch builds against one real Postgres (PGlite) over a corpus
// of titles written to break each rule, and compares the ids.
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { buildExperienceLevelOrClause } from "../experienceLevels";

// --- the clause as main builds it (verbatim pre-change formula) ------------------------------------------------
const WORD_CHARS = "a-z0-9_";
const LEAD = ["staff", "principal", "lead"];
const SENIOR = ["senior", "sr."];
const ENTRY = ["junior", "entry", "associate", "trainee", "graduate"];
const DIRECTOR = ["director", "vp", "vice president", "head of", "chief"];
const NEGATIVE: Record<string, string[]> = {
  staff: ["staffing"],
  lead: ["pleading", "lead generation", "leads generation", "lead gen"],
  entry: ["data entry", "re-entry", "reentry"],
  principal: ["school", "elementary", "high school", "academy", "education"],
};
const oldArm = (w: string) => {
  const phrases = NEGATIVE[w] ?? [];
  return phrases.length === 0
    ? `title.not.ilike.%${w}%`
    : `or(title.not.ilike.%${w}%,${phrases.map((p) => `title.ilike.%${p}%`).join(",")})`;
};
const oldArmAny = (w: string) => {
  const phrases = NEGATIVE[w] ?? [];
  return phrases.length === 0
    ? `title.ilike.%${w}%`
    : `and(title.ilike.%${w}%,${phrases.map((p) => `title.not.ilike.%${p}%`).join(",")})`;
};
const oldAnyTitle = (words: string[]) => `or(${words.map(oldArmAny).join(",")})`;
const oldNoTitle = (words: string[]) => words.map(oldArm).join(",");
const oldNoDirector = DIRECTOR.map((w) => `title.not.imatch."(^|[^${WORD_CHARS}])${w}([^${WORD_CHARS}]|$)"`).join(",");
const oldNoIntern = `title.not.imatch."(^|[^${WORD_CHARS}])(internship|intern)s?([^${WORD_CHARS}]|$)"`;
const oldNoDirectorOrIntern = `${oldNoIntern},${oldNoDirector}`;
const OLD: Record<string, string> = {
  intern: `or(job_type.eq.internship,and(title.imatch."(^|[^${WORD_CHARS}])(internship|intern)s?([^${WORD_CHARS}]|$)",${oldNoDirector},${oldNoTitle(LEAD)},${oldNoTitle(SENIOR)},${oldNoTitle(ENTRY)}))`,
  director: `and(or(job_type.is.null,job_type.neq.internship),or(${DIRECTOR.map((w) => `title.imatch."(^|[^${WORD_CHARS}])${w}([^${WORD_CHARS}]|$)"`).join(",")}))`,
  lead: `and(or(job_type.is.null,job_type.neq.internship),${oldNoDirector},${oldAnyTitle(LEAD)})`,
  senior: `and(or(job_type.is.null,job_type.neq.internship),${oldNoDirector},${oldNoTitle(LEAD)},or(title.ilike.%senior%,title.ilike.%sr.%))`,
  entry: `and(or(job_type.is.null,job_type.neq.internship),${oldNoDirector},${oldNoTitle(LEAD)},${oldNoTitle(SENIOR)},${oldAnyTitle(ENTRY)})`,
  mid: `and(or(job_type.is.null,job_type.neq.internship),${oldNoDirectorOrIntern},${oldNoTitle(LEAD)},${oldNoTitle(ENTRY)})`,
};

// --- PostgREST logic tree -> SQL, for exactly the forms a level clause emits -----------------------------------
type Node = { and: Node[] } | { or: Node[] } | { col: string; op: string; val: string; not: boolean };
const splitTop = (s: string): string[] => {
  const out: string[] = [];
  let depth = 0;
  let quoted = false;
  let cur = "";
  for (const ch of s) {
    if (ch === '"') quoted = !quoted;
    if (!quoted) {
      if (ch === "(") depth++;
      if (ch === ")") depth--;
      if (ch === "," && depth === 0) {
        out.push(cur);
        cur = "";
        continue;
      }
    }
    cur += ch;
  }
  if (cur) out.push(cur);
  return out;
};
const parse = (t: string): Node => {
  const g = /^(and|or)\(([\s\S]*)\)$/.exec(t);
  if (g) return g[1] === "and" ? { and: splitTop(g[2]).map(parse) } : { or: splitTop(g[2]).map(parse) };
  const m = /^([a-z_]+)\.(not\.)?(eq|neq|ilike|imatch|is)\.([\s\S]*)$/.exec(t);
  if (!m) throw new Error(`unsupported term: ${t}`);
  const val = m[4].startsWith('"') && m[4].endsWith('"') ? m[4].slice(1, -1) : m[4];
  return { col: m[1], op: m[3], val, not: !!m[2] };
};
/** The same tree back as the PostgREST string, so a parse that lost something cannot pass as a translation. */
const unparse = (n: Node): string => {
  if ("and" in n) return `and(${n.and.map(unparse).join(",")})`;
  if ("or" in n) return `or(${n.or.map(unparse).join(",")})`;
  const v = n.op === "imatch" ? `"${n.val}"` : n.val;
  return `${n.col}.${n.not ? "not." : ""}${n.op}.${v}`;
};
const lit = (v: string) => `'${v.replace(/'/g, "''")}'`;
const sql = (n: Node): string => {
  if ("and" in n) return `(${n.and.map(sql).join(" AND ")})`;
  if ("or" in n) return `(${n.or.map(sql).join(" OR ")})`;
  const neg = n.not ? "NOT " : "";
  switch (n.op) {
    case "imatch": return `${neg}(${n.col} ~* ${lit(n.val)})`;
    case "ilike": return `${neg}(${n.col} ILIKE ${lit(n.val)})`;
    case "eq": return `${neg}(${n.col} = ${lit(n.val)})`;
    case "neq": return `${neg}(${n.col} <> ${lit(n.val)})`;
    case "is": return `(${n.col} IS NULL)`;
    default: throw new Error(`unsupported op: ${n.op}`);
  }
};

const TITLES: Array<string | null> = [
  "Software Engineer", "Senior Software Engineer", "Sr. Developer", "Sr Developer", "Junior Data Analyst",
  "Junior", "Entry Level Support", "Associate Recruiter", "Sales Associate", "Trainee Engineer", "Graduate Engineer",
  "Postgraduate Fellow", "Undergraduate Tutor", "Staff Engineer", "Staffing Coordinator", "Staffing and Staff Engineer",
  "Principal Engineer", "School Principal", "Elementary Principal", "High School Principal", "Principal, Academy",
  "Principal Engineer, High Performance Computing", "Lead Platform Engineer", "Team Lead", "Lead Generation Specialist",
  "Leads Generation Manager", "Lead Gen Executive", "Pleading Attorney", "Team Lead, Lead Generation",
  "Director of Engineering", "Associate Director", "Director of Internship Programs", "VP of Sales", "Vice President, Ops",
  "Head of Design", "Chief of Staff", "Chief Staffing Officer", "Édirector of Ops", "Directors Guild", "Director",
  "Software Engineer Intern", "Internship Coordinator", "Interns Wanted", "Senior Intern", "Internal Audit Lead",
  "International Sales", "Internet Services Manager", "Data Entry Clerk", "Re-Entry Specialist", "Reentry Analyst",
  "Nurse", "Staff Nurse", "Staff Writer", "Staff Accountant", "Head Teacher", "VP", "Chief", "Head of", "",
  // Rows that exist to tell a broken fold from a working one: each carries a level's own positive AND a near-miss of a
  // refusal that was folded, so a fold that lost its boundary or its escape moves the row and the comparison can fail.
  "Directors Guild Lead", "Senior Vice Presidents", "Trainee Sr", "Internships Directors Guild", "Internal Auditor",
  "Staffing Lead", "Lead Generation Director", "Graduate Trainee Sr", "Principal Directors Guild", "Interns Associate",
  null,
];
const JOB_TYPES: Array<string | null> = ["full-time", "internship", null, "contract"];

let db: PGlite | null = null;
const withDb = async () => {
  if (db) return db;
  db = new PGlite();
  await db.exec("create table jobs(id int primary key, title text, job_type text);");
  let id = 0;
  for (const title of TITLES) {
    for (const job_type of JOB_TYPES) {
      id++;
      await db.query("insert into jobs(id, title, job_type) values ($1,$2,$3)", [id, title, job_type]);
    }
  }
  return db;
};
const idsFor = async (expr: string): Promise<number[]> => {
  const d = await withDb();
  // Sentinels: the translation understands this clause exactly, and it is the clause we meant to run.
  const tree = parse(expr);
  expect(unparse(tree)).toBe(expr);
  const rows = await d.query<{ id: number }>(`select id from jobs where ${sql(tree)} order by id`);
  return rows.rows.map((r) => r.id);
};
/** The top-level title conditions a row is tested against, which is what the database evaluates per row. */
const titleConjuncts = (expr: string): number => {
  const tree = parse(expr);
  const tops = "and" in tree ? tree.and : "or" in tree ? tree.or : [tree];
  const touchesTitle = (n: Node): boolean => ("and" in n ? n.and.some(touchesTitle) : "or" in n ? n.or.some(touchesTitle) : n.col === "title");
  return tops.filter(touchesTitle).length;
};

describe("the level clause, collapsed", () => {
  for (const level of ["mid", "senior", "lead", "entry", "director", "intern"]) {
    it(`${level}: selects exactly the rows main selects`, async () => {
      const next = buildExperienceLevelOrClause(level)!;
      expect(next, level).toBeTruthy();
      const before = await idsFor(OLD[level]);
      const after = await idsFor(next);
      expect(after).toEqual(before);
      // A corpus that matched nothing would make the comparison empty and green.
      expect(before.length).toBeGreaterThan(0);
    }, 30000);
  }

  it("can tell a broken fold from a working one, at every level", async () => {
    // The proof of equivalence is only as good as the corpus: a comparison over rows no fold can move is green whatever
    // the clause says. Each break below is the mistake a fold could make - a whole-word refusal read as a substring, and
    // an escaped dot read as a wildcard - and the corpus has to contain a row that moves for the level to be covered.
    const broken = (expr: string, kind: "boundary" | "escape") =>
      kind === "boundary"
        ? expr.replaceAll("(^|[^a-z0-9_])", "(").replaceAll("([^a-z0-9_]|$)", ")")
        : expr.replaceAll("sr\\.", "sr");
    for (const level of ["mid", "senior", "lead", "entry", "intern"]) {
      const next = buildExperienceLevelOrClause(level)!;
      const sound = await idsFor(next);
      const moved = [];
      for (const kind of ["boundary", "escape"] as const) {
        const variant = broken(next, kind);
        if (variant === next) continue;
        const ids = await idsFor(variant);
        if (ids.join(",") !== sound.join(",")) moved.push(kind);
      }
      expect(moved, `${level} has no row that a broken fold moves`).not.toEqual([]);
    }
  }, 30000);

  it("sends fewer predicates for the clause the measured search ran", () => {
    const next = buildExperienceLevelOrClause("mid")!;
    // The measured statement carried six title !~* conditions and eight title !~~* groups for this clause.
    // The database evaluates every top-level condition on every row it scans, so that is the number that matters:
    // the measured statement carried 14 title conditions (six `!~*` and eight `!~~*` groups) for this clause.
    expect(titleConjuncts(OLD.mid)).toBe(14);
    expect(titleConjuncts(next)).toBe(6);
    // Named, so a later edit that quietly restores the stack is caught: one whole-word refusal, one substring
    // refusal, and the four keyword groups that carry an exception.
    expect(next.match(/title\.not\.imatch/g)?.length).toBe(2);
  });
});
