import fs from "node:fs";
import { describe, expect, it } from "vitest";

const SQL = "docs/proposed/executable/20261201f_job_lifecycle_events.sql";

describe("row 35 lifecycle events SQL stays staged, not applied", () => {
  it("is not in supabase/migrations and says NOT APPLIED", () => {
    // Pinned to the exact staged filename, not to any name containing "lifecycle": a substring
    // filter over the whole directory cannot tell this file from a different lifecycle migration
    // that is legitimately applied (20261228e_jobs_lifecycle_audit.sql alters the table this one
    // creates), and it fails on the second kind while saying nothing about the first.
    expect(fs.readdirSync("supabase/migrations").filter((f) => f === "20261201f_job_lifecycle_events.sql")).toEqual([]);
    const sql = fs.readFileSync(SQL, "utf8");
    expect(sql).toMatch(/NOT APPLIED/);
  });

  it("is append-only, RLS-locked, service-role-only, with the contract CHECKs and a rollback", () => {
    const sql = fs.readFileSync(SQL, "utf8");
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.job_lifecycle_events/);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(sql).toMatch(/REVOKE ALL ON public\.job_lifecycle_events FROM PUBLIC, anon, authenticated, service_role/);
    expect(sql).toMatch(/GRANT SELECT ON public\.job_lifecycle_events TO service_role/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.record_job_lifecycle_event\(jsonb\) TO service_role/);
    expect(sql).not.toMatch(/GRANT (UPDATE|DELETE|INSERT)/i);
    // append-only by trigger for every role; owner can bypass (comment, not "immutable")
    expect(sql).toMatch(/BEFORE UPDATE OR DELETE ON public\.job_lifecycle_events/);
    expect(sql).toMatch(/BEFORE TRUNCATE ON public\.job_lifecycle_events/);
    expect(sql).toMatch(/table owner can bypass/);
    expect(sql).not.toMatch(/immutable row per lifecycle/);
    expect(sql).toMatch(/SET search_path = public, pg_temp/);
    expect(sql).toMatch(/retried record_job_lifecycle_event calls insert DUPLICATE rows/);
    expect(sql).toMatch(/kind <> 'expired' OR cardinality\(evidence_fetch_ids\) > 0/);
    expect(sql).toMatch(/\(kind = 'deleted'\) = \(actor IS NOT NULL\)/);
    expect(sql).toMatch(/DROP TABLE IF EXISTS public\.job_lifecycle_events/);
    // no FK to job_fetch_evidence: evidence must never block lifecycle history
    expect(sql).not.toMatch(/REFERENCES public\.job_fetch_evidence/i);
  });

  it("the function payload keys match the lifecycle-events-v1 TS contract", () => {
    const sql = fs.readFileSync(SQL, "utf8");
    for (const key of ["version", "jobId", "kind", "at", "evidenceFetchIds", "actor", "note"]) {
      expect(sql).toContain(key);
    }
  });
});
