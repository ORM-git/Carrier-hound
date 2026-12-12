import { describe, it, expect, vi } from "vitest";
import worker, {
  checkAll,
  checkAndDispatch,
  checkWorkflow,
  decide,
  decideWorkflow,
  FALLBACK_WORKFLOWS,
  ON_GITHUB_SCHEDULER,
  runIsReal,
  readConfig,
  type WorkflowRule,
} from "../src/index";

const NOW = Date.parse("2026-12-03T03:00:00Z");
const run = (id: number, minAgo: number, status = "completed", conclusion: string | null = "success") => ({
  id, status, conclusion, created_at: new Date(NOW - minAgo * 60000).toISOString(),
});

describe("decide", () => {
  it("does nothing when a run is queued or in progress", () => {
    expect(decide([run(1, 10, "in_progress", null), run(2, 600)], new Set([2]), NOW, 270).action).toBe("none");
    expect(decide([run(1, 10, "queued", null)], new Set(), NOW, 270).action).toBe("none");
  });
  it("does nothing when the last real run is recent", () => {
    expect(decide([run(1, 100)], new Set([1]), NOW, 270).action).toBe("none");
  });
  it("dispatches when the last real run is old", () => {
    const d = decide([run(1, 400)], new Set([1]), NOW, 270);
    expect(d.action).toBe("dispatch");
  });
  it("a green run whose ingest jobs were skipped is not fresh", () => {
    expect(decide([run(2, 30), run(1, 400)], new Set([1]), NOW, 270).action).toBe("dispatch");
  });
  it("dispatches when there is no real run at all", () => {
    expect(decide([run(2, 30)], new Set(), NOW, 270).action).toBe("dispatch");
  });
  it("never dispatches on an unreadable timestamp", () => {
    expect(decide([{ id: 1, status: "completed", conclusion: "success", created_at: "bad" }], new Set([1]), NOW, 270).action).toBe("none");
  });
});

describe("runIsReal", () => {
  it("needs a succeeded or running Ingest Jobs job", () => {
    expect(runIsReal([{ name: "Ingest Jobs (Shard 1-of-12)", status: "completed", conclusion: "success" }])).toBe(true);
    expect(runIsReal([{ name: "Ingest Jobs (Shard 1-of-12)", status: "completed", conclusion: "skipped" }])).toBe(false);
    expect(runIsReal([{ name: "Ingest Jobs (Shard 1-of-12)", status: "completed", conclusion: "failure" }])).toBe(false);
    expect(runIsReal([{ name: "Guard", status: "completed", conclusion: "success" }])).toBe(false);
  });
});

describe("readConfig", () => {
  it("requires the token and bounds STALE_MINUTES", () => {
    expect(() => readConfig({})).toThrow(/GITHUB_TOKEN/);
    expect(() => readConfig({ GITHUB_TOKEN: "x", STALE_MINUTES: "5" })).toThrow(/STALE_MINUTES/);
    expect(readConfig({ GITHUB_TOKEN: "x" }).workflow).toBe("ingest.yml");
  });
});

function mockFetch(runs: any[], jobsByRun: Record<number, any[]>, dispatchStatus = 204) {
  const calls: { url: string; method: string; body?: string; auth?: string }[] = [];
  const fn = vi.fn(async (url: any, init: any = {}) => {
    const u = String(url);
    calls.push({ url: u, method: init.method || "GET", body: init.body, auth: init.headers?.Authorization });
    if (u.includes("/dispatches")) return new Response(null, { status: dispatchStatus });
    const m = u.match(/runs\/(\d+)\/jobs/);
    if (m) return new Response(JSON.stringify({ jobs: jobsByRun[Number(m[1])] ?? [] }), { status: 200 });
    return new Response(JSON.stringify({ workflow_runs: runs }), { status: 200 });
  });
  return { fn: fn as unknown as typeof fetch, calls };
}
const okJob = [{ name: "Ingest Jobs (Shard 1-of-12)", status: "completed", conclusion: "success" }];

