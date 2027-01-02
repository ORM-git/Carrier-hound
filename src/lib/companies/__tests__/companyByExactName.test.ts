// Row 190: a job from a feed or a careers page gets the company that has exactly its name, and no other.
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { resolveCompaniesByExactName } from "../companyByExactName";
import { run, undo } from "../../../../scripts/backfill-job-company-id";

type Row = Record<string, any>;

/** The few PostgREST calls the code makes. An ilike pattern is read as Postgres reads it, so a missing escape shows. */
function fakeDb(tables: Record<string, Row[]>, failOn?: string) {
  const reads: string[] = [];
  const from = (table: string) => {
    const tests: Array<(r: Row) => boolean> = [];
    let set: Row | null = null;
    let max = Infinity;
    const q: any = {
      select: () => q,
      update: (values: Row) => ((set = values), q),
      eq: (c: string, v: unknown) => (tests.push((r) => r[c] === v), q),
      is: (c: string, v: unknown) => (tests.push((r) => (r[c] ?? null) === v), q),
      gt: (c: string, v: string) => (tests.push((r) => r[c] > v), q),
      in: (c: string, v: unknown[]) => (tests.push((r) => v.includes(r[c])), q),
      or: (expr: string) => {
        const patterns = [...expr.matchAll(/name\.ilike\."((?:[^"\\]|\\.)*)"/g)].map((m) => {
          const like = m[1].replace(/\\(.)/g, "$1");
          const source = like.replace(/\\(.)|[%_*]|[.+?^${}()|[\]]/g, (t, escaped) =>
            escaped ? escaped.replace(/[.*+?^${}()|[\]\\]/g, "\\$&") : t === "_" ? "." : t === "%" || t === "*" ? ".*" : `\\${t}`);
          return new RegExp(`^${source}$`, "i");
        });
        tests.push((r) => patterns.some((p) => p.test(r.name)));
        return q;
      },
      order: () => q,
      limit: (n: number) => ((max = n), q),
      then: (ok: any, no: any) => {
        if (!set) reads.push(table);
        if (table === failOn) return Promise.resolve({ data: null, error: { message: "statement timeout" } }).then(ok, no);
        const hits = (tables[table] ?? []).filter((r) => tests.every((t) => t(r))).sort((a, b) => (a.id < b.id ? -1 : 1)).slice(0, max);
        if (set) for (const r of hits) Object.assign(r, set);
        return Promise.resolve({ data: hits.map((r) => ({ ...r })), error: null }).then(ok, no);
      },
    };
    return q;
  };
  return { client: { from }, reads };
}

const COMPANIES = [
  { id: "c1", name: "Acme" }, { id: "c2", name: "Dup" }, { id: "c3", name: "DUP" }, { id: "c4", name: "Foo Bar Inc" },
  { id: "c5", name: 'A "B", C' }, { id: "c6", name: "100%" }, { id: "c7", name: "100 Degrees" },
];
const ask = async (names: string[], companies: Row[] = COMPANIES) => {
  const known = new Map<string, string | null>();
  const error = await resolveCompaniesByExactName(fakeDb({ companies }).client, names, known);
  return { error, known: Object.fromEntries(known) };
};

describe("resolveCompaniesByExactName", () => {
  it("finds the one company with the name, whatever the case and the outer spaces", async () => {
    expect((await ask([" ACME "])).known).toEqual({ acme: "c1" });
  });

  it("gives no company when two have the name, or when only a part of it fits", async () => {
    expect((await ask(["dup", "Foo Bar", "Nobody"])).known).toEqual({ dup: null, "foo bar": null, nobody: null });
  });

  it("reads quotes, commas and wildcards in a name as plain text", async () => {
    expect((await ask(['A "B", C', "100%", "Ac_e", "Ac*"])).known).toEqual({ 'a "b", c': "c5", "100%": "c6", ac_e: null, "ac*": null });
  });

  it("does not store an answer for a name it could not read", async () => {
    const known = new Map<string, string | null>();
    expect(await resolveCompaniesByExactName(fakeDb({ companies: COMPANIES }, "companies").client, ["Acme"], known)).toBe("statement timeout");
    expect(known.size).toBe(0);
  });

  it("asks once for a name it knows, and not at all for an empty one", async () => {
    const db = fakeDb({ companies: COMPANIES });
    const known = new Map<string, string | null>();
    await resolveCompaniesByExactName(db.client, ["Acme", "acme", "", null], known);
    await resolveCompaniesByExactName(db.client, ["ACME"], known);
    expect(db.reads).toEqual(["companies"]);
  });
});

describe("the ingest uses the same rule", () => {
  it("looks a name up only for a source that is not an employer board", () => {
    const source = fs.readFileSync(path.join(process.cwd(), "scripts/ingest.ts"), "utf8");
    expect(source).toMatch(/else if \(hasCompaniesTable\) \{[\s\S]{0,400}?resolveCompaniesByExactName\(supabase, validJobs\.map/);
    expect(source).toContain("companyId ?? (isAts ? null : companyIdByName.get(companyNameKey(j.company)) ?? null)");
  });
});

describe("backfill-job-company-id", () => {
  const job = (id: string, company: string | null, more: Row = {}) => ({ id, company, source: "htmllist", company_id: null, is_active: true, status: "active", ...more });
  let jobs: Row[];
  let log: string;
  beforeEach(() => {
    jobs = [job("a", "Acme"), job("b", "acme "), job("c", "Dup"), job("d", null), job("e", "Nobody"),
      job("f", "Acme", { company_id: "c9" }), job("g", "Acme", { is_active: false, status: "expired" })];
    log = path.join(fs.mkdtempSync(path.join(os.tmpdir(), "row190-")), "log.jsonl");
  });
  afterEach(() => fs.rmSync(path.dirname(log), { recursive: true, force: true }));
  const db = () => fakeDb({ jobs, companies: COMPANIES }).client;
  const ids = () => jobs.map((j) => j.company_id);

  it("counts and writes nothing without --apply", async () => {
    const before = ids();
    const result = await run(db());
    expect(result).toMatchObject({ written: 0, total: { "without company": 5, fill: 2, "no single match": 2, "no name": 1 }, fillBySource: { htmllist: 2 } });
    expect(ids()).toEqual(before);
  });

  it("fills only live, empty rows with a single match, and --undo puts them back", async () => {
    expect((await run(db(), { apply: true, log })).written).toBe(2);
    expect(ids()).toEqual(["c1", "c1", null, null, null, "c9", null]);
    expect(await undo(db(), log)).toEqual({ written: 2 });
    expect(ids()).toEqual([null, null, null, null, null, "c9", null]);
  });

  it("stops at the limit and refuses to write without a log", async () => {
    expect((await run(db(), { apply: true, log, limit: 1 })).written).toBe(1);
    expect(ids().filter((id) => id === "c1")).toHaveLength(1);
    await expect(run(db(), { apply: true })).rejects.toThrow("--log");
  });
});
