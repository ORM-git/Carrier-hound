import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { deriveSeenMembership } from "../seenMembership";
import { runSeenHook } from "../seenHook";

const F = (id: string, s = "greenhouse") => ({ source: s, source_job_id: id });
const R = (id: string, j: string, s = "greenhouse") => ({ id, source: s, source_job_id: j });

describe("membership derived strictly from the exact fetch", () => {
  it("includes only rows whose (source, source_job_id) is in the fetch", () => {
    const m = deriveSeenMembership("greenhouse", [F("a"), F("b")], [R("1", "a"), R("2", "b"), R("3", "stray")]);
    expect(m.jobIds.sort()).toEqual(["1", "2"]);
    expect(m.excludedNotInFetch).toBe(1);
    expect(m.unattributed).toBe(0);
  });
  it("mixed board: a board-twin row of another source is excluded, not counted seen", () => {
    const m = deriveSeenMembership("greenhouse", [F("a")], [R("1", "a"), R("9", "a", "greenhouse-board")]);
    expect(m.jobIds).toEqual(["1"]);
    expect(m.excludedForeignSource).toBe(1);
  });
  it("canonical-path id from a foreign source for the fetched key leaves it unattributed", () => {
    const m = deriveSeenMembership("greenhouse", [F("a")], [R("9", "a", "greenhouse-board")]);
    expect(m.jobIds).toEqual([]);
    expect(m.unattributed).toBe(1);
  });
  it("ambiguous key (two ids) is unattributed, never picked", () => {
    const m = deriveSeenMembership("greenhouse", [F("a")], [R("1", "a"), R("2", "a")]);
    expect(m).toMatchObject({ jobIds: [], unattributed: 1, ambiguous: 1 });
  });
  it("fetched keys of another source or empty id are ignored; duplicates collapse", () => {
    const m = deriveSeenMembership("greenhouse", [F("a"), F("a"), F("x", "lever"), F("")], [R("1", "a")]);
    expect(m).toMatchObject({ jobIds: ["1"], fetchedUnique: 1, unattributed: 0 });
  });
});

describe("hook is off by default and keeps seen completeness separate", () => {
  const calls: any[] = [];
  const summaries: any[] = [];
  const ok = { rpc: async (n: string, a: any) => { if (n === "record_job_seen_set_summary") { summaries.push(a.p); return { data: false }; } calls.push(a); return { data: { inserted: a.p.jobIds.length, duplicate: 0, rejected: 0, input_duplicates: 0 } }; } };
  const base = { evidenceSource: "greenhouse", fetchId: "f1", fetchComplete: true, at: "2026-12-01T00:00:00Z", fetched: [F("a")], resolved: [R("1", "a")], cap: 10 };
  it("disabled: no RPC", async () => {
    calls.length = 0;
    expect(await runSeenHook(ok, { ...base, enabled: false })).toEqual({ ran: false, reason: "disabled" });
    expect(calls).toHaveLength(0);
  });
  it("enabled with complete fetch sends only fetch members", async () => {
    calls.length = 0;
    const r: any = await runSeenHook(ok, { ...base, enabled: true, resolved: [R("1", "a"), R("2", "stray")] });
    expect(calls[0].p.jobIds).toEqual(["1"]);
    expect(r.accounting.seenSetComplete).toBe(true);
  });
  it("complete fetch but unattributed key: fetch stays complete, seen set incomplete", async () => {
    const r: any = await runSeenHook(ok, { ...base, enabled: true, resolved: [] });
    expect(r.accounting.fetchComplete).toBe(true);
    expect(r.accounting.seenSetComplete).toBe(false);
    expect(r.accounting.unattributed).toBe(1);
  });
  it("incomplete fetch writes nothing", async () => {
    calls.length = 0;
    await runSeenHook(ok, { ...base, enabled: true, fetchComplete: false });
    expect(calls).toHaveLength(0);
  });
});

describe("20261201h SQL staging regression (NOT executed here)", () => {
  const sql = fs.readFileSync("docs/proposed/executable/20261201h_job_seen_batch.sql", "utf8");
  it("stays staged", () => {
    expect(fs.readdirSync("supabase/migrations").filter((f) => f.includes("seen_batch"))).toEqual([]);
    expect(sql).toMatch(/NOT APPLIED/);
  });
  it("evidence gate, row limit, uniqueness, CHECK, grants, search_path, rollback", () => {
    expect(sql).toMatch(/unknown evidence fetch id/);
    expect(sql).toMatch(/v_complete IS NOT TRUE THEN RAISE EXCEPTION/);
    expect(sql).toMatch(/v_requested > 500 THEN RAISE EXCEPTION/);
    expect(sql).toMatch(/CREATE UNIQUE INDEX IF NOT EXISTS job_lifecycle_events_seen_once[\s\S]*\(job_id, fetch_id\) WHERE kind = 'seen'/);
    expect(sql).toMatch(/ON CONFLICT \(job_id, fetch_id\) WHERE kind = 'seen' DO NOTHING/);
    expect(sql).toMatch(/CHECK \(kind <> 'seen' OR fetch_id IS NOT NULL\)/);
    expect(sql).toMatch(/SECURITY DEFINER/);
    expect(sql).toMatch(/SET search_path = public, pg_temp/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.record_job_seen_batch\(jsonb\) FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.record_job_seen_batch\(jsonb\) TO service_role/);
    expect(sql).not.toMatch(/GRANT EXECUTE[^;]*(anon|authenticated|PUBLIC)/);
    expect(sql).toMatch(/DROP FUNCTION IF EXISTS public\.record_job_seen_batch/);
  });
  it("states the DB does not enforce fetch membership", () => {
    expect(sql).toMatch(/does NOT enforce fetch membership/);
  });
});

