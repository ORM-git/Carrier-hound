/**
 * The admin reads must run against the column set production actually has.
 *
 * Two live 500s came from code that selected columns which exist only in this repository: companies.last_failure_at
 * (in supabase/schema.sql, in no applied migration) and saved_jobs.job_posting_id / notes / updated_at (from
 * 20261116b, never applied). A mock that returns `undefined` for an unknown column hides that class of bug, so the
 * fake here behaves like PostgREST: naming a column the table does not have is an error (PGRST204), not a blank
 * field. Both reads are then asserted to work against the production column set.
 */
import { describe, expect, it } from "vitest";
import { getUserDetail } from "../userDetail";
import { COMPANY_COLUMNS_UNAVAILABLE, listCompanies } from "../adminOps";

/** Column sets as production has them, from the 11 Dec schema audit. */
const PRODUCTION_COLUMNS: Record<string, string[]> = {
  companies: ["id", "name", "slug", "ats_type", "careers_url", "country_code", "enabled", "failure_count", "last_success_at", "last_job_count"],
  saved_jobs: ["id", "user_id", "job_id", "created_at", "deleted_at"],
};

type Call = { table: string; cols: string[]; ops: string[] };

/**
 * PostgREST-shaped fake. `extraMissing` models drift in the other direction: a column this test's production set
 * has, but the database under test does not.
 */
function fakePostgrest(rows: Record<string, any[]>, extraMissing: Record<string, string[]> = {}) {
  const calls: Call[] = [];
  const client = {
    auth: { admin: { getUserById: async () => ({ data: { user: { id: "u1", email: "a@b.c" } }, error: null }) } },
    from(table: string) {
      return {
        select(cols: string) {
          const call: Call = { table, cols: cols.split(",").map((c) => c.trim()), ops: [] };
          calls.push(call);
          const known = PRODUCTION_COLUMNS[table];
          const missing = extraMissing[table] ?? [];
          const unknown = known ? call.cols.filter((c) => !known.includes(c) || missing.includes(c)) : [];
          const result = unknown.length
            ? { data: null, error: { code: "PGRST204", message: `Could not find the '${unknown[0]}' column of '${table}' in the schema cache` } }
            : { data: rows[table] ?? [], error: null };
          const chain: any = {
            eq(_c: string, _v: any) { call.ops.push("eq"); return chain; },
            in(_c: string, _v: any) { call.ops.push("in"); return chain; },
            is(_c: string, _v: any) { call.ops.push("is"); return chain; },
            or(_f: string) { call.ops.push("or"); return chain; },
            order(_c: string, _o?: any) { call.ops.push("order"); return chain; },
            limit(_n: number) { call.ops.push("limit"); return chain; },
            then(res: any, rej: any) { return Promise.resolve(result).then(res, rej); },
          };
          return chain;
        },
      };
    },
  };
  return { client, calls };
}

describe("company list", () => {
  it("returns rows against the production column set instead of failing the page", async () => {
    const { client, calls } = fakePostgrest({ companies: [{ id: "c1", name: "Acme", failure_count: 0 }] });
    const out = await listCompanies(client, { limit: 10 });
    expect(out.rows).toHaveLength(1);
    expect(calls[0].table).toBe("companies");
  });

  it("never asks for last_failure_at, which production does not have", async () => {
    const { client, calls } = fakePostgrest({ companies: [] });
    const out = await listCompanies(client, {});
    expect(calls[0].cols).not.toContain("last_failure_at");
    expect(out.unavailableColumns).toContain("last_failure_at");
    expect(COMPANY_COLUMNS_UNAVAILABLE).toContain("last_failure_at");
  });

  it("costs a drifted column, not the page: an unknown column is dropped and reported", async () => {
    const { client } = fakePostgrest({ companies: [{ id: "c1" }] }, { companies: ["last_job_count"] });
    const out = await listCompanies(client, {});
    expect(out.rows).toHaveLength(1);
    expect(out.unavailableColumns).toEqual(expect.arrayContaining(["last_job_count", "last_failure_at"]));
  });
});

describe("user record", () => {
  it("reads saved_jobs with the production columns only, and says which fields are absent", async () => {
    const { client, calls } = fakePostgrest({ saved_jobs: [{ id: "s1", user_id: "u1", job_id: "j1", created_at: "2026-12-01T00:00:00Z", deleted_at: null }] });
    const detail = await getUserDetail("u1", client);
    const saved = detail.sections.savedJobs;
    expect(saved.status).toBe("ok");
    expect(saved.count).toBe(1);
    expect(saved.unavailableColumns).toEqual(["job_posting_id", "notes", "updated_at"]);
    const savedCall = calls.find((c) => c.table === "saved_jobs")!;
    for (const absent of ["job_posting_id", "notes", "updated_at"]) expect(savedCall.cols).not.toContain(absent);
    // one request: the section does not rediscover the drift column by column
    expect(calls.filter((c) => c.table === "saved_jobs")).toHaveLength(1);
  });

  it("still drops and reports a column that only the repository schema has", async () => {
    const { client } = fakePostgrest({ saved_jobs: [] }, { saved_jobs: ["deleted_at"] });
    const detail = await getUserDetail("u1", client);
    const saved = detail.sections.savedJobs;
    expect(saved.status).toBe("ok");
    expect(saved.unavailableColumns).toEqual(expect.arrayContaining(["deleted_at", "notes"]));
  });
});
