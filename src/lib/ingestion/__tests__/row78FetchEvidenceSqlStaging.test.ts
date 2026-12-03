import fs from "node:fs";
import { describe, expect, it } from "vitest";

const APPLY = "docs/proposed/executable/20261201d_job_fetch_evidence.sql";
const PRECHECK = "docs/proposed/row78_fetch_evidence_precheck.READONLY.sql";
const VERIFY = "docs/proposed/row78_fetch_evidence_verify.READONLY.sql";
const read = (f: string) => fs.readFileSync(f, "utf8");
const strip = (s: string) => s.replace(/--[^\n]*/g, "");

describe("row 78 fetch-evidence SQL stays staged, not applied", () => {
  it("is not in supabase/migrations and the apply file says NOT APPLIED", () => {
    const applied = fs.readdirSync("supabase/migrations");
    expect(applied.filter((f) => f.includes("job_fetch_evidence"))).toEqual([]);
    expect(read(APPLY)).toMatch(/NOT APPLIED/);
  });

  it("pre-check and verify are SELECT-only", () => {
    for (const f of [PRECHECK, VERIFY]) {
      const sql = strip(read(f));
      expect(sql).not.toMatch(/\b(insert|update|delete|drop|create|alter|truncate|grant|revoke)\b/i);
    }
  });

  it("the apply step is idempotent, RLS-locked, service-role-only, with a rollback", () => {
    const sql = read(APPLY);
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.job_fetch_evidence/);
    expect(sql).toMatch(/CREATE INDEX IF NOT EXISTS job_fetch_evidence_board_recent_idx/);
    expect(sql).toMatch(/CREATE OR REPLACE FUNCTION public\.record_job_fetch_evidence\(p jsonb\)/);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(sql).toMatch(/REVOKE ALL ON public\.job_fetch_evidence FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.record_job_fetch_evidence\(jsonb\) FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.record_job_fetch_evidence\(jsonb\) TO service_role/);
    expect(sql).toMatch(/DROP TABLE IF EXISTS public\.job_fetch_evidence/);
    // append-only: nobody gets UPDATE or DELETE
    expect(sql).not.toMatch(/GRANT (UPDATE|DELETE)/i);
  });

  it("the function payload keys match the fetch-evidence-v1 TS contract", () => {
    const sql = read(APPLY);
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