import { seenHookEnabled } from "../seenHook";
describe("ingest flag gate", () => {
  it("is off for unset, empty, true, 0 and anything but exactly 1", () => {
    for (const v of [undefined, "", "true", "0", "yes", " 1"]) expect(seenHookEnabled({ INGEST_SEEN_HOOK: v })).toBe(false);
    expect(seenHookEnabled({})).toBe(false);
    expect(seenHookEnabled({ INGEST_SEEN_HOOK: "1" })).toBe(true);
  });
  it("ingest.ts guards the hook with seenHookEnabled and never sets the flag", () => {
    const src = fs.readFileSync("scripts/ingest.ts", "utf8");
    expect(src).toMatch(/if \(supabase && seenHookEnabled\(process\.env\)\)/);
    expect(src).not.toMatch(/INGEST_SEEN_HOOK\s*=(?!=)/);
    expect((src.match(/runSeenHook\(/g) ?? []).length).toBe(1);
  });
  it("disabled flag path makes zero RPC calls even with complete evidence and ids", async () => {
    let n = 0;
    const c = { rpc: async () => { n++; return { data: {} }; } };
    await runSeenHook(c, { enabled: seenHookEnabled({}), evidenceSource: "greenhouse", fetchId: "f", fetchComplete: true, at: "t", fetched: [F("a")], resolved: [R("1", "a")], cap: 5 });
    expect(n).toBe(0);
  });
});

describe("persisted seen-set completeness", () => {
  const sql = fs.readFileSync("docs/proposed/executable/20261201h_job_seen_batch.sql", "utf8");
  it("SQL computes the verdict in the DB from evidence, counters and persisted seen rows", () => {
    expect(sql).toMatch(/CREATE TABLE IF NOT EXISTS public\.job_seen_set_summaries/);
    expect(sql).toMatch(/v_ok := v_complete AND v_reason = 'all_pages_ok_total_matches' AND v_cap = 0 AND v_ne = 0 AND v_rej = 0 AND v_fail = 0 AND v_un = 0 AND v_persisted = v_mapped/);
    expect(sql).toMatch(/ON CONFLICT \(fetch_id\) DO NOTHING/);
    expect(sql).toMatch(/ENABLE ROW LEVEL SECURITY/);
    expect(sql).toMatch(/GRANT SELECT ON public\.job_seen_set_summaries TO service_role/);
    expect(sql).not.toMatch(/GRANT (INSERT|UPDATE|DELETE)/i);
    expect(sql).toMatch(/GRANT EXECUTE ON FUNCTION public\.record_job_seen_set_summary\(jsonb\) TO service_role/);
    expect(sql).toMatch(/REVOKE ALL ON FUNCTION public\.record_job_seen_set_summary\(jsonb\) FROM PUBLIC, anon, authenticated/);
    expect(sql).toMatch(/DROP TABLE IF EXISTS public\.job_seen_set_summaries/);
  });
  it("hook persists the summary for an incomplete set too and reports the DB verdict, not its own", async () => {
    const sums: any[] = [];
    const c = { rpc: async (n: string, a: any) => n === "record_job_seen_set_summary" ? (sums.push(a.p), { data: false }) : { data: { inserted: 0, duplicate: 0, rejected: 0, input_duplicates: 0 } } };
    const r: any = await runSeenHook(c, { enabled: true, evidenceSource: "greenhouse", fetchId: "f1", fetchComplete: true, at: "t", fetched: [F("a")], resolved: [], cap: 5 });
    expect(sums).toHaveLength(1);
    expect(sums[0]).toMatchObject({ fetchId: "f1", unattributed: 1 });
    expect(r.summary).toEqual({ ok: true, seenSetComplete: false });
  });
  it("a failed or malformed summary RPC is reported not-ok, never assumed complete", async () => {
    const c = { rpc: async (n: string) => n === "record_job_seen_set_summary" ? { data: "yes" } : { data: { inserted: 1, duplicate: 0, rejected: 0, input_duplicates: 0 } } };
    const r: any = await runSeenHook(c, { enabled: true, evidenceSource: "greenhouse", fetchId: "f1", fetchComplete: true, at: "t", fetched: [F("a")], resolved: [R("1", "a")], cap: 5 });
    expect(r.summary).toEqual({ ok: false });
  });
  it("disabled hook writes no summary either", async () => {
    let n = 0;
    await runSeenHook({ rpc: async () => { n++; return { data: true }; } }, { enabled: false, evidenceSource: "g", fetchId: "f", fetchComplete: true, at: "t", fetched: [], resolved: [], cap: 1 });
    expect(n).toBe(0);
  });
});
