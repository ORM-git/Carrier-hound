import { readFileSync } from "node:fs";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import * as mod from "../searchRankingEvidence";
import { compareOrderings, DECLARED_SHAPE, orderingSql, SEARCH_RANKING_MATRIX, type OrderingKind } from "../searchRankingEvidence";

const root = join(__dirname, "../../../..");
const migration = readFileSync(join(root, DECLARED_SHAPE.migration), "utf8");
const doc = readFileSync(join(root, "docs/proposed/search_ranking_schema.md"), "utf8");
// The DDL is applied verbatim from the migration text, so the local shape is the declared one.
const COLUMN_DDL = migration.match(/ALTER TABLE public\.jobs\s+ADD COLUMN IF NOT EXISTS search_vector[\s\S]*?STORED;/)![0];
const INDEX_DDL = migration.match(/CREATE INDEX IF NOT EXISTS jobs_search_vector_idx[\s\S]*?;/)![0];

const FIXTURES = [
  ["j1", "Senior React Developer", "Acme", "Berlin", "engineering", "Build UIs.", "2026-11-01"],
  ["j2", "Frontend Engineer", "Bolt", "Remote", "engineering", "We need a react developer with TypeScript.", "2026-11-30"],
  ["j3", "React Native Developers", "Cove", "London", "engineering", "Mobile apps.", "2026-11-20"],
  ["j4", "Developer Advocate", "Reactor Labs", "Paris", "devrel", "Talks and docs.", "2026-11-25"],
  ["j5", "React Development Lead", "Dune", "Remote", "engineering", "Lead a team.", "2026-11-10"],
  ["j6", "Data Analyst", "Echo", "Remote", "data", "SQL dashboards.", "2026-12-01"],
];
const titles = Object.fromEntries(FIXTURES.map((f) => [f[0], f[1]]));

let db: PGlite;
const run = async (kind: OrderingKind, q = "react developer") => {
  const s = orderingSql(kind, q);
  return (await db.query<{ id: string }>(s.text, s.params)).rows.map((r) => r.id);
};

beforeAll(async () => {
  db = await PGlite.create(); // in-memory, throwaway
  await db.exec("CREATE TABLE public.jobs (id text PRIMARY KEY, title text, company text, location text, category text, description text, posted_at timestamptz, is_active boolean, status text);");
  await db.exec(COLUMN_DDL);
  await db.exec(INDEX_DDL);
  for (const f of FIXTURES) await db.query("INSERT INTO public.jobs VALUES ($1,$2,$3,$4,$5,$6,$7,true,'active')", f);
}, 60_000);
afterAll(async () => db?.close());

describe("row 63 migration shape on the local test schema", () => {
  it("the declared shape matches the migration text", () => {
    expect(COLUMN_DDL).toContain(`to_tsvector('${DECLARED_SHAPE.config}', coalesce(title, '')), 'A'`);
    expect(COLUMN_DDL).toContain("coalesce(company, '')), 'B'");
    expect(COLUMN_DDL).toContain("coalesce(description, '')), 'C'");
    expect(INDEX_DDL).toMatch(/USING GIN \(search_vector\)/);
  });
  it("doc and matrix say the prod shape (plain column + trigger) differs and is unverified", () => {
    expect(doc).toMatch(/prod shape is different and NOT verified/);
    expect(doc).toContain("trg_jobs_search_vector_update");
    expect(doc).toMatch(/plain `tsvector` column, not generated/);
    expect(SEARCH_RANKING_MATRIX[0].ownerGates.join(" ")).toMatch(/prod shape differs and is unverified[\s\S]*trg_jobs_search_vector_update/);
  });
  it("the local schema has the generated tsvector column and GIN index (old 20261001 shape)", async () => {
    const col = (await db.query<{ type: string; attgenerated: string }>(
      "SELECT format_type(atttypid, atttypmod) AS type, attgenerated FROM pg_attribute WHERE attrelid = 'public.jobs'::regclass AND attname = 'search_vector'")).rows;
    expect(col).toEqual([{ type: DECLARED_SHAPE.type, attgenerated: "s" }]);
    const idx = (await db.query<{ amname: string; def: string }>(
      "SELECT am.amname, pg_get_indexdef(c.oid) AS def FROM pg_class c JOIN pg_am am ON am.oid = c.relam WHERE c.relname = $1", [DECLARED_SHAPE.index.name])).rows;
    expect(idx).toHaveLength(1);
    expect(idx[0].amname).toBe(DECLARED_SHAPE.index.method);
    expect(idx[0].def).toMatch(/USING gin \(search_vector\)/);
  });
});

