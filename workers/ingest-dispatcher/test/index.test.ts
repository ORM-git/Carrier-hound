import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  DECLARED_FIRES,
  decideFire,
  dispatchInputs,
  dueFires,
  firesAt,
  readConfig,
  runFire,
  type DeclaredFire,
  type RunInfo,
} from "../src/index";

const cfg = readConfig({ GITHUB_TOKEN: "t" });
const at = (iso: string) => Date.parse(iso);
const run = (id: number, createdAt: string, status = "completed", event = "schedule"): RunInfo => ({
  id,
  status,
  conclusion: status === "completed" ? "success" : null,
  created_at: createdAt,
  event,
});

describe("declared fires", () => {
  it("matches the 20:00 full fire and nothing else at that minute", () => {
    const fires = firesAt(at("2026-12-11T20:00:00Z"));
    expect(fires).toHaveLength(1);
    expect(fires[0]).toMatchObject({ workflow: "ingest.yml", cron: "0 20 * * *", profile: "full" });
  });

  it("matches a light fire at :17 inside the declared hours", () => {
    const fires = firesAt(at("2026-12-11T05:17:00Z"));
    expect(fires).toHaveLength(1);
    expect(fires[0]).toMatchObject({ workflow: "ingest.yml", cron: "17 1-17 * * *", profile: "light", hour: 5 });
  });

  it("does not fire a light run outside 01:00-17:00 UTC", () => {
    expect(firesAt(at("2026-12-11T18:17:00Z"))).toHaveLength(0);
    expect(firesAt(at("2026-12-11T00:17:00Z"))).toHaveLength(0);
  });

  it("matches python-ingest at :47 on its four-hourly hours only", () => {
    expect(firesAt(at("2026-12-11T02:47:00Z"))).toMatchObject([{ workflow: "python-ingest.yml", cron: "47 2-23/4 * * *" }]);
    expect(firesAt(at("2026-12-11T04:47:00Z"))).toHaveLength(0);
  });

  it("does nothing on a tick that matches no declared fire", () => {
    expect(firesAt(at("2026-12-11T03:00:00Z"))).toHaveLength(0);
    expect(firesAt(at("2026-12-11T03:52:00Z"))).toHaveLength(0);
  });
});

describe("the schedule copy cannot drift from the workflow files", () => {
  const repoRoot = path.resolve(__dirname, "../../..");
  const cronsIn = (file: string) =>
    Array.from(readFileSync(path.join(repoRoot, ".github/workflows", file), "utf8").matchAll(/- cron: '([^']+)'/g)).map((m) => m[1]);

  it("ingest.yml declares exactly the cron expressions the worker carries", () => {
    const declared = new Set(DECLARED_FIRES.filter((f) => f.workflow === "ingest.yml").map((f) => f.cron));
    expect(Array.from(declared).sort()).toEqual(cronsIn("ingest.yml").sort());
  });

  it("python-ingest.yml declares exactly the cron expressions the worker carries", () => {
    const declared = new Set(DECLARED_FIRES.filter((f) => f.workflow === "python-ingest.yml").map((f) => f.cron));
    expect(Array.from(declared).sort()).toEqual(cronsIn("python-ingest.yml").sort());
  });

  it("radar-refresh-cron.yml declares exactly the cron expressions the worker carries", () => {
    const declared = new Set(DECLARED_FIRES.filter((f) => f.workflow === "radar-refresh-cron.yml").map((f) => f.cron));
    expect(Array.from(declared).sort()).toEqual(cronsIn("radar-refresh-cron.yml").sort());
  });

  it("every declared fire has a valid UTC minute and hour", () => {
    for (const fire of DECLARED_FIRES) {
      expect(fire.minute).toBeGreaterThanOrEqual(0);
      expect(fire.minute).toBeLessThan(60);
      expect(fire.hour).toBeGreaterThanOrEqual(0);
      expect(fire.hour).toBeLessThan(24);
    }
  });
});

describe("due fires inside a window", () => {
  it("serves the 03:15 radar slot on a tick that arrives a minute late", () => {
    const due = dueFires(at("2026-12-11T03:16:00Z"), 10);
    expect(due).toHaveLength(1);
    expect(due[0].fire).toMatchObject({ workflow: "radar-refresh-cron.yml", minute: 15, hour: 3 });
    expect(new Date(due[0].fireTimeMs).toISOString()).toBe("2026-12-11T03:15:00.000Z");
  });

  it("still serves the slot on a tick five minutes late, with the slot time not the tick time", () => {
    const due = dueFires(at("2026-12-11T03:20:30Z"), 10);
    expect(due.map((d) => new Date(d.fireTimeMs).toISOString())).toEqual([
      "2026-12-11T03:15:00.000Z",
      "2026-12-11T03:17:00.000Z",
    ]);
    expect(due[0].fire).toMatchObject({ workflow: "radar-refresh-cron.yml" });
  });

  it("never serves a slot that has not happened yet", () => {
    expect(dueFires(at("2026-12-11T03:10:00Z"), 10)).toHaveLength(0);
  });

  it("serves a slot exactly once on the tick that lands on it", () => {
    expect(dueFires(at("2026-12-11T03:15:00Z"), 10)).toHaveLength(1);
  });

  it("returns slots oldest first so a backlog is served in order", () => {
    const due = dueFires(at("2026-12-11T03:20:00Z"), 20);
    const times = due.map((d) => d.fireTimeMs);
    expect(times).toEqual([...times].sort((a, b) => a - b));
    expect(due.map((d) => d.fire.workflow)).toEqual(["radar-refresh-cron.yml", "ingest.yml"]);
  });

  it("refuses an unreadable tick or a nonsense window rather than guessing", () => {
    expect(dueFires(Number.NaN, 10)).toHaveLength(0);
    expect(dueFires(at("2026-12-11T03:15:00Z"), 0)).toHaveLength(0);
  });
});

