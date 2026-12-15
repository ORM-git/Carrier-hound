import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  DECLARED_FIRES,
  decideFire,
  dispatchInputs,
  firesAt,
  readConfig,
  runFire,
  type DeclaredFire,
  type RunInfo,
} from "../src/index";

// Every ingest fire is a light one now, so the dispatcher config these tests use has light fires enabled; a
// light fire with the flag off is refused by design, which the "light fires wait" suite covers separately.
const cfg = readConfig({ GITHUB_TOKEN: "t", LIGHT_FIRES_ENABLED: "true" });
const at = (iso: string) => Date.parse(iso);
const run = (id: number, createdAt: string, status = "completed", event = "schedule"): RunInfo => ({
  id,
  status,
  conclusion: status === "completed" ? "success" : null,
  created_at: createdAt,
  event,
});

describe("declared fires", () => {
  it("matches the 20:17 fire and nothing else at that minute", () => {
    const fires = firesAt(at("2026-12-11T20:17:00Z"));
    expect(fires).toHaveLength(1);
    expect(fires[0]).toMatchObject({
      workflow: "ingest.yml",
      cron: "17 0-23/2 * * *",
      profile: "light",
      hour: 20,
    });
  });

  it("fires twelve times a day, on the even hours only", () => {
    const perHour = Array.from(
      { length: 24 },
      (_, h) =>
        firesAt(at(`2026-12-11T${String(h).padStart(2, "0")}:17:00Z`)).filter(
          (f) => f.workflow === "ingest.yml"
        ).length
    );
    expect(perHour.filter((n) => n > 0)).toHaveLength(12);
    expect(perHour[0]).toBe(1);
    expect(perHour[1]).toBe(0);
  });

  it("matches a light fire at :17 inside the declared hours", () => {
    const fires = firesAt(at("2026-12-11T04:17:00Z"));
    expect(fires).toHaveLength(1);
    expect(fires[0]).toMatchObject({
      workflow: "ingest.yml",
      cron: "17 0-23/2 * * *",
      profile: "light",
      hour: 4,
    });
  });

  it("does not fire on an odd hour, at the wrong minute, or at the old full-fire time", () => {
    expect(firesAt(at("2026-12-11T03:17:00Z"))).toHaveLength(0);
    expect(firesAt(at("2026-12-11T04:00:00Z"))).toHaveLength(0);
    expect(firesAt(at("2026-12-11T20:00:00Z"))).toHaveLength(0);
  });

  it("matches python-ingest at :20 on its six-hourly hours only", () => {
    expect(firesAt(at("2026-12-11T00:20:00Z"))).toMatchObject([
      { workflow: "python-ingest.yml", cron: "20 0-23/6 * * *" },
    ]);
    expect(firesAt(at("2026-12-11T04:20:00Z"))).toHaveLength(0);
  });

  it("does nothing on a tick that matches no declared fire", () => {
    expect(firesAt(at("2026-12-11T03:00:00Z"))).toHaveLength(0);
    expect(firesAt(at("2026-12-11T03:52:00Z"))).toHaveLength(0);
  });
});

