import { readFileSync } from "node:fs";
import path from "node:path";
import { describe, expect, it, vi } from "vitest";
import {
  DECLARED_FIRES,
  decideFire,
  dispatchInputs,
  firesAt,
  readConfig,
  recordTick,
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

  it("matches source-health at 04:30Z, the one fire GitHub's own schedule kept missing", () => {
    expect(firesAt(at("2026-12-11T04:30:00Z"))).toMatchObject([
      { workflow: "source-health-cron.yml", cron: "30 4 * * *" },
    ]);
    expect(firesAt(at("2026-12-11T04:31:00Z"))).toHaveLength(0);
    expect(firesAt(at("2026-12-11T16:30:00Z"))).toHaveLength(0);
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

  it("source-health-cron.yml declares exactly the cron expressions the worker carries", () => {
    const declared = new Set(DECLARED_FIRES.filter((f) => f.workflow === "source-health-cron.yml").map((f) => f.cron));
    expect(Array.from(declared).sort()).toEqual(cronsIn("source-health-cron.yml").sort());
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

/**
 * Row 201 (20 Dec 2026): the schedule exists in three copies and only two were ever compared. The workflow files and
 * DECLARED_FIRES are pinned to each other above; wrangler.toml's `crons` - the list that decides which minutes the
 * worker is even woken on - was read by nothing. The class is silent by construction: a declared fire with no tick
 * produces no error, no log and no run, which is how the :20 python fire sat declared and unreachable until the keeper
 * found it by hand. This is that drift test one file further out, in both directions.
 */
describe("the wrangler tick cannot drift from the declared fires", () => {
  const wranglerPath = path.resolve(__dirname, "../wrangler.toml");
  const wrangler = readFileSync(wranglerPath, "utf8");
  // crons = ["17,20,30 * * * *"] - one or more quoted cron expressions; the minute field is what a tick is.
  const cronArray = /^\s*crons\s*=\s*\[([\s\S]*?)\]/m.exec(wrangler)?.[1] ?? "";
  const cronExprs = Array.from(cronArray.matchAll(/"([^"]+)"/g)).map((m) => m[1]);
  const tickMinutes = new Set<number>();
  for (const expr of cronExprs) {
    for (const part of expr.trim().split(/\s+/)[0].split(",")) {
      // A range or a step (*/5, 0-30) is not a minute this test can read. Fail loudly rather than count nothing:
      // silently reading zero minutes out of a stepped field is how the tick list would look correct while untested.
      expect(part, `unreadable minute field in wrangler.toml crons: "${expr}"`).toMatch(/^\d{1,2}$/);
      tickMinutes.add(Number(part));
    }
  }
  const fireMinutes = new Set(DECLARED_FIRES.map((f) => f.minute));

  it("reads a tick list and a fire list, or it asserts nothing", () => {
    expect(cronExprs.length, "no crons array in wrangler.toml").toBeGreaterThan(0);
    expect(tickMinutes.size).toBeGreaterThan(0);
    expect(fireMinutes.size).toBeGreaterThan(0);
  });

  it("every declared fire has a tick", () => {
    const missing = Array.from(fireMinutes).filter((m) => !tickMinutes.has(m)).sort((a, b) => a - b);
    expect(missing, `declared fires with no tick: :${missing.join(", :")} - they can never run`).toEqual([]);
  });

  it("every tick serves a declared fire", () => {
    const orphan = Array.from(tickMinutes).filter((m) => !fireMinutes.has(m)).sort((a, b) => a - b);
    expect(orphan, `ticks matching no declared fire: :${orphan.join(", :")}`).toEqual([]);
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
      // The night profile follows the fire, not the clock (30 Dec 2026): a dispatch has to name the slot it replaces,
      // or the workflow cannot tell the 00:20Z night fire from a manual run.
      fire: "20 0 * * *",
    });
  });

  it("a python day fire names its own slot and never the night one", () => {
    expect(
      dispatchInputs({
        workflow: "python-ingest.yml",
        cron: "20 0-23/6 * * *",
        minute: 20,
        hour: 18,
        profile: "python",
      })
    ).toEqual({
      cohort: "both",
      mode: "write-production-expire",
      confirm: "WRITE PRODUCTION AND EXPIRE",
      watchdog: true,
      fire: "20 18 * * *",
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

describe("the tick heartbeat", () => {
  const cfgWithDb = readConfig({
    GITHUB_TOKEN: "t",
    LIGHT_FIRES_ENABLED: "true",
    SUPABASE_URL: "https://db.example",
    SUPABASE_SERVICE_ROLE_KEY: "k",
  });
  const capture = () => {
    const calls: Array<{ url: string; body: any }> = [];
    const fake = (async (url: string, init?: any) => {
      calls.push({ url: String(url), body: init?.body ? JSON.parse(init.body) : null });
      return { ok: true, status: 204, json: async () => ({}) } as any;
    }) as unknown as typeof fetch;
    return { calls, fake };
  };

  it("writes a row for a tick that matched no declared fire", async () => {
    const { calls, fake } = capture();
    await recordTick(fake, cfgWithDb, { fireTimeMs: at("2026-12-30T04:31:00Z"), due: [], decisions: [] });
    expect(calls).toHaveLength(1);
    expect(calls[0].url).toBe("https://db.example/rest/v1/cron_run_logs");
    expect(calls[0].body.job_type).toBe("ingest_dispatcher_tick");
    expect(calls[0].body.metadata).toMatchObject({ minute: 31, hour: 4, dispatched: 0 });
    expect(calls[0].body.error_message).toContain("no declared fire at this minute");
  });

  it("writes a row that says what it dispatched, and for which workflow", async () => {
    const { calls, fake } = capture();
    const fire: DeclaredFire = {
      workflow: "source-health-cron.yml",
      cron: "30 4 * * *",
      minute: 30,
      hour: 4,
      profile: "source-health",
    };
    await recordTick(fake, cfgWithDb, {
      fireTimeMs: at("2026-12-30T04:30:00Z"),
      due: [fire],
      decisions: [{ workflow: "source-health-cron.yml", action: "dispatch", reason: "no run for this fire" }],
    });
    expect(calls[0].body.metadata.dispatched).toBe(1);
    expect(calls[0].body.error_message).toContain("source-health-cron.yml dispatch");
    expect(calls[0].body.metadata.due).toEqual(["source-health-cron.yml@30 4"]);
  });

  it("stays silent and does not throw when the database is not configured", async () => {
    const { calls, fake } = capture();
    await recordTick(fake, readConfig({ GITHUB_TOKEN: "t" }), {
      fireTimeMs: at("2026-12-30T04:30:00Z"),
      due: [],
      decisions: [],
    });
    expect(calls).toHaveLength(0);
  });
});