describe("idempotency", () => {
  const full: DeclaredFire = { workflow: "ingest.yml", cron: "0 20 * * *", minute: 0, hour: 20, profile: "full" };
  const fireTime = at("2026-12-11T20:00:00Z");

  it("skips when a run already exists for this fire, whoever created it", () => {
    const decision = decideFire(full, [run(900, "2026-12-11T20:00:20Z")], fireTime, 20, true);
    expect(decision.action).toBe("skip");
    expect(decision.action === "skip" && decision.reason).toContain("run 900");
  });

  it("recognises a run created just before the fire minute", () => {
    const decision = decideFire(full, [run(901, "2026-12-11T19:58:00Z")], fireTime, 20, true);
    expect(decision.action).toBe("skip");
  });

  it("does not treat an older run as this fire", () => {
    const decision = decideFire(full, [run(902, "2026-12-11T18:00:00Z")], fireTime, 20, true);
    expect(decision.action).toBe("dispatch");
  });

  it("does not stack a fire on top of a run that is still going", () => {
    const decision = decideFire(full, [run(903, "2026-12-11T14:00:00Z", "in_progress")], fireTime, 20, true);
    expect(decision.action).toBe("skip");
    expect(decision.action === "skip" && decision.reason).toContain("in_progress");
  });

  it("skips on an unreadable fire time rather than guessing", () => {
    expect(decideFire(full, [], Number.NaN, 20, true).action).toBe("skip");
  });
});

describe("light fires wait for the workflow to be able to reproduce them", () => {
  const light: DeclaredFire = { workflow: "ingest.yml", cron: "17 1-17 * * *", minute: 17, hour: 5, profile: "light" };
  const fireTime = at("2026-12-11T05:17:00Z");

  it("is refused while LIGHT_FIRES_ENABLED is off, and says why", () => {
    const decision = decideFire(light, [], fireTime, 20, false);
    expect(decision.action).toBe("skip");
    expect(decision.action === "skip" && decision.reason).toContain("github.event.schedule");
  });

  it("dispatches the fire input once it is enabled", () => {
    const decision = decideFire(light, [], fireTime, 20, true);
    expect(decision).toMatchObject({ action: "dispatch", inputs: { fire: "17 1-17 * * *" } });
  });
});

describe("dispatch inputs are the scheduled fire's own", () => {
  it("a full ingest fire carries no inputs", () => {
    expect(dispatchInputs({ workflow: "ingest.yml", cron: "0 22 * * *", minute: 0, hour: 22, profile: "full" })).toEqual({});
  });

  it("python-ingest gets the same inputs the existing watchdog proves work", () => {
    expect(dispatchInputs({ workflow: "python-ingest.yml", cron: "47 2-23/4 * * *", minute: 47, hour: 2, profile: "python" })).toEqual({
      cohort: "both",
      mode: "write-production-expire",
      confirm: "WRITE PRODUCTION AND EXPIRE",
      watchdog: true,
    });
  });
});

describe("runFire", () => {
  const full: DeclaredFire = { workflow: "ingest.yml", cron: "0 20 * * *", minute: 0, hour: 20, profile: "full" };
  const fireTime = at("2026-12-11T20:00:00Z");

  it("dispatches when no run exists and records one line", async () => {
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes("/runs?")) return new Response(JSON.stringify({ workflow_runs: [] }), { status: 200 });
      expect(init?.method).toBe("POST");
      expect(JSON.parse(String(init?.body))).toEqual({ ref: "main", inputs: {} });
      return new Response(null, { status: 204 });
    }) as unknown as typeof fetch;
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const decision = await runFire(fetchFn, cfg, full, fireTime);
    expect(decision.action).toBe("dispatch");
    expect(log.mock.calls[0][0]).toContain("-> dispatched");
    log.mockRestore();
  });

  it("records a failed dispatch and does not throw or retry", async () => {
    const calls: string[] = [];
    const fetchFn = vi.fn(async (url: string) => {
      calls.push(String(url));
      if (String(url).includes("/runs?")) return new Response(JSON.stringify({ workflow_runs: [] }), { status: 200 });
      return new Response("boom", { status: 500 });
    }) as unknown as typeof fetch;
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await expect(runFire(fetchFn, cfg, full, fireTime)).resolves.toMatchObject({ action: "dispatch" });
    expect(log.mock.calls[0][0]).toContain("DISPATCH FAILED");
    expect(calls.filter((c) => c.includes("/dispatches"))).toHaveLength(1);
    log.mockRestore();
  });

  it("records why it could not read recent runs instead of dispatching blind", async () => {
    const fetchFn = vi.fn(async () => new Response("nope", { status: 403 })) as unknown as typeof fetch;
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await runFire(fetchFn, cfg, full, fireTime);
    expect(log.mock.calls[0][0]).toContain("could not read recent runs");
    log.mockRestore();
  });
});

describe("config", () => {
  it("refuses to run without a token", () => {
    expect(() => readConfig({})).toThrow(/GITHUB_TOKEN/);
  });

  it("rejects an idempotency window outside the sane range", () => {
    expect(() => readConfig({ GITHUB_TOKEN: "t", IDEMPOTENCY_MINUTES: "2" })).toThrow(/IDEMPOTENCY_MINUTES/);
    expect(() => readConfig({ GITHUB_TOKEN: "t", IDEMPOTENCY_MINUTES: "500" })).toThrow(/IDEMPOTENCY_MINUTES/);
  });

  it("defaults light fires to off", () => {
    expect(readConfig({ GITHUB_TOKEN: "t" }).lightFiresEnabled).toBe(false);
  });
});