describe("checkAndDispatch", () => {
  const env = { GITHUB_TOKEN: "tok" };
  it("dispatches once with only ref when stale", async () => {
    const { fn, calls } = mockFetch([run(1, 400) as any], { 1: okJob });
    const r: any = await checkAndDispatch(env, fn, NOW);
    expect(r.dispatched).toBe(true);
    const posts = calls.filter((c) => c.method === "POST");
    expect(posts).toHaveLength(1);
    expect(JSON.parse(posts[0].body!)).toEqual({ ref: "main" });
    expect(posts[0].url).toContain("/workflows/ingest.yml/dispatches");
  });
  it("does not dispatch when fresh or running", async () => {
    const a = mockFetch([run(1, 60) as any], { 1: okJob });
    expect((await checkAndDispatch(env, a.fn, NOW) as any).dispatched).toBeUndefined();
    expect(a.calls.filter((c) => c.method === "POST")).toHaveLength(0);
    const b = mockFetch([run(2, 5, "in_progress", null) as any, run(1, 400) as any], { 1: okJob });
    await checkAndDispatch(env, b.fn, NOW);
    expect(b.calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });
  it("does not retry a failed dispatch inside the tick and throws", async () => {
    const { fn, calls } = mockFetch([run(1, 400) as any], { 1: okJob }, 500);
    await expect(checkAndDispatch(env, fn, NOW)).rejects.toThrow(/HTTP 500/);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });
  it("never puts the token in a thrown message", async () => {
    const f = (async () => new Response("no", { status: 401 })) as unknown as typeof fetch;
    await expect(checkAndDispatch({ GITHUB_TOKEN: "SECRET123" }, f, NOW)).rejects.toThrow(/HTTP 401/);
    try { await checkAndDispatch({ GITHUB_TOKEN: "SECRET123" }, f, NOW); } catch (e: any) { expect(String(e.message)).not.toContain("SECRET123"); }
  });
  it("has no HTTP surface", async () => {
    expect((await worker.fetch()).status).toBe(404);
  });
});

describe("decideWorkflow", () => {
  const rule = (over: Partial<WorkflowRule> = {}): WorkflowRule => ({
    key: "digest",
    workflow: "daily-digest-cron.yml",
    cadenceMinutes: 1440,
    slackMinutes: 120,
    safety: "writes",
    realRun: "any-completed",
    ...over,
  });

  it("does not double-fire when the schedule already produced a run inside the window", () => {
    const d = decideWorkflow(rule(), [run(1, 600)], new Set([1]), NOW);
    expect(d.action).toBe("none");
  });

  it("does not double-fire on a run that failed inside the window: one retry per cadence, not per tick", () => {
    const d = decideWorkflow(rule(), [run(1, 30, "completed", "failure")], new Set(), NOW);
    expect(d.action).toBe("none");
    expect(d.reason).toContain("< 1560");
  });

  it("dispatches when the newest run is older than cadence plus slack", () => {
    const d = decideWorkflow(rule(), [run(1, 1600, "completed", "failure")], new Set(), NOW);
    expect(d.action).toBe("dispatch");
  });

  it("never dispatches while a run is queued or running", () => {
    expect(decideWorkflow(rule(), [run(1, 2000, "in_progress", null)], new Set(), NOW).action).toBe("none");
  });

  it("dispatches when there is no run at all", () => {
    expect(decideWorkflow(rule(), [], new Set(), NOW).action).toBe("dispatch");
  });

  it("gives a delete workflow the widest slack: seven hours late is not late for retention", () => {
    const retention = rule({ key: "retention", workflow: "retention-cron.yml", cadenceMinutes: 10080, slackMinutes: 720, safety: "deletes" });
    expect(decideWorkflow(retention, [run(1, 7 * 60)], new Set([1]), NOW).action).toBe("none");
    expect(decideWorkflow(retention, [run(1, 10080 + 721)], new Set([1]), NOW).action).toBe("dispatch");
  });

  it("keeps the ingest rule: a green run whose ingest jobs were skipped is not fresh", () => {
    const ingestRule = rule({ key: "ingest", workflow: "ingest.yml", cadenceMinutes: 120, slackMinutes: 30, realRun: "ingest-jobs" });
    expect(decideWorkflow(ingestRule, [run(2, 30), run(1, 400)], new Set([1]), NOW).action).toBe("dispatch");
    expect(decideWorkflow(ingestRule, [run(1, 60)], new Set([1]), NOW).action).toBe("none");
  });
});

describe("coverage", () => {
  it("every scheduled workflow in the repo is either covered by the fallback or named as deliberately left alone", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const dir = path.resolve(__dirname, "../../../.github/workflows");
    const files = fs.readdirSync(dir).filter((f) => f.endsWith(".yml") || f.endsWith(".yaml"));
    const scheduled = files.filter((f) => /^on:/m.test(fs.readFileSync(path.join(dir, f), "utf8")) && /schedule:/.test(fs.readFileSync(path.join(dir, f), "utf8")));
    const covered = new Set(FALLBACK_WORKFLOWS.map((r) => r.workflow));
    // If the detector ever stops finding workflows, this fails instead of the coverage check passing on nothing.
    expect(scheduled.length).toBeGreaterThanOrEqual(15);
    const uncovered = scheduled.filter((f) => !covered.has(f) && !(f in ON_GITHUB_SCHEDULER));
    expect(uncovered).toEqual([]);
    // And nothing in either list is stale: a workflow deleted from the repo must not linger in the registry.
    const known = new Set(files);
    expect(FALLBACK_WORKFLOWS.filter((r) => !known.has(r.workflow)).map((r) => r.workflow)).toEqual([]);
    expect(Object.keys(ON_GITHUB_SCHEDULER).filter((f) => !known.has(f))).toEqual([]);
  });

  it("does not cover the same workflow twice", () => {
    const seen = new Set<string>();
    for (const r of FALLBACK_WORKFLOWS) {
      expect(seen.has(r.workflow)).toBe(false);
      seen.add(r.workflow);
    }
  });
});