describe("the schedule copy cannot drift from the workflow files", () => {
  const repoRoot = path.resolve(__dirname, "../../..");
  const cronsIn = (file: string) =>
    Array.from(
      readFileSync(path.join(repoRoot, ".github/workflows", file), "utf8").matchAll(
        /- cron: '([^']+)'/g
      )
    ).map((m) => m[1]);

  it("ingest.yml declares exactly the cron expressions the worker carries", () => {
    const declared = new Set(
      DECLARED_FIRES.filter((f) => f.workflow === "ingest.yml").map((f) => f.cron)
    );
    expect(Array.from(declared).sort()).toEqual(cronsIn("ingest.yml").sort());
  });

  it("python-ingest.yml declares exactly the cron expressions the worker carries", () => {
    const declared = new Set(
      DECLARED_FIRES.filter((f) => f.workflow === "python-ingest.yml").map((f) => f.cron)
    );
    expect(Array.from(declared).sort()).toEqual(cronsIn("python-ingest.yml").sort());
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

describe("idempotency", () => {
  const full: DeclaredFire = {
    workflow: "ingest.yml",
    cron: "17 0-23/2 * * *",
    minute: 17,
    hour: 20,
    profile: "light",
  };
  const fireTime = at("2026-12-11T20:00:00Z");

  it("skips when a run already exists for this fire, whoever created it", () => {
    const decision = decideFire(full, [run(900, "2026-12-11T20:17:20Z")], fireTime, 20, true);
    expect(decision.action).toBe("skip");
    expect(decision.action === "skip" && decision.reason).toContain("run 900");
  });

  it("recognises a run created just before the fire minute", () => {
    const decision = decideFire(full, [run(901, "2026-12-11T20:15:00Z")], fireTime, 20, true);
    expect(decision.action).toBe("skip");
  });

  it("does not treat an older run as this fire", () => {
    const decision = decideFire(full, [run(902, "2026-12-11T18:17:00Z")], fireTime, 20, true);
    expect(decision.action).toBe("dispatch");
  });

  it("does not stack a fire on top of a run that is still going", () => {
    const decision = decideFire(
      full,
      [run(903, "2026-12-11T14:17:00Z", "in_progress")],
      fireTime,
      20,
      true
    );
    expect(decision.action).toBe("skip");
    expect(decision.action === "skip" && decision.reason).toContain("in_progress");
  });

  it("skips on an unreadable fire time rather than guessing", () => {
    expect(decideFire(full, [], Number.NaN, 20, true).action).toBe("skip");
  });
});

describe("light fires wait for the workflow to be able to reproduce them", () => {
  const light: DeclaredFire = {
    workflow: "ingest.yml",
    cron: "17 0-23/2 * * *",
    minute: 17,
    hour: 4,
    profile: "light",
  };
  const fireTime = at("2026-12-11T04:17:00Z");

  it("is refused while LIGHT_FIRES_ENABLED is off, and says why", () => {
    const decision = decideFire(light, [], fireTime, 20, false);
    expect(decision.action).toBe("skip");
    expect(decision.action === "skip" && decision.reason).toContain("github.event.schedule");
  });

  it("dispatches the fire input once it is enabled", () => {
    const decision = decideFire(light, [], fireTime, 20, true);
    expect(decision).toMatchObject({ action: "dispatch", inputs: { fire: "17 0-23/2 * * *" } });
  });
});

describe("dispatch inputs are the scheduled fire's own", () => {
  it("every ingest fire now carries the fire input, because every fire is a light one", () => {
    expect(
      dispatchInputs({
        workflow: "ingest.yml",
        cron: "17 0-23/2 * * *",
        minute: 17,
        hour: 22,
        profile: "light",
      })
    ).toEqual({
      fire: "17 0-23/2 * * *",
    });
  });

  it("python-ingest gets the same inputs the existing watchdog proves work", () => {
    expect(
      dispatchInputs({
        workflow: "python-ingest.yml",
        cron: "20 0-23/6 * * *",
        minute: 20,
        hour: 0,
        profile: "python",
      })
    ).toEqual({
      cohort: "both",
      mode: "write-production-expire",
      confirm: "WRITE PRODUCTION AND EXPIRE",
      watchdog: true,
    });
  });
});

describe("runFire", () => {
  const full: DeclaredFire = {
    workflow: "ingest.yml",
    cron: "17 0-23/2 * * *",
    minute: 17,
    hour: 20,
    profile: "light",
  };
  const fireTime = at("2026-12-11T20:00:00Z");

  it("dispatches when no run exists and records one line", async () => {
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      if (String(url).includes("/runs?"))
        return new Response(JSON.stringify({ workflow_runs: [] }), { status: 200 });
      expect(init?.method).toBe("POST");
      // A light fire names the cron it replaces, so the dispatched run behaves like that scheduled fire.
      expect(JSON.parse(String(init?.body))).toEqual({
        ref: "main",
        inputs: { fire: "17 0-23/2 * * *" },
      });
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
      if (String(url).includes("/runs?"))
        return new Response(JSON.stringify({ workflow_runs: [] }), { status: 200 });
      return new Response("boom", { status: 500 });
    }) as unknown as typeof fetch;
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    await expect(runFire(fetchFn, cfg, full, fireTime)).resolves.toMatchObject({
      action: "dispatch",
    });
    expect(log.mock.calls[0][0]).toContain("DISPATCH FAILED");
    expect(calls.filter((c) => c.includes("/dispatches"))).toHaveLength(1);
    log.mockRestore();
  });

  it("records why it could not read recent runs instead of dispatching blind", async () => {
    const fetchFn = vi.fn(
      async () => new Response("nope", { status: 403 })
    ) as unknown as typeof fetch;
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
    expect(() => readConfig({ GITHUB_TOKEN: "t", IDEMPOTENCY_MINUTES: "2" })).toThrow(
      /IDEMPOTENCY_MINUTES/
    );
    expect(() => readConfig({ GITHUB_TOKEN: "t", IDEMPOTENCY_MINUTES: "500" })).toThrow(
      /IDEMPOTENCY_MINUTES/
    );
  });

  it("defaults light fires to off", () => {
    expect(readConfig({ GITHUB_TOKEN: "t" }).lightFiresEnabled).toBe(false);
  });
});

