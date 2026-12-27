import fs from "node:fs";
import { describe, expect, it } from "vitest";

const SQL = "docs/proposed/executable/20261201e_job_repost_columns.sql";

describe("row 80 repost columns SQL stays staged, not applied", () => {
  it("is not in supabase/migrations and says NOT APPLIED", () => {
    expect(fs.readdirSync("supabase/migrations").filter((f) => f.includes("repost"))).toEqual([]);
    const sql = fs.readFileSync(SQL, "utf8");
    expect(sql).toMatch(/NOT APPLIED/);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS reposted_at timestamptz/);
    expect(sql).toMatch(/ADD COLUMN IF NOT EXISTS repost_count integer NOT NULL DEFAULT 0/);
    expect(sql).toMatch(/CHECK \(repost_count >= 0\) NOT VALID/);
    expect(sql).toMatch(/CHECK \(reposted_at IS NULL OR repost_count > 0\) NOT VALID/);
    expect((sql.match(/pg_constraint/g) || []).length).toBeGreaterThanOrEqual(2);
    expect(sql).toMatch(/VALIDATE CONSTRAINT jobs_repost_count_nonnegative/);
    expect(sql).toMatch(/DROP CONSTRAINT IF EXISTS jobs_repost_consistent/);
    expect(sql).toMatch(/Rollback \(DESTRUCTIVE once the wiring lands/);
    expect(sql).toMatch(/DROP COLUMN IF EXISTS reposted_at/);
    // no backfill and no first_seen_at rewrite: a repost preserves the first sighting
    const code = sql.replace(/--[^\n]*/g, "");
    expect(code).not.toMatch(/\bUPDATE\b/i);
    expect(code).not.toMatch(/first_seen_at\s*=/);
  });
});
