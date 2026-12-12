import { describe, it, expect, vi } from "vitest";
import worker, {
  checkAndDispatch,
  checkAll,
  checkWorkflow,
  decide,
  decideWorkflow,
  FALLBACK_WORKFLOWS,
  ON_GITHUB_SCHEDULER,
  runIsReal,
  readConfig,
  readWorkerConfig,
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

  it("holds the same line when an older successful run is also in the window, which is the production shape", () => {
    // In production freshRunIds is never empty for these rules: any earlier success is in it. The decision must
    // still be made on the NEWEST run, or a failing workflow gets dispatched on every tick instead of per cadence.
    const d = decideWorkflow(rule(), [run(1, 30, "completed", "failure"), run(2, 5000, "completed", "success")], new Set([2]), NOW);
    expect(d.action).toBe("none");
    expect(d.reason).toContain("1");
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

const okBody = (body: unknown, status = 200) => ({ ok: status >= 200 && status < 300, status, json: async () => body }) as any;

describe("checkWorkflow", () => {
  const env = { GITHUB_TOKEN: "t" };
  const rule = (): WorkflowRule => ({
    key: "logo",
    workflow: "company-logo-repair.yml",
    cadenceMinutes: 30,
    slackMinutes: 30,
    safety: "writes",
    realRun: "any-completed",
  });

  it("skips a deliberately disabled workflow without listing runs and without dispatching", async () => {
    const calls: string[] = [];
    const fetchMock = vi.fn(async (url: any) => {
      calls.push(String(url));
      return okBody({ state: "disabled_manually" });
    });
    const out = await checkWorkflow(rule(), env, fetchMock as any, NOW);
    expect(out.state).toBe("disabled_manually");
    expect(out.dispatched).toBe(false);
    expect(calls).toHaveLength(1);
    expect(calls[0]).toContain("/workflows/company-logo-repair.yml");
    expect(calls.some((c) => c.includes("/dispatches"))).toBe(false);
    expect(calls.some((c) => c.includes("/runs"))).toBe(false);
  });

  it("treats a workflow disabled by inactivity the same way", async () => {
    const fetchMock = vi.fn(async () => okBody({ state: "disabled_inactivity" }));
    const out = await checkWorkflow(rule(), env, fetchMock as any, NOW);
    expect(out.dispatched).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  const dispatchHarness = (opts: { dispatchStatus?: number } = {}) => {
    const calls: Array<{ url: string; init?: any }> = [];
    const fetchMock = vi.fn(async (url: any, init?: any) => {
      calls.push({ url: String(url), init });
      if (String(url).endsWith("/workflows/company-logo-repair.yml")) return okBody({ state: "active" });
      if (String(url).includes("/runs?")) {
        return okBody({ workflow_runs: [{ id: 7, status: "completed", conclusion: "success", created_at: new Date(NOW - 90 * 60000).toISOString() }] });
      }
      if (String(url).endsWith("/dispatches")) return okBody({}, opts.dispatchStatus ?? 204);
      throw new Error(`unexpected request ${url}`);
    });
    return { calls, fetchMock };
  };

  it("dispatches an idle, late workflow with ref main and reports it", async () => {
    const { calls, fetchMock } = dispatchHarness();
    const out = await checkWorkflow(rule(), env, fetchMock as any, NOW);
    expect(out.dispatched).toBe(true);
    const post = calls.find((c) => c.url.endsWith("/dispatches"))!;
    expect(post).toBeTruthy();
    expect(post.init.method).toBe("POST");
    expect(JSON.parse(post.init.body)).toEqual({ ref: "main" });
  });

  it("still dispatches when the legacy STALE_MINUTES value is unusable: it no longer gates every workflow", async () => {
    const { fetchMock } = dispatchHarness();
    const out = await checkWorkflow(rule(), { GITHUB_TOKEN: "t", STALE_MINUTES: "nonsense" }, fetchMock as any, NOW);
    expect(out.dispatched).toBe(true);
  });

  it("raises on a failed dispatch instead of retrying it inside the same tick", async () => {
    const { calls, fetchMock } = dispatchHarness({ dispatchStatus: 500 });
    await expect(checkWorkflow(rule(), env, fetchMock as any, NOW)).rejects.toThrow("dispatch failed: HTTP 500");
    expect(calls.filter((c) => c.url.endsWith("/dispatches"))).toHaveLength(1);
  });
});

describe("readWorkerConfig", () => {
  it("ignores STALE_MINUTES entirely", () => {
    expect(readWorkerConfig({ GITHUB_TOKEN: "t", STALE_MINUTES: "0" }, "x.yml").workflow).toBe("x.yml");
  });
  it("still refuses without a token", () => {
    expect(() => readWorkerConfig({}, "x.yml")).toThrow("Missing GITHUB_TOKEN secret");
  });
});

describe("checkAll", () => {
  it("one workflow's failure never stops the others", async () => {
    const good: WorkflowRule = { key: "good", workflow: "company-logo-repair.yml", cadenceMinutes: 30, slackMinutes: 30, safety: "writes", realRun: "any-completed" };
    const bad: WorkflowRule = { key: "bad", workflow: "broken.yml", cadenceMinutes: 30, slackMinutes: 30, safety: "writes", realRun: "any-completed" };
    const fetchMock = vi.fn(async (url: any, init?: any) => {
      const u = String(url);
      if (u.endsWith("/workflows/broken.yml")) return okBody({ message: "boom" }, 500);
      if (u.endsWith("/workflows/company-logo-repair.yml")) return okBody({ state: "active" });
      if (u.includes("/runs?")) return okBody({ workflow_runs: [{ id: 7, status: "completed", conclusion: "success", created_at: new Date(NOW - 90 * 60000).toISOString() }] });
      if (u.endsWith("/dispatches")) return okBody({}, 204);
      throw new Error(`unexpected request ${u}`);
    });
    const out = await checkAll({ GITHUB_TOKEN: "t" }, fetchMock as any, NOW, [bad, good]);
    expect(out).toHaveLength(2);
    expect(out[0].error).toContain("HTTP 500");
    expect(out[0].dispatched).toBe(false);
    expect(out[1].dispatched).toBe(true);
  });
});
