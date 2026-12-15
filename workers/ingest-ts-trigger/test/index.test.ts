import { describe, it, expect, vi } from "vitest";
import worker, {
  checkAndDispatch,
  decide,
  decideWorkflow,
  dispatchBody,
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
  it("has no dispatch surface over HTTP: only a read-only /version", async () => {
    // The worker's only HTTP surface is /version, added so the deployed commit can be asked for
    // rather than inferred from dispatch timings. Nothing over HTTP can dispatch a workflow.
    const version = await worker.fetch(new Request("https://worker.test/version"), {} as any);
    expect(version.status).toBe(200);
    for (const path of ["/", "/dispatch", "/run", "/ingest", "/version/dispatch"]) {
      expect((await worker.fetch(new Request(`https://worker.test${path}`), {} as any)).status).toBe(404);
    }
    const post = await worker.fetch(new Request("https://worker.test/version", { method: "POST" }), {} as any);
    expect(post.status).toBe(200); // a read-only answer; POST changes nothing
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

describe("registry invariants", () => {
  it("a backstop waits one slack past the cadence, never more than half a cadence", () => {
    for (const rule of FALLBACK_WORKFLOWS) {
      expect(rule.slackMinutes).toBeLessThanOrEqual(Math.max(720, Math.round(rule.cadenceMinutes / 2)));
    }
  });

  it("python-ingest's backstop is seven hours, not eight", () => {
    const python = FALLBACK_WORKFLOWS.find((r) => r.key === "python-ingest")!;
    expect(python.cadenceMinutes + python.slackMinutes).toBe(420);
  });
});

describe("dispatchBody", () => {
  const rule = (over: Partial<WorkflowRule> = {}): WorkflowRule => ({
    key: "ingest",
    workflow: "ingest.yml",
    cadenceMinutes: 120,
    slackMinutes: 30,
    safety: "writes",
    realRun: "ingest-jobs",
    ...over,
  });

  it("names the fire it replaces, so the run is treated as that scheduled fire", () => {
    expect(JSON.parse(dispatchBody(rule({ fireCron: "17 0-23/2 * * *" }), "main"))).toEqual({
      ref: "main",
      inputs: { fire: "17 0-23/2 * * *" },
    });
  });

  it("stays a bare dispatch for a rule with no cron", () => {
    expect(JSON.parse(dispatchBody(rule({ key: "source-health", workflow: "source-health-cron.yml" }), "main"))).toEqual({ ref: "main" });
  });

  it("every rule that needs its guards to run names a cron", () => {
    // ingest.yml's DB connection pre-flight and recent-run guard only run when the run is a scheduled fire.
    const ingest = FALLBACK_WORKFLOWS.find((r) => r.workflow === "ingest.yml");
    expect(ingest?.fireCron).toBe("17 0-23/2 * * *");
  });
});
