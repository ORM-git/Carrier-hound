// #2128 replaced 53 leading-wildcard ILIKE arms in buildRelevancePrefilter with one `imatch` alternation
// (10,098 ms -> 211 ms on production). The equivalence of the two forms was measured once on production and
// written into a PR body and a code comment; nothing re-ran it, so a later change to the predicate could
// silently change which rows the feed selects. This executes both forms against a real Postgres (PGlite) and
// compares id sets, including the two cases the prose leans on: a regex metacharacter in a role, and a
// non-ASCII role where `~*` and ILIKE could fold case differently.
import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { PGlite } from "@electric-sql/pglite";
import { buildRelevancePrefilter } from "../recommendations";

vi.setConfig({ testTimeout: 30000 });

const ROWS: Array<{ id: string; title: string; category: string }> = [
  // ASCII, both cases
  { id: "11111111-1111-4111-8111-111111111111", title: "Senior Backend Engineer", category: "engineering" },
  { id: "11111111-1111-4111-8111-111111111112", title: "backend engineer", category: "engineering" },
  { id: "11111111-1111-4111-8111-111111111113", title: "BACKEND ENGINEER II", category: "engineering" },
  // a substring hit in the middle of a word, which a leading-wildcard match must still find
  { id: "11111111-1111-4111-8111-111111111114", title: "Platform Engineering Lead", category: "engineering" },
  // regex metacharacters: the case the production note rests on
  { id: "11111111-1111-4111-8111-111111111115", title: "C++ Developer", category: "engineering" },
  { id: "11111111-1111-4111-8111-111111111116", title: "C Developer", category: "engineering" },
  { id: "11111111-1111-4111-8111-111111111117", title: "Node.js Engineer", category: "engineering" },
  { id: "11111111-1111-4111-8111-111111111118", title: "Engineer (Remote)", category: "engineering" },
  // non-ASCII case folding
  { id: "11111111-1111-4111-8111-111111111119", title: "Développeur Backend", category: "engineering" },
  { id: "11111111-1111-4111-8111-11111111111a", title: "DÉVELOPPEUR BACKEND", category: "engineering" },
  { id: "11111111-1111-4111-8111-11111111111b", title: "Ingénieur logiciel", category: "engineering" },
  // rows that must match neither form
  { id: "11111111-1111-4111-8111-11111111111c", title: "Account Executive", category: "sales" },
  { id: "11111111-1111-4111-8111-11111111111d", title: "Registered Nurse", category: "healthcare" },
];

let db: PGlite;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create table public.jobs (id uuid primary key, title text not null, category text not null);
  `);
  for (const r of ROWS) {
    await db.query("insert into public.jobs (id, title, category) values ($1,$2,$3)", [r.id, r.title, r.category]);
  }
});
afterAll(async () => {
  await db.close();
});

/** The `imatch` pattern out of the clause the function actually produced - not a copy of its escaping. */
function imatchPattern(orClause: string): string | null {
  const m = /(?:^|,)title\.imatch\."\((.*)\)"/.exec(orClause);
  return m ? m[1] : null;
}

/** The pre-#2128 predicate: one leading-wildcard ILIKE arm per term, over the same terms the function returns. */
async function ilikeIds(terms: string[]): Promise<string[]> {
  if (terms.length === 0) return [];
  const arms = terms.map((_, i) => `title ILIKE '%' || $${i + 1} || '%'`).join(" OR ");
  const res = await db.query<{ id: string }>(`select id from public.jobs where ${arms} order by id`, terms);
  return res.rows.map((r) => r.id);
}

async function imatchIds(pattern: string): Promise<string[]> {
  const res = await db.query<{ id: string }>("select id from public.jobs where title ~* $1 order by id", [pattern]);
  return res.rows.map((r) => r.id);
}

const answersFor = (roles: string[], skills: string[] = []) =>
  ({ roles, skills, fields: ["engineering"], experience: "5+", locations: [], remotePreference: "any" }) as any;

describe("buildRelevancePrefilter: the imatch clause selects the same rows as the ILIKE arms it replaced", () => {
  const cases: Array<{ name: string; roles: string[]; skills?: string[] }> = [
    { name: "plain ASCII role", roles: ["Backend Engineer"] },
    { name: "regex metacharacters in a role", roles: ["C++ Developer"] },
    { name: "several metacharacters at once", roles: ["Node.js Engineer", "Engineer (Remote)"] },
    { name: "non-ASCII role", roles: ["Développeur Backend"] },
    { name: "non-ASCII role and skill", roles: ["Ingénieur logiciel"], skills: ["Développement"] },
  ];

  for (const c of cases) {
    it(`matches the same id set: ${c.name}`, async () => {
      const built = buildRelevancePrefilter(answersFor(c.roles, c.skills));
      expect(built, "the prefilter must be built for a profile with a role").not.toBeNull();
      const pattern = imatchPattern(built!.orClause);
      expect(pattern, `no imatch pattern in the clause: ${built!.orClause}`).not.toBeNull();

      const before = await ilikeIds(built!.terms);
      const after = await imatchIds(pattern!);
      // Sets, not order: the two predicates are allowed to return rows in different order, but not different rows.
      expect([...new Set(after)].sort()).toEqual([...new Set(before)].sort());
    });
  }

  it("both forms find the metacharacter row and neither admits the row without it", async () => {
    const built = buildRelevancePrefilter(answersFor(["C++ Developer"]))!;
    // Only the c++ terms: the full term list also carries "developer", which matches the C Developer row on its own
    // and would make this assertion say nothing about the metacharacter.
    const cppTerms = built.terms.filter((t) => t.includes("c++"));
    expect(cppTerms.length, "the role produced a c++ term").toBeGreaterThan(0);
    const pattern = cppTerms.map((t) => t.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|");
    const before = new Set(await ilikeIds(cppTerms));
    const after = new Set(await imatchIds(pattern));
    const cpp = "11111111-1111-4111-8111-111111111115";
    const cOnly = "11111111-1111-4111-8111-111111111116";
    expect(before.has(cpp), "the ILIKE form finds 'C++ Developer'").toBe(true);
    expect(after.has(cpp), "the imatch form finds 'C++ Developer'").toBe(true);
    expect(before.has(cOnly), "the ILIKE form does not match 'C Developer' on a c++ term").toBe(false);
    expect(after.has(cOnly), "the imatch form does not match 'C Developer' on a c++ term").toBe(false);
  });

  it("non-ASCII case folding agrees between ~* and ILIKE", async () => {
    const built = buildRelevancePrefilter(answersFor(["Développeur Backend"]))!;
    const pattern = imatchPattern(built.orClause)!;
    const lower = "11111111-1111-4111-8111-111111111119";
    const upper = "11111111-1111-4111-8111-11111111111a";
    const before = new Set(await ilikeIds(built.terms));
    const after = new Set(await imatchIds(pattern));
    // Whatever the collation does with É/é, the two predicates must agree about it. A disagreement here is the
    // silent-halving failure the `imatch` choice was meant to avoid, one alphabet over.
    expect(after.has(lower)).toBe(before.has(lower));
    expect(after.has(upper)).toBe(before.has(upper));
  });
});
