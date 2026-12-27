/**
 * Row 78 fetch-evidence SQL: applied, and the proposal says so.
 *
 * Until 22 Dec 2026 this suite asserted the opposite - that no job_fetch_evidence migration existed and the
 * proposal still said NOT APPLIED - because the table was staged while the owner decided. The owner applied it:
 * the table is live with 14 columns, 10 CHECK constraints, the board-recent index, RLS on with no policies and
 * the service-role-only RPC. supabase/migrations/20261222a_job_fetch_evidence.sql now records that shape, so a
 * guard demanding the table stay unrecorded would be asserting something false. The cells below assert the
 * applied state instead: the migration exists and is idempotent, the proposal is marked APPLIED and points at
 * it, the two copies define the same table, and the guarantees (RLS, service-role only, append-only, rollback)
 * survive in the applied file.
 */
import fs from "node:fs";
import { describe, expect, it } from "vitest";

const APPLY = "docs/proposed/executable/20261201d_job_fetch_evidence.sql";
const MIGRATION = "supabase/migrations/20261222a_job_fetch_evidence.sql";
const PRECHECK = "docs/proposed/row78_fetch_evidence_precheck.READONLY.sql";
const VERIFY = "docs/proposed/row78_fetch_evidence_verify.READONLY.sql";
const read = (f: string) => fs.readFileSync(f, "utf8");
const strip = (s: string) => s.replace(/--[^\n]*/g, "");

describe("row 78 fetch-evidence SQL is applied, and recorded", () => {
  it("has exactly one migration creating the table, and it is 20261222a", () => {
    const applied = fs.readdirSync("supabase/migrations").filter((f) => f.includes("job_fetch_evidence"));
    expect(applied).toEqual(["20261222a_job_fetch_evidence.sql"]);
    expect(fs.existsSync(MIGRATION)).toBe(true);
  });

  it("the proposal file says APPLIED and points at the migration", () => {
    const sql = read(APPLY);
    const header = sql.split("\n").slice(0, 4).join("\n");
    // The header must claim APPLIED. Elsewhere the file legitimately names a DIFFERENT migration as NOT APPLIED
    // (20261116b), so the assertion is on the header, not on the whole file.
    expect(header).toMatch(/APPLIED/);
    expect(header).not.toMatch(/NOT APPLIED/);
    expect(sql).toContain("supabase/migrations/20261222a_job_fetch_evidence.sql");
  });

  it("pre-check and verify are SELECT-only", () => {
    for (const f of [PRECHECK, VERIFY]) {
      const sql = strip(read(f));
      expect(sql).not.toMatch(/\b(insert|update|delete|drop|create|alter|truncate|grant|revoke)\b/i);
    }
  });

  it("the migration is idempotent, RLS-locked, service-role-only, with a rollback", () => {
    const sql = read(MIGRATION);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.job_fetch_evidence/);
    expect(sql).toMatch(/CREATE INDEX IF NOT EXISTS job_fetch_evidence_board_recent_idx/);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.record_job_fetch_evidence\(p jsonb\)/);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(sql).toMatch(/REVOKE ALL ON public\.job_fetch_evidence FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/REVOKE EXECUTE ON FUNCTION public\.record_job_fetch_evidence\(jsonb\) FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.record_job_fetch_evidence\(jsonb\) TO service_role/);
    expect(sql).toMatch(/DROP TABLE IF EXISTS public\.job_fetch_evidence/);
    // append-only: nobody gets UPDATE or DELETE
    expect(sql).not.toMatch(/GRANT (UPDATE|DELETE)/i);
  });

  it("the proposal and the migration define the same table columns", () => {
    const columns = (sql: string) =>
      [...strip(sql).matchAll(/^\s{2}([a-z_]+)\s+[a-z]/gm)].map((m) => m[1]).join(",");
    expect(columns(read(MIGRATION))).toBe(columns(read(APPLY)));
  });

  it("the function payload keys match the fetch-evidence-v1 TS contract", () => {
    const sql = read(MIGRATION);
    for (const key of ["schemaMappingVersion", "startedAt", "finishedAt", "reportedTotal", "mappedJobs"]) {
      expect(sql).toContain(`p->>'${key}'`);
    }
    expect(sql).toContain("p->'pages'");
    expect(sql).toContain("p->'completeness'->>'complete'");
    expect(sql).toContain("p->'completeness'->>'reason'");
    const contract = fs.readFileSync("src/lib/ingestion/fetchEvidence.ts", "utf8");
    for (const key of ["schemaMappingVersion", "startedAt", "finishedAt", "reportedTotal", "mappedJobs", "completeness"]) {
      expect(contract).toContain(key);
    }
  });
});
