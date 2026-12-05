import fs from "node:fs";
import { describe, expect, it } from "vitest";
import { boardSourceId, applyExpiryPlan, loadCandidates, loadFetchWindow, planExpiry, qualifyWindow, type CandidateJob, type FetchWindow } from "../guardedExpiryConsumer";
import { parseArgs } from "../../../../scripts/guarded-expiry";

const H = 3600_000, T0 = Date.parse("2026-11-20T00:00:00Z");
const NOW = new Date("2026-12-01T00:00:00Z");
function win(n = 5, over: (i: number, w: FetchWindow) => void = () => {}): FetchWindow {
  const w: FetchWindow = { evidence: [], summaries: [], seen: {} };
  for (let i = 0; i < n; i++) {
    const id = `f${i}`, start = T0 + i * 24 * H;
    w.evidence.push({ id, started_at: new Date(start).toISOString(), finished_at: new Date(start + 600_000).toISOString(), complete: true, completeness_reason: "all_pages_ok_total_matches" });
    w.summaries.push({ fetch_id: id, seen_set_complete: true, seen_events_persisted: 2 });
    w.seen[id] = ["live1", "live2"];
  }
  over(0, w);
  return w;
}
const cand = (id: string, o: Partial<CandidateJob> = {}): CandidateJob => ({ id, last_seen_at: "2026-11-10T00:00:00Z", discovered_at: "2026-11-01T00:00:00Z", ...o });
const plan = (w: FetchWindow | null, c: CandidateJob[] = [cand("gone"), cand("live1"), cand("live2"), cand("l3"), cand("l4"), cand("l5"), cand("l6"), cand("l7"), cand("l8"), cand("l9"), cand("l10")]) =>
  planExpiry(w, c, { now: NOW });

describe("happy path", () => {
  it("expires only the job absent from N complete, proven, summarized fetches (needs room under the mass-drop guard)", () => {
    const w = win(5); for (const k of Object.keys(w.seen)) w.seen[k] = ["live1", "live2", "l3", "l4", "l5", "l6", "l7", "l8", "l9", "l10"], w.summaries.forEach((s) => (s.seen_events_persisted = 10));
    const p = plan(w);
    expect(p.toExpire).toEqual(["gone"]);
    expect(p.evidenceFetchIds).toHaveLength(5);
  });
});

describe("each veto keeps every job active", () => {
  const cases: [string, FetchWindow | null, string][] = [
    ["null window (read failed)", null, "no_fetch_window"],
    ["too few fetches", win(4), "too_few_fetches"],
    ["missing summary", win(5, (_i, w) => { w.summaries.splice(2, 1); }), "missing_summary"],
    ["incomplete evidence", win(5, (_i, w) => { w.evidence[1].complete = false; }), "evidence_incomplete"],
    ["no provider-proven completeness", win(5, (_i, w) => { w.evidence[3].completeness_reason = "single_response_source"; }), "completeness_not_provider_proven"],
    ["unattributed/incomplete seen set", win(5, (_i, w) => { w.summaries[4].seen_set_complete = false; }), "seen_set_incomplete"],
    ["seen set loaded short", win(5, (_i, w) => { w.seen["f2"] = ["live1"]; }), "seen_set_load_mismatch"],
    ["fetches burst within a day", win(5, (_i, w) => { w.evidence.forEach((e, i) => { e.started_at = new Date(T0 + i * H).toISOString(); e.finished_at = new Date(T0 + i * H + 60_000).toISOString(); }); }), "span_too_short"],
  ];
  for (const [name, w, veto] of cases) {
    it(name, () => {
      const p = plan(w);
      expect(p.toExpire).toEqual([]);
      expect(p.qualified.vetoes).toContain(veto);
      expect(p.verdicts.every((v) => !v.expire)).toBe(true);
    });
  }
});

describe("job-level vetoes", () => {
  const w = () => { const x = win(5); for (const k of Object.keys(x.seen)) x.seen[k] = ["live1", "live2"]; return x; };
  it("seen in any one of the N fetches keeps the job", () => {
    const x = w(); x.seen["f2"] = ["live1", "live2", "gone"]; x.summaries[2].seen_events_persisted = 3;
    expect(planExpiry(x, [cand("gone"), cand("live1"), cand("live2")], { now: NOW, maxExpireFraction: 1 }).toExpire).toEqual([]);
  });
  it("job first seen after the oldest fetch started is too new", () => {
    expect(planExpiry(w(), [cand("gone", { discovered_at: "2026-11-25T00:00:00Z" })], { now: NOW, maxExpireFraction: 1 }).toExpire).toEqual([]);
    expect(planExpiry(w(), [cand("gone", { discovered_at: null })], { now: NOW, maxExpireFraction: 1 }).toExpire).toEqual([]);
  });
  it("7-day unseen safety still applies", () => {
    expect(planExpiry(w(), [cand("gone", { last_seen_at: "2026-11-29T00:00:00Z" })], { now: NOW, maxExpireFraction: 1 }).toExpire).toEqual([]);
    expect(planExpiry(w(), [cand("gone", { last_seen_at: null })], { now: NOW, maxExpireFraction: 1 }).toExpire).toEqual([]);
  });
  it("mass-drop guard blocks closing more than the allowed fraction", () => {
    const p = planExpiry(w(), [cand("a"), cand("b"), cand("c")], { now: NOW });
    expect(p.massDropBlocked).toBe(true);
    expect(p.toExpire).toEqual([]);
  });
});

