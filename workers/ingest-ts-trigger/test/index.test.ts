import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import worker, {
  checkAll,
  checkAndDispatch,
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
  it("treats an empty runs read as unknown regardless of elapsed time", () => {
    const staleMinutes = 270;
    for (const elapsedMinutes of [0, staleMinutes, 24 * 60]) {
      expect(decide([], new Set(), NOW + elapsedMinutes * 60000, staleMinutes)).toEqual({
        action: "none",
        reason: "the runs list came back empty, so the run state is unknown; not dispatching",
      });
    }
  });
  it("does nothing when the only real run is still in progress past the stale threshold", () => {
    const active = run(1, 400, "in_progress", null);
    expect(decide([active], new Set([active.id]), NOW, 270).action).toBe("none");
  });
  it("does nothing when a run is queued or in progress", () => {
    expect(decide([run(1, 10, "in_progress", null), run(2, 600)], new Set([2]), NOW, 270).action).toBe("none");
    expect(decide([run(1, 10, "queued", null)], new Set(), NOW, 270).action).toBe("none");
  });
  it("does nothing when the last real run is recent", () => {
    expect(decide([run(1, 100)], new Set([1]), NOW, 270).action).toBe("none");
  });
  it("dispatches when the last real run is stale and completed", () => {
    const d = decide([run(1, 400)], new Set([1]), NOW, 270);
    expect(d).toMatchObject({ action: "dispatch", ageMinutes: 400 });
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

// Row 502: an empty runs read looked like "nothing is running", so the worker dispatched ingest.yml over a live run and
// GitHub cancelled the pending one. The cron runs checkAll; checkAndDispatch and decide() are the older single-workflow
// entry with the same rule. Every read here is made up: no cell calls GitHub.
describe("ingest.yml when the runs list cannot be trusted", () => {
  const env = { GITHUB_TOKEN: "tok" };
  const ingest = FALLBACK_WORKFLOWS.filter((r) => r.key === "ingest");
  const digest = FALLBACK_WORKFLOWS.filter((r) => r.key === "daily-digest");
  beforeEach(() => {
    vi.spyOn(console, "log").mockImplementation(() => {});
    vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** One GitHub: the workflow is enabled, every run's jobs are real, and `runsRead` answers the runs list. */
  function github(runsRead: () => Response | Promise<Response>) {
    const posts: { url: string; body: unknown }[] = [];
    const fn = (async (url: unknown, init: RequestInit = {}) => {
      const u = String(url);
      if (init.method === "POST") {
        posts.push({ url: u, body: JSON.parse(String(init.body)) });
        return new Response(null, { status: 204 });
      }
      if (u.includes("/jobs?")) return Response.json({ jobs: okJob });
      return u.includes("/runs?") ? runsRead() : Response.json({ state: "active" });
    }) as typeof fetch;
    return { fn, posts };
  }
  const listing = (...runs: unknown[]) => github(() => Response.json({ workflow_runs: runs }));

  it("an empty runs read does not dispatch, and says the run state is unknown", async () => {
    const live = listing();
    const [outcome] = await checkAll(env, live.fn, NOW, ingest);
    expect(live.posts, "the cron dispatched ingest.yml on an empty runs read").toEqual([]);
    expect(outcome.dispatched).toBe(false);
    expect(outcome.decision.action).toBe("none");
    expect(outcome.decision.reason).toContain("unknown");
    expect(console.log).toHaveBeenCalledWith(expect.stringContaining("the run state is unknown"));

    const single = listing();
    const decision = await checkAndDispatch(env, single.fn, NOW);
    expect(single.posts, "the single-workflow entry dispatched on an empty runs read").toEqual([]);
    expect(decision.action).toBe("none");
    expect(decision.reason).toContain("unknown");
  });

  it("decides again on the next tick, once the list can be read", async () => {
    let tick = 0;
    const { fn, posts } = github(() => Response.json({ workflow_runs: tick++ === 0 ? [] : [run(1, 400)] }));
    await checkAll(env, fn, NOW, ingest);
    expect(posts, "the empty tick dispatched").toHaveLength(0);
    await checkAll(env, fn, NOW, ingest);
    expect(posts, "the readable tick did not dispatch a late workflow").toHaveLength(1);
  });

  it.each<[string, () => Response | Promise<Response>, RegExp]>([
    ["throws", () => Promise.reject(new Error("socket closed")), /socket closed/],
    ["answers HTTP 500", () => new Response("no", { status: 500 }), /list runs failed: HTTP 500/],
    ["has no runs list in its body", () => Response.json({ message: "try later" }), /unexpected response shape/],
    ["is not JSON", () => new Response("<html>"), /JSON/],
  ])("a runs read that %s does not dispatch, and says why", async (_how, runsRead, why) => {
    const live = github(runsRead);
    const outcomes = await checkAll(env, live.fn, NOW, [...ingest, ...digest]);
    expect(live.posts, "a failed runs read dispatched a workflow").toEqual([]);
    for (const outcome of outcomes) {
      expect(outcome.decision.action).toBe("none");
      expect(outcome.decision.reason, "the outcome does not say that the read failed").toMatch(why);
    }
    const single = github(runsRead);
    await expect(checkAndDispatch(env, single.fn, NOW)).rejects.toThrow(why);
    expect(single.posts).toEqual([]);
  });

  it.each(["queued", "in_progress", "waiting", "pending"])("a run that is %s suppresses the dispatch", async (status) => {
    const runs = [run(2, 5, status, null), run(1, 400)];
    const live = listing(...runs);
    const [outcome] = await checkAll(env, live.fn, NOW, ingest);
    expect(live.posts, `the cron dispatched over a run that is ${status}`).toEqual([]);
    expect(outcome.decision.reason).toBe(`run 2 is ${status}`);
    expect(decide(runs, new Set([1]), NOW, 270)).toEqual({ action: "none", reason: `run 2 is ${status}` });
  });

  it("a quiet window with a stale real run still dispatches, once, on main", async () => {
    const wanted = [{ url: expect.stringMatching(/\/workflows\/ingest\.yml\/dispatches$/), body: { ref: "main" } }];
    const live = listing(run(1, 400));
    await checkAll(env, live.fn, NOW, ingest);
    expect(live.posts, "the cron no longer starts a late ingest").toEqual(wanted);
    const single = listing(run(1, 400));
    await checkAndDispatch(env, single.fn, NOW);
    expect(single.posts, "the single-workflow entry no longer starts a late ingest").toEqual(wanted);
  });

  it("a list with runs but no real ingest run still dispatches", async () => {
    const { fn, posts } = listing(run(2, 30, "completed", "cancelled"), run(1, 60, "completed", "cancelled"));
    const [outcome] = await checkAll(env, ((url: unknown, init?: RequestInit) =>
      String(url).includes("/jobs?") ? Promise.resolve(Response.json({ jobs: [] })) : fn(url as string, init)) as typeof fetch, NOW, ingest);
    expect(posts).toHaveLength(1);
    expect(outcome.decision.reason).toBe("no real ingest run in the recent window");
  });

  it("an unreadable run timestamp still does not dispatch", async () => {
    const bad = { ...run(1, 400), created_at: "bad" };
    const live = listing(bad);
    const outcomes = await checkAll(env, live.fn, NOW, [...ingest, ...digest]);
    expect(live.posts, "a bad timestamp was read as a stale run").toEqual([]);
    for (const { decision } of outcomes) expect(decision.reason).toBe("unreadable run timestamp; not dispatching");
    expect(decide([bad], new Set([1]), NOW, 270).action, "a bad timestamp was read as a stale run").toBe("none");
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

  // 30 Dec 2026: the drift check sat on GitHub's scheduler with the reason "a missed fire costs one interval and the
  // next one covers it". Its own run history says otherwise - 27 runs since 23 Dec, median gap 6.5 hours against a
  // `*/15` cron, so a missed fire cost up to ten hours of drift coverage. It is the worker's to drive now, and this
  // cell is what keeps it there: a later tidy-up that moves it back has to delete a failing test rather than edit a
  // comment nobody reads.
  it("drives the deploy drift check, because GitHub never delivered its 15-minute cron", () => {
    const entry = FALLBACK_WORKFLOWS.find((r) => r.workflow === "deploy-drift.yml");
    expect(entry, "deploy-drift.yml is not on the worker's list").toBeTruthy();
    expect(entry!.cadenceMinutes, "the cadence must be the cron the file declares").toBe(15);
    expect(entry!.safety, "a production-vs-main comparison writes nothing").toBe("read");
    expect("deploy-drift.yml" in ON_GITHUB_SCHEDULER, "it is on both lists or back on GitHub's alone").toBe(false);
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