describe("row 64 orderings on the local test database", () => {
  it("produces the fixture-documented orderings", async () => {
    expect(await run("legacy_ilike_recency")).toEqual(["j2", "j4", "j3", "j1"]);
    expect(await run("route_fts_or_ilike_recency")).toEqual(["j2", "j4", "j3", "j5", "j1"]);
    // j1/j5 tie on ts_rank (both title A matches) -> posted_at DESC puts j5 first; j4 matches only via ILIKE 'Reactor'
    expect(await run("ts_rank")).toEqual(["j5", "j1", "j3", "j2", "j4"]);
  });
  it("every difference names the moved rows with both positions and titles", async () => {
    const c = compareOrderings({ name: "route", ids: await run("route_fts_or_ilike_recency") }, { name: "ts_rank", ids: await run("ts_rank") }, titles);
    expect(c.state).toBe("differs");
    expect(c.moved).toEqual([
      { id: "j2", title: "Frontend Engineer", route: 1, ts_rank: 4 },
      { id: "j4", title: "Developer Advocate", route: 2, ts_rank: 5 },
      { id: "j5", title: "React Development Lead", route: 4, ts_rank: 1 },
      { id: "j1", title: "Senior React Developer", route: 5, ts_rank: 2 },
    ]);
    const m = compareOrderings({ name: "legacy", ids: await run("legacy_ilike_recency") }, { name: "route", ids: await run("route_fts_or_ilike_recency") }, titles);
    expect(m.only_in_route).toEqual([{ id: "j5", title: "React Development Lead", legacy: null, route: 4 }]);
    expect(compareOrderings({ name: "a", ids: ["x"] }, { name: "b", ids: ["x"] }, {}).state).toBe("identical");
  });
  it("single-word query follows the same split as ftsOrClause", async () => {
    // observed on the local DB: one bound ILIKE param for a single word, j6 excluded, j4 last via 'Reactor'
    expect(orderingSql("route_fts_or_ilike_recency", "react").params).toEqual(["react", "%react%"]);
    expect(await run("ts_rank", "react")).toEqual(["j3", "j5", "j1", "j2", "j4"]);
  });
});

describe("relevance honesty and negative controls", () => {
  const QUALITY = /\b(better|worse|improve[sd]?|improvement|more relevant|less relevant|quality|accura(te|cy)|superior|optimal)\b/i;
  it("ordering outputs carry the difference label and no quality word outside the fixed reason", async () => {
    const c = compareOrderings({ name: "route", ids: await run("route_fts_or_ilike_recency") }, { name: "ts_rank", ids: await run("ts_rank") }, titles);
    expect(c.label).toBe("ordering_difference_only");
    expect(c.reason).toMatch(/not relevance judgments/);
    const { reason: _reason, ...rest } = c;
    expect(JSON.stringify(rest)).not.toMatch(QUALITY);
  });
  it("matrix names owner gates for 63 and 64 and closes neither", () => {
    const [r63, r64] = SEARCH_RANKING_MATRIX;
    expect(r63.ownerGates.join(" ")).toMatch(/owner-run read-only EXPLAIN on prod/);
    expect(r64.ownerGates.join(" ")).toMatch(/route switch[\s\S]*judged relevance/);
    for (const m of SEARCH_RANKING_MATRIX) {
      expect(["Partial", "Blocked"]).toContain(m.closeout);
      expect(m.claim).toBe("local_only");
    }
  });
  it("the module never connects anywhere and exposes no executor", () => {
    const src = readFileSync(join(__dirname, "../searchRankingEvidence.ts"), "utf8");
    expect(src).not.toMatch(/^import .*(pglite|supabase|pg["'])|createClient|process\.env|fetch\(/im);
    expect(Object.values(mod).filter((v) => typeof v === "function").map((f) => (f as { name: string }).name).sort()).toEqual(["compareOrderings", "orderingSql"]);
  });
});

describe("staged EXPLAIN (owner-run)", () => {
  const block = doc.match(/<!-- STAGED-EXPLAIN:BEGIN -->\s*```sql\n([\s\S]*?)```\s*<!-- STAGED-EXPLAIN:END -->/)?.[1] ?? "";
  it("is the only plan-usage artifact added here and is marked owner-run, read-only", () => {
    expect(doc.match(/STAGED-EXPLAIN:BEGIN/g)).toHaveLength(1);
    expect(block).toMatch(/^-- OWNER-RUN, READ-ONLY/);
    expect(block).not.toMatch(/\b(INSERT|UPDATE|DELETE|ALTER|CREATE|DROP|TRUNCATE|GRANT|REINDEX|VACUUM)\b/i);
    expect(readFileSync(join(__dirname, "../searchRankingEvidence.ts"), "utf8")).not.toMatch(/EXPLAIN\s*\(|EXPLAIN\s+SELECT/i);
  });
  it("parses and runs on the local test database only; a local plan is not prod evidence", async () => {
    await db.exec("SET enable_seqscan = off"); // tiny local table: force the planner to show whether the index CAN serve the predicate
    const plans: string[] = [];
    for (const stmt of block.replace(/--.*$/gm, "").split(";").map((s) => s.trim()).filter(Boolean)) {
      const rows = (await db.query<Record<string, unknown>>(stmt)).rows;
      if (/^EXPLAIN/i.test(stmt)) plans.push(rows.map((r) => String(Object.values(r)[0])).join("\n"));
    }
    expect(plans).toHaveLength(2);
    expect(plans[0]).toMatch(/Bitmap Index Scan on jobs_search_vector_idx/);
    expect(SEARCH_RANKING_MATRIX[0].claim).toBe("local_only");
  });
});
