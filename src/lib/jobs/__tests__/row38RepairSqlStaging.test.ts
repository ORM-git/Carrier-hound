import fs from "node:fs";
import { describe, expect, it } from "vitest";

const D1 = "docs/proposed/row38_stamped_posted_at_1_diagnose.READONLY.sql";
const A2 = "docs/proposed/executable/row38_stamped_posted_at_2_repair.NEEDS_OWNER_DECISION.sql";
const V3 = "docs/proposed/row38_stamped_posted_at_3_verify.READONLY.sql";
const read = (f: string) => fs.readFileSync(f, "utf8");
const strip = (s: string) => s.replace(/--[^\n]*/g, "");
const WHERE = "abs(extract(epoch FROM (j.posted_at - j.first_seen_at))) <= 5";

describe("row 38 stamped-posted_at repair SQL stays staged, not applied", () => {
  it("diagnose and verify are SELECT-only; apply is flagged as an owner decision", () => {
    for (const f of [D1, V3]) {
      expect(strip(read(f))).not.toMatch(/\b(insert|update|delete|drop|create|alter|truncate|grant|revoke)\b/i);
    }
    expect(A2).toMatch(/NEEDS_OWNER_DECISION/);
    expect(read(A2)).toMatch(/NOT APPLIED/);
  });

  it("step 1 pre-checks that prod posted_at is nullable", () => {
    const sql = read(D1);
    expect(sql).toMatch(/information_schema\.columns/);
    expect(sql).toMatch(/table_name = 'jobs' AND column_name = 'posted_at'/);
    expect(sql).toMatch(/is_nullable/);
  });

  it("the same 5-second heuristic WHERE drives backup, count check, repair and verify", () => {
    expect(read(A2).replace(/\s+/g, " ")).toContain(WHERE.replace(/\s+/g, " "));
    expect(read(V3)).toMatch(/abs\(extract\(epoch FROM \(posted_at - first_seen_at\)\)\) <= 5/);
  });

  it("the backup table is private, keyed, and created before the transaction", () => {
    const sql = strip(read(A2));
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.r38_posted_at_repair_backup \(\s*id\s+uuid\s+PRIMARY\s+KEY/);
    expect(sql).toMatch(/ALTER TABLE public\.r38_posted_at_repair_backup ENABLE ROW LEVEL SECURITY/);
    expect(sql).toMatch(/REVOKE ALL ON public\.r38_posted_at_repair_backup FROM PUBLIC, anon, authenticated/);
    expect(sql.indexOf("CREATE TABLE IF NOT EXISTS public.r38_posted_at_repair_backup")).toBeLessThan(sql.indexOf("BEGIN"));
  });

  it("backup, count check and repair run in one transaction, check between insert and update", () => {
    const sql = strip(read(A2));
    const iBegin = sql.indexOf("BEGIN");
    const iInsert = sql.indexOf("INSERT INTO public.r38_posted_at_repair_backup");
    const iCheck = sql.indexOf("RAISE EXCEPTION");
    const iUpdate = sql.indexOf("UPDATE public.jobs");
    const iCommit = sql.indexOf("COMMIT");
    expect(iBegin).toBeGreaterThanOrEqual(0);
    expect(iBegin).toBeLessThan(iInsert);
    expect(iInsert).toBeLessThan(iCheck);
    expect(iCheck).toBeLessThan(iUpdate);
    expect(iUpdate).toBeLessThan(iCommit);
    expect(sql).toMatch(/IF v_backup < v_target THEN/);
  });

  it("the repair only touches backed-up rows, and the rollback only restores nulled rows", () => {
    const sql = read(A2);
    expect(strip(sql)).toMatch(/UPDATE public\.jobs j\s+SET posted_at = NULL/);
    expect(strip(sql)).toMatch(/EXISTS \(SELECT 1 FROM public\.r38_posted_at_repair_backup b WHERE b\.id = j\.id\)/);
    expect(sql).toMatch(/Rollback[\s\S]*WHERE b\.id = j\.id AND j\.posted_at IS NULL/);
    expect(sql).not.toMatch(/OR REPLACE/);
  });
});