function fakeDb(opts: { failUpdateFor?: string[]; eventFails?: boolean } = {}) {
  const log: any[] = [];
  const db: any = {
    log,
    from(t: string) {
      const q: any = { t, f: {} };
      q.update = (p: any) => { q.p = p; return q; };
      q.eq = (k: string, v: any) => { q.f[k] = v; return q; };
      q.select = () => q;
      q.then = (res: any) => { log.push({ t, p: q.p, f: q.f }); res(opts.failUpdateFor?.includes(q.f.id) ? { error: { message: "x" }, data: null } : { error: null, data: [{ id: q.f.id }] }); };
      return q;
    },
    rpc: async (n: string, a: any) => { log.push({ rpc: n, p: a.p }); return opts.eventFails ? { error: { message: "e" } } : { data: "ev1" }; },
  };
  return db;
}
const okPlan = () => { const w = win(5); for (const k of Object.keys(w.seen)) w.seen[k] = ["l1", "l2", "l3", "l4"]; w.summaries.forEach((s) => (s.seen_events_persisted = 4)); return planExpiry(w, [cand("gone"), cand("l1"), cand("l2"), cand("l3"), cand("l4")], { now: NOW }); };

describe("apply", () => {
  it("dry run (default) writes nothing", async () => {
    const db = fakeDb(); const p = okPlan(); expect(p.toExpire).toEqual(["gone"]);
    const r = await applyExpiryPlan(db, p);
    expect(r).toMatchObject({ dryRun: true, wouldExpire: 1, expired: 0 });
    expect(db.log).toEqual([]);
  });
  it("apply closes inactive (never deletes) and appends an expired event naming the evidence", async () => {
    const db = fakeDb(); const p = okPlan();
    const r = await applyExpiryPlan(db, p, { dryRun: false, at: "2026-12-01T00:00:00Z" });
    expect(r.expired).toBe(1);
    expect(db.log[0]).toMatchObject({ t: "jobs", p: { status: "expired", is_active: false }, f: { id: "gone", is_active: true } });
    expect(db.log[1].rpc).toBe("record_job_lifecycle_event");
    expect(db.log[1].p).toMatchObject({ jobId: "gone", kind: "expired", evidenceFetchIds: p.evidenceFetchIds });
    expect(JSON.stringify(db.log)).not.toMatch(/delete/i);
  });
  it("a failed update writes no event; a failed event is counted", async () => {
    const a = fakeDb({ failUpdateFor: ["gone"] });
    expect(await applyExpiryPlan(a, okPlan(), { dryRun: false })).toMatchObject({ updateFailed: 1, expired: 0 });
    expect(a.log.some((l: any) => l.rpc)).toBe(false);
    expect(await applyExpiryPlan(fakeDb({ eventFails: true }), okPlan(), { dryRun: false })).toMatchObject({ expired: 1, eventFailed: 1 });
  });
  it("a vetoed plan applies nothing even when not dry-run", async () => {
    const db = fakeDb(); const w = win(5, (_i, x) => { x.evidence[0].complete = false; });
    await applyExpiryPlan(db, planExpiry(w, [cand("gone")], { now: NOW, maxExpireFraction: 1 }), { dryRun: false });
    expect(db.log).toEqual([]);
  });
});

describe("loaders and CLI", () => {
  it("read errors return null (everything vetoed)", async () => {
    const bad: any = { from: () => ({ select: () => ({ eq: () => ({ ilike: () => ({ order: () => ({ limit: async () => ({ error: { message: "x" } }) }) }) }) }) }) };
    expect(await loadFetchWindow(bad, "s", "b")).toBeNull();
    const bad2: any = { from: () => { throw new Error("x"); } };
    expect(await loadCandidates(bad2, "s", "id")).toBeNull();
  });
  it("candidates are filtered by source AND source_id (board), never source alone", () => {
    const src = fs.readFileSync("src/lib/ingestion/guardedExpiryConsumer.ts", "utf8");
    expect(src).toMatch(/\.eq\("source", source\)\.ilike\("source_id", escapeLike\(sourceId\.trim\(\)\)\)\.eq\("is_active", true\)/);
  });
  it("apply needs BOTH --apply and the env var", () => {
    expect(parseArgs(["--apply"], {}).apply).toBe(false);
    expect(parseArgs([], { GUARDED_EXPIRY_APPLY: "1" }).apply).toBe(false);
    expect(parseArgs(["--apply"], { GUARDED_EXPIRY_APPLY: "1" }).apply).toBe(true);
  });
  it("nothing else imports the consumer (inert)", () => {
    const hits = fs.readdirSync("scripts").filter((f) => f.endsWith(".ts") && f !== "guarded-expiry.ts" && fs.readFileSync(`scripts/${f}`, "utf8").includes("guardedExpiryConsumer"));
    expect(hits).toEqual([]);
  });
});

