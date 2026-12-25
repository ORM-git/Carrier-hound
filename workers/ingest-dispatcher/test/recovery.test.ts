import { describe, expect, it, vi } from "vitest";
import { readConfig, recoveryDecision, recoverUnfinishedSlice, type RunRow } from "../src/index";

const now = Date.parse("2026-12-25T17:00:00Z");
const at = (minutesAgo: number) => new Date(now - minutesAgo * 60_000).toISOString();

const row = (minutesAgo: number, shard: number, sourcesLeft: number, stoppedBy: string | null = "deadline"): RunRow => ({
  started_at: at(minutesAgo),
  per_source_counts: {
    coverage: {
      shard_id: shard,
      shard_progress: { shard_id: shard, sources_left: sourcesLeft, stopped_by: stoppedBy, complete: stoppedBy === null },
    },
  },
});

describe("recovery decision", () => {
  it("dispatches a fire for a shard that stopped on the deadline with jobs left", () => {
    const d = recoveryDecision([row(5, 7, 522)], now);
    expect(d.action).toBe("dispatch");
    if (d.action === "dispatch") {
      expect(d.shard).toBe(7);
      expect(d.sourcesLeft).toBe(522);
    }
  });

  it("does not dispatch when the slice finished", () => {
    expect(recoveryDecision([row(5, 7, 0)], now).action).toBe("skip");
    expect(recoveryDecision([row(5, 7, 522, null)], now).action).toBe("skip");
  });

  it("does not dispatch when the last attempt left no fewer jobs behind", () => {
    // Same shard, same backlog: a second fire would repeat the same slice forever.
    const d = recoveryDecision([row(5, 7, 522), row(125, 7, 522)], now);
    expect(d.action).toBe("skip");
    expect(d.action === "skip" ? d.reason : "").toMatch(/no progress/);
  });

  it("dispatches when the backlog is smaller than last time", () => {
    const d = recoveryDecision([row(5, 7, 300), row(125, 7, 522)], now);
    expect(d.action).toBe("dispatch");
  });

  it("ignores a stale unfinished slice", () => {
    expect(recoveryDecision([row(400, 7, 522)], now, 180).action).toBe("skip");
  });

  it("ignores rows with no usable coverage block", () => {
    const junk: RunRow[] = [
      { started_at: "not a date", per_source_counts: { coverage: { shard_id: 3 } } },
      { per_source_counts: { coverage: { shard_progress: { stopped_by: "deadline", sources_left: 4 } } } },
      row(5, 7, 522),
    ];
    const d = recoveryDecision(junk, now);
    expect(d.action).toBe("dispatch");
    if (d.action === "dispatch") expect(d.shard).toBe(7);
  });
});

describe("recovery dispatch", () => {
  const rows = [row(5, 7, 522)];
  const fetchFor = (rowsBody: unknown, onDispatch: (body: unknown) => void) =>
    vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes("/ingest_runs")) return new Response(JSON.stringify(rowsBody), { status: 200 });
      if (String(url).includes("/dispatches")) {
        onDispatch(JSON.parse(String(init?.body ?? "{}")));
        return new Response(null, { status: 204 });
      }
      return new Response(JSON.stringify({ workflow_runs: [] }), { status: 200 });
    });

  it("does nothing at all when the flag is off", async () => {
    const seen: unknown[] = [];
    const f = fetchFor(rows, (b) => seen.push(b));
    const cfg = readConfig({ GITHUB_TOKEN: "t", SUPABASE_URL: "https://db.test", SUPABASE_SERVICE_ROLE_KEY: "k" });
    const d = await recoverUnfinishedSlice(f as never, cfg, now);
    expect(d.action).toBe("skip");
    expect(seen).toHaveLength(0);
  });

  it("dispatches ingest.yml asking for the shard, when the flag is on", async () => {
    const seen: Array<Record<string, unknown>> = [];
    const f = fetchFor(rows, (b) => seen.push(b as Record<string, unknown>));
    const cfg = readConfig({ GITHUB_TOKEN: "t", SUPABASE_URL: "https://db.test", SUPABASE_SERVICE_ROLE_KEY: "k", RECOVERY_ENABLED: "true" });
    const d = await recoverUnfinishedSlice(f as never, cfg, now);
    expect(d.action).toBe("dispatch");
    expect(seen).toHaveLength(1);
    const inputs = (seen[0] as { inputs?: Record<string, string> }).inputs ?? {};
    expect(inputs.shard).toBe("7");
    expect(inputs.fire).toBe("17 0-23/2 * * *");
  });

  it("does not dispatch when the database cannot be read", async () => {
    const f = vi.fn(async () => new Response("nope", { status: 500 }));
    const cfg = readConfig({ GITHUB_TOKEN: "t", SUPABASE_URL: "https://db.test", SUPABASE_SERVICE_ROLE_KEY: "k", RECOVERY_ENABLED: "true" });
    const d = await recoverUnfinishedSlice(f as never, cfg, now);
    expect(d.action).toBe("skip");
    expect(d.action === "skip" ? d.reason : "").toMatch(/no run records/);
  });
});