describe("checkWorkflow", () => {
  type Call = { url: string; method: string; body?: string };
  const NOW2 = Date.parse("2026-12-12T10:00:00Z");
  const ago = (min: number) => new Date(NOW2 - min * 60000).toISOString();

  function fakeFetch(opts: {
    state?: string;
    runs?: Array<{ id: number; status?: string; conclusion?: string | null; created_at: string }>;
    jobsByRun?: Record<number, Array<{ name: string; status: string; conclusion: string | null }>>;
    dispatchStatus?: number;
    runsStatus?: number;
  }) {
    const calls: Call[] = [];
    const fn = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      const u = String(url);
      calls.push({ url: u, method: init?.method ?? "GET", body: typeof init?.body === "string" ? init.body : undefined });
      if (/\/actions\/workflows\/[^/]+$/.test(u) && !u.includes("/runs")) {
        return new Response(JSON.stringify({ state: opts.state ?? "active" }), { status: 200 });
      }
      if (u.includes("/runs?per_page=")) {
        if (opts.runsStatus && opts.runsStatus !== 200) return new Response("nope", { status: opts.runsStatus });
        return new Response(JSON.stringify({ workflow_runs: opts.runs ?? [] }), { status: 200 });
      }
      if (u.includes("/jobs")) {
        const id = Number(u.match(/runs\/(\d+)\/jobs/)?.[1]);
        return new Response(JSON.stringify({ jobs: opts.jobsByRun?.[id] ?? [] }), { status: 200 });
      }
      if (u.endsWith("/dispatches")) {
        return new Response(null, { status: opts.dispatchStatus ?? 204 });
      }
      return new Response("unexpected", { status: 500 });
    };
    return { fn: fn as unknown as typeof fetch, calls };
  }

  const digestRule: WorkflowRule = {
    key: "digest",
    workflow: "daily-digest-cron.yml",
    cadenceMinutes: 1440,
    slackMinutes: 120,
    safety: "writes",
    realRun: "any-completed",
  };

  it("dispatches a stale workflow once, with ref main and no inputs", async () => {
    const f = fakeFetch({ runs: [{ id: 1, created_at: ago(1600) }] });
    const out = await checkWorkflow(digestRule, { GITHUB_TOKEN: "t" }, f.fn, NOW2);
    expect(out.dispatched).toBe(true);
    const posts = f.calls.filter((c) => c.method === "POST");
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toContain("/workflows/daily-digest-cron.yml/dispatches");
    expect(JSON.parse(String(posts[0].body))).toEqual({ ref: "main" });
  });

  it("does not dispatch a fresh workflow", async () => {
    const f = fakeFetch({ runs: [{ id: 1, created_at: ago(100) }] });
    const out = await checkWorkflow(digestRule, { GITHUB_TOKEN: "t" }, f.fn, NOW2);
    expect(out.dispatched).toBe(false);
    expect(f.calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });

  it("skips a deliberately disabled workflow without even reading its runs", async () => {
    const f = fakeFetch({ state: "disabled_manually", runs: [{ id: 1, created_at: ago(5000) }] });
    const out = await checkWorkflow(digestRule, { GITHUB_TOKEN: "t" }, f.fn, NOW2);
    expect(out.dispatched).toBe(false);
    expect(out.state).toBe("disabled_manually");
    expect(f.calls.some((c) => c.url.includes("/runs?per_page="))).toBe(false);
    expect(f.calls.filter((c) => c.method === "POST")).toHaveLength(0);
  });

  it("does not dispatch while a run is in progress", async () => {
    const f = fakeFetch({ runs: [{ id: 1, status: "in_progress", conclusion: null, created_at: ago(3000) }] });
    const out = await checkWorkflow(digestRule, { GITHUB_TOKEN: "t" }, f.fn, NOW2);
    expect(out.dispatched).toBe(false);
  });

  it("surfaces a dispatch failure instead of reporting a dispatch", async () => {
    const f = fakeFetch({ runs: [{ id: 1, created_at: ago(1600) }], dispatchStatus: 422 });
    await expect(checkWorkflow(digestRule, { GITHUB_TOKEN: "t" }, f.fn, NOW2)).rejects.toThrow(/HTTP 422/);
  });

  it("surfaces a runs-listing failure", async () => {
    const f = fakeFetch({ runsStatus: 500 });
    await expect(checkWorkflow(digestRule, { GITHUB_TOKEN: "t" }, f.fn, NOW2)).rejects.toThrow(/list runs failed: HTTP 500/);
  });

  it("ingest: a green run whose Ingest Jobs were skipped is not fresh, so it still dispatches", async () => {
    const ingestRule = FALLBACK_WORKFLOWS.find((r) => r.key === "ingest")!;
    const f = fakeFetch({
      runs: [
        { id: 2, status: "completed", conclusion: "success", created_at: ago(30) },
        { id: 1, status: "completed", conclusion: "success", created_at: ago(400) },
      ],
      jobsByRun: {
        2: [{ name: "Ingest Jobs (Shard 1-of-12)", status: "completed", conclusion: "skipped" }],
        1: [{ name: "Ingest Jobs (Shard 1-of-12)", status: "completed", conclusion: "success" }],
      },
    });
    const out = await checkWorkflow(ingestRule, { GITHUB_TOKEN: "t" }, f.fn, NOW2);
    expect(out.dispatched).toBe(true);
  });

  it("ingest: a recent run that did the work blocks the fallback", async () => {
    const ingestRule = FALLBACK_WORKFLOWS.find((r) => r.key === "ingest")!;
    const f = fakeFetch({
      runs: [{ id: 1, status: "completed", conclusion: "success", created_at: ago(60) }],
      jobsByRun: { 1: [{ name: "Ingest Jobs (Shard 1-of-12)", status: "completed", conclusion: "success" }] },
    });
    const out = await checkWorkflow(ingestRule, { GITHUB_TOKEN: "t" }, f.fn, NOW2);
    expect(out.dispatched).toBe(false);
  });
});