describe("migration h requires provider-proven completeness_reason", () => {
  const sql = fs.readFileSync("docs/proposed/executable/20261201h_job_seen_batch.sql", "utf8");
  it("seen_set_complete formula includes the reason, read from the evidence row", () => {
    expect(sql).toMatch(/SELECT complete, completeness_reason, mapped_jobs INTO v_complete, v_reason, v_mapped FROM public\.job_fetch_evidence/);
    expect(sql).toMatch(/v_ok := v_complete AND v_reason = 'all_pages_ok_total_matches' AND v_cap = 0/);
    expect(sql).toMatch(/single_response_source fetch such as Ashby\/Lever can NEVER set it/);
  });
});

describe("board identity: TS evidence bare token vs jobs.source_id <vendor>:<token>", () => {
  it("derives the canonical source_id exactly like Python build_source_id (vendor and token lowercased, trimmed)", () => {
    expect(boardSourceId("greenhouse", "Stripe")).toBe("greenhouse:stripe");
    expect(boardSourceId(" Lever ", " Acme-Co ")).toBe("lever:acme-co");
    expect(() => boardSourceId("", "x")).toThrow();
    expect(() => boardSourceId("greenhouse", " ")).toThrow();
  });
  it("evidence is matched case-insensitively with LIKE wildcards escaped, and non-exact boards are dropped", async () => {
    const calls: any[] = [];
    const rows = [
      { id: "e1", board: "Stripe", started_at: "2026-11-20T00:00:00Z", finished_at: "2026-11-20T00:10:00Z", complete: true, completeness_reason: "all_pages_ok_total_matches" },
      { id: "e2", board: "stripe-other", started_at: "2026-11-21T00:00:00Z", finished_at: "2026-11-21T00:10:00Z", complete: true, completeness_reason: "all_pages_ok_total_matches" },
    ];
    const db: any = { from: (t: string) => {
      const q: any = {};
      q.select = () => q; q.eq = () => q; q.in = () => q; q.order = () => q; q.range = () => q;
      q.ilike = (c: string, v: string) => { calls.push([c, v]); return q; };
      q.limit = async () => ({ data: t === "job_fetch_evidence" ? rows : [] });
      q.then = (r: any) => r({ data: [] });
      return q; } };
    const w = await loadFetchWindow(db, "greenhouse", "Stripe");
    expect(calls[0]).toEqual(["board", "Stripe"]);
    expect(w?.evidence.map((e) => e.id)).toEqual(["e1"]);
    calls.length = 0;
    await loadFetchWindow(db, "greenhouse", "a_b%c");
    expect(calls[0][1]).toBe("a\\_b\\%c");
  });
  it("CLI derives the candidate source_id from source+board (no separate --source-id)", () => {
    const src = fs.readFileSync("scripts/guarded-expiry.ts", "utf8");
    expect(src).toMatch(/boardSourceId\(a\.source, a\.board\)/);
    expect(src).not.toMatch(/--source-id/);
  });
});

describe("candidates match source_id case-insensitively (Python keeps raw token case)", () => {
  function jobsDb(rows: any[], calls: any[]): any {
    return { from: () => {
      const q: any = {};
      q.select = () => q; q.eq = () => q; q.order = () => q;
      q.ilike = (c: string, v: string) => { calls.push([c, v]); return q; };
      q.range = async () => ({ data: rows });
      return q; } };
  }
  const rows = [
    { id: "py", source_id: "smartrecruiters:Visa", last_seen_at: null, discovered_at: null },
    { id: "ts", source_id: "smartrecruiters:visa", last_seen_at: null, discovered_at: null },
    { id: "nb", source_id: "smartrecruiters:visa-europe", last_seen_at: null, discovered_at: null },
    { id: "wc", source_id: "smartrecruiters:visaX", last_seen_at: null, discovered_at: null },
    { id: "ns", source_id: null, last_seen_at: null, discovered_at: null },
  ];
  it("keeps mixed-case Python rows and lowercase TS rows; drops neighbour boards, wildcard look-alikes and null ids", async () => {
    const calls: any[] = [];
    const got = await loadCandidates(jobsDb(rows, calls), "smartrecruiters", boardSourceId("smartrecruiters", "Visa"));
    expect(got?.map((j) => j.id)).toEqual(["py", "ts"]);
    expect(calls[0]).toEqual(["source_id", "smartrecruiters:visa"]);
  });
  it("escapes LIKE wildcards in the board token", async () => {
    const calls: any[] = [];
    await loadCandidates(jobsDb([], calls), "greenhouse", "greenhouse:a_b%c");
    expect(calls[0][1]).toBe("greenhouse:a\\_b\\%c");
  });
});