describe("deployed ticks reach every declared fire", () => {
  /** Expand the simple cron shapes this worker uses: a minute list and an hour list with an optional step. */
  function expand(cron: string): Array<{ minute: number; hour: number }> {
    const [minSpec, hourSpec] = cron.trim().split(/\s+/);
    const minutes = minSpec.split(",").map(Number);
    const m = hourSpec.match(/^(\d+)-(\d+)\/(\d+)$/);
    const hours = m
      ? Array.from({ length: (Number(m[2]) - Number(m[1])) / Number(m[3]) + 1 }, (_, i) => Number(m[1]) + i * Number(m[3]))
      : hourSpec.split(",").map(Number);
    return minutes.flatMap((minute) => hours.map((hour) => ({ minute, hour })));
  }

  it("every declared fire lands on a minute and hour the worker is actually scheduled for", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const toml = fs.readFileSync(path.resolve(__dirname, "../wrangler.toml"), "utf8");
    const crons = [...toml.matchAll(/crons\s*=\s*\[([^\]]+)\]/g)]
      .flatMap((m) => [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]));
    expect(crons.length).toBeGreaterThan(0);
    const ticks = new Set(crons.flatMap(expand).map((t) => `${t.hour}:${t.minute}`));
    const unreachable = DECLARED_FIRES.filter((f) => !ticks.has(`${f.hour}:${f.minute}`)).map((f) => `${f.workflow} at ${f.hour}:${f.minute}`);
    expect(unreachable).toEqual([]);
  });

  it("and no tick is wasted on a fire that does not exist", async () => {
    const fs = await import("node:fs");
    const path = await import("node:path");
    const toml = fs.readFileSync(path.resolve(__dirname, "../wrangler.toml"), "utf8");
    const crons = [...toml.matchAll(/crons\s*=\s*\[([^\]]+)\]/g)]
      .flatMap((m) => [...m[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]));
    const ticks = new Set(crons.flatMap(expand).map((t) => `${t.hour}:${t.minute}`));
    const declared = new Set(DECLARED_FIRES.map((f) => `${f.hour}:${f.minute}`));
    const wasted = [...ticks].filter((t) => !declared.has(t));
    expect(wasted).toEqual([]);
  });
});
