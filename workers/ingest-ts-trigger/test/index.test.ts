import { describe, it, expect, vi } from "vitest";
import worker, { checkAndDispatch, decide, runIsReal, readConfig } from "../src/index";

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