describe("checkAll", () => {
  const NOW3 = Date.parse("2026-12-12T10:00:00Z");
  const ruleA: WorkflowRule = { key: "a", workflow: "a.yml", cadenceMinutes: 60, slackMinutes: 30, safety: "writes", realRun: "any-completed" };
  const ruleB: WorkflowRule = { key: "b", workflow: "b.yml", cadenceMinutes: 60, slackMinutes: 30, safety: "writes", realRun: "any-completed" };

  it("one workflow's failure never stops the others, and the failure is reported not swallowed", async () => {
    const calls: string[] = [];
    const fn = (async (url: string | URL | Request, init?: RequestInit) => {
      const u = String(url);
      calls.push(u);
      if (u.endsWith("/dispatches")) return new Response(null, { status: init?.method === "POST" ? 204 : 500 });
      if (u.includes("/workflows/a.yml") && u.includes("/runs?")) return new Response("boom", { status: 500 });
      if (u.includes("/workflows/a.yml")) return new Response(JSON.stringify({ state: "active" }), { status: 200 });
      if (u.includes("/workflows/b.yml") && u.includes("/runs?"))
        return new Response(JSON.stringify({ workflow_runs: [] }), { status: 200 });
      if (u.includes("/workflows/b.yml")) return new Response(JSON.stringify({ state: "active" }), { status: 200 });
      return new Response("unexpected", { status: 500 });
    }) as unknown as typeof fetch;

    const out = await checkAll({ GITHUB_TOKEN: "t" }, fn, NOW3, [ruleA, ruleB]);
    expect(out).toHaveLength(2);
    expect(out[0].error).toMatch(/HTTP 500/);
    expect(out[0].dispatched).toBe(false);
    expect(out[1].dispatched).toBe(true);
  });

  it("reports a disabled workflow as skipped rather than as a failed dispatch", async () => {
    const fn = (async (url: string | URL | Request) => {
      const u = String(url);
      if (u.includes("/workflows/")) return new Response(JSON.stringify({ state: "disabled_manually" }), { status: 200 });
      return new Response("unexpected", { status: 500 });
    }) as unknown as typeof fetch;
    const out = await checkAll({ GITHUB_TOKEN: "t" }, fn, NOW3, [ruleA]);
    expect(out[0].dispatched).toBe(false);
    expect(out[0].error).toBeUndefined();
    expect(out[0].state).toBe("disabled_manually");
  });
});
