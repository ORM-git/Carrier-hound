import { readFileSync } from "fs";
import { describe, expect, it } from "vitest";
import {
  BOARD_SELF_HEAL_FLAG,
  DEFAULT_SELF_HEAL_CONFIG,
  backoffDelayMs,
  boardState,
  carryForward,
  classifyError,
  clockJitter,
  decideBoard,
  loadSelfHealConfig,
  nextRecord,
  readBoardHistory,
  redBoards,
  retryWithBackoff,
  runBoardsIsolated,
  selfHealEnabled,
  type BoardRecord,
  type SelfHealConfig,
} from "../boardSelfHeal";
import { FLAGS } from "@/lib/flags/flags";

const cfg: SelfHealConfig = { maxAttempts: 3, baseDelayMs: 100, maxDelayMs: 1000, quarantineAfter: 3, probeEveryHours: 12 };
const T0 = "2026-12-05T00:00:00.000Z";
const hours = (h: number) => new Date(Date.parse(T0) + h * 3600_000).toISOString();
const noSleep = async () => {};

describe("error classes", () => {
  it("transient: timeouts, resets, 5xx, 408", () => {
    for (const e of [new Error("Timeout after 30s processing X"), new Error("ECONNRESET"), new Error("fetch failed"), Object.assign(new Error("x"), { status: 503 }), new Error("HTTP 502 bad gateway"), Object.assign(new Error("x"), { statusCode: 408 })]) {
      expect(classifyError(e)).toBe("transient");
    }
  });
  it("permanent: 404/410/401/403, no adapter, unknown errors; 429 is its own class", () => {
    for (const e of [Object.assign(new Error("x"), { status: 404 }), new Error("HTTP 410"), new Error("status 403"), new Error("No adapter implemented for source type: foo"), new Error("weird parse failure")]) {
      expect(classifyError(e)).toBe("permanent");
    }
    expect(classifyError(Object.assign(new Error("x"), { status: 429 }))).toBe("rate_limited");
    expect(classifyError(new Error("HTTP 429 too many requests"))).toBe("rate_limited");
  });
});

describe("retry with backoff", () => {
  it("retries a transient error and succeeds, sleeping with growing delays", async () => {
    let n = 0;
    const slept: number[] = [];
    const res = await retryWithBackoff(async () => { if (++n < 3) throw new Error("ETIMEDOUT"); return "ok"; }, cfg, { sleep: async (ms) => { slept.push(ms); }, random: () => 0.5 });
    expect(res).toEqual({ value: "ok", attempts: 3 });
    expect(slept).toEqual([100, 200]);
  });
  it("does not retry permanent or rate-limited errors", async () => {
    for (const err of [Object.assign(new Error("gone"), { status: 404 }), Object.assign(new Error("slow down"), { status: 429 })]) {
      let n = 0;
      await expect(retryWithBackoff(async () => { n++; throw err; }, cfg, { sleep: noSleep })).rejects.toBe(err);
      expect(n).toBe(1);
    }
  });
  it("stops at maxAttempts and rethrows the last error unchanged", async () => {
    let n = 0;
    const last = new Error("ECONNRESET");
    await expect(retryWithBackoff(async () => { n++; throw last; }, cfg, { sleep: noSleep })).rejects.toBe(last);
    expect(n).toBe(3);
    n = 0;
    await expect(retryWithBackoff(async () => { n++; throw last; }, { ...cfg, maxAttempts: 1 }, { sleep: noSleep })).rejects.toBe(last);
    expect(n).toBe(1);
  });
  it("default jitter source is the clock, not Math.random", () => { expect(clockJitter()).toBeGreaterThanOrEqual(0); expect(clockJitter()).toBeLessThan(1); });
  it("backoff doubles, is capped, and jitter stays within +-20%", () => {
    expect([1, 2, 3, 4, 5].map((a) => backoffDelayMs(a, cfg, () => 0.5))).toEqual([100, 200, 400, 800, 1000]);
    expect(backoffDelayMs(1, cfg, () => 0)).toBe(80);
    expect(backoffDelayMs(1, cfg, () => 1)).toBe(120);
    expect(backoffDelayMs(20, cfg, () => 1)).toBe(1000);
  });
});

describe("quarantine and re-probe state machine", () => {
  const fail = (rec: BoardRecord | undefined, at: string, probe = false) => nextRecord(rec, { ok: false, error: new Error("ETIMEDOUT"), probe }, at, cfg);

  it("healthy -> failing -> quarantined after N consecutive failed runs, and it stays visible as red", () => {
    let rec: BoardRecord | undefined;
    expect(boardState(rec, cfg)).toBe("healthy");
    rec = fail(rec, hours(0));
    expect(boardState(rec, cfg)).toBe("failing");
    rec = fail(rec, hours(2));
    expect(boardState(rec, cfg)).toBe("failing");
    rec = fail(rec, hours(4));
    expect(boardState(rec, cfg)).toBe("quarantined");
    expect(rec.quarantinedAt).toBe(hours(4));
    const red = redBoards({ dead: rec }, cfg);
    expect(red).toHaveLength(1);
    expect(red[0]).toMatchObject({ boardId: "dead", state: "quarantined", consecutiveFailures: 3, nextProbeAt: hours(16) });
  });
  it("a failing board keeps running; only a quarantined board is skipped, until its re-probe is due", () => {
    const q: BoardRecord = { consecutiveFailures: 3, quarantinedAt: hours(4), lastFailAt: hours(4) };
    expect(decideBoard({ consecutiveFailures: 2 }, hours(5), cfg)).toMatchObject({ action: "run", probe: false });
    expect(decideBoard(undefined, hours(5), cfg)).toMatchObject({ action: "run", probe: false });
    expect(decideBoard(q, hours(5), cfg)).toMatchObject({ action: "skip", nextProbeAt: hours(16) });
    expect(decideBoard(q, hours(15.99), cfg).action).toBe("skip");
    expect(decideBoard(q, hours(16), cfg)).toMatchObject({ action: "run", probe: true });
  });
  it("a successful probe returns the board to healthy at once", () => {
    const q: BoardRecord = { consecutiveFailures: 7, quarantinedAt: hours(4), lastFailAt: hours(30), lastProbeAt: hours(28), lastError: "x" };
    const rec = nextRecord(q, { ok: true, probe: true }, hours(40), cfg);
    expect(rec).toEqual({ consecutiveFailures: 0, lastOkAt: hours(40), updatedAt: hours(40) });
    expect(boardState(rec, cfg)).toBe("healthy");
    expect(redBoards({ b: rec }, cfg)).toEqual([]);
  });
  it("a failed probe stays quarantined, keeps quarantinedAt and restarts the probe clock", () => {
    const q: BoardRecord = { consecutiveFailures: 3, quarantinedAt: hours(4), lastFailAt: hours(4) };
    const rec = fail(q, hours(16), true);
    expect(rec).toMatchObject({ consecutiveFailures: 4, quarantinedAt: hours(4), lastProbeAt: hours(16) });
    expect(decideBoard(rec, hours(20), cfg).action).toBe("skip");
    expect(decideBoard(rec, hours(28), cfg)).toMatchObject({ action: "run", probe: true });
  });
  it("a skipped board re-emits its record so the state survives to the next run", () => {
    const q: BoardRecord = { consecutiveFailures: 3, quarantinedAt: hours(4), lastFailAt: hours(4), updatedAt: hours(4) };
    expect(carryForward(q, hours(6))).toEqual({ ...q, updatedAt: hours(6) });
  });
  it("records cap lastError at 200 chars", () => {
    const rec = nextRecord(undefined, { ok: false, error: new Error("x".repeat(500)) }, T0, cfg);
    expect(rec.lastError).toHaveLength(200);
  });
});

describe("history read (fails open)", () => {
  const run = (bh: unknown) => ({ per_source_counts: { a: 1, coverage: { cycle_id: "c", board_health: bh } } });
  it("newest record per board wins; a later healthy record supersedes an older red one", () => {
    const h = readBoardHistory([
      run({ a: { consecutiveFailures: 0, updatedAt: hours(10) } }),
      run({ a: { consecutiveFailures: 4, updatedAt: hours(2) }, b: { consecutiveFailures: 1, updatedAt: hours(3) } }),
    ]);
    expect(h.a.consecutiveFailures).toBe(0);
    expect(h.b.consecutiveFailures).toBe(1);
  });
  it("malformed input is ignored, so the board simply runs", () => {
    expect(readBoardHistory([null, {}, { per_source_counts: null }, run([1]), run("x"), run({ a: { consecutiveFailures: "3" }, b: null, c: { consecutiveFailures: -1 } })])).toEqual({});
    expect(readBoardHistory(undefined as never)).toEqual({});
  });
});

describe("isolation: one board throws, every other board completes", () => {
  it("runBoardsIsolated finishes all boards, in parallel, and reports only the thrower as failed", async () => {
    const boards = Array.from({ length: 12 }, (_, i) => `b${i}`);
    const done: string[] = [];
    const results = await runBoardsIsolated(boards, async (b) => {
      await new Promise((r) => setTimeout(r, 1));
      if (b === "b5") throw new Error("boom");
      done.push(b);
    }, 4);
    expect(done.sort()).toEqual(boards.filter((b) => b !== "b5").sort());
    expect(results.filter((r) => !r.ok).map((r) => boards[r.index])).toEqual(["b5"]);
    expect(results.every((r) => r !== undefined)).toBe(true);
  });
  it("a throwing first board and concurrency 1 still runs all the rest", async () => {
    const done: number[] = [];
    await runBoardsIsolated([0, 1, 2, 3], async (i) => { if (i === 0) throw new Error("x"); done.push(i); }, 1);
    expect(done).toEqual([1, 2, 3]);
  });
  it("end to end over several runs: one dead board goes red then quarantined while the others stay healthy", async () => {
    const ids = ["ok1", "dead", "ok2", "ok3"];
    const history: Record<string, BoardRecord> = {};
    const fetched: string[] = [];
    for (let run = 0; run < 6; run++) {
      const now = hours(run * 2);
      const out: Record<string, BoardRecord> = {};
      await runBoardsIsolated(ids, async (id) => {
        const d = decideBoard(history[id], now, cfg);
        if (d.action === "skip") { out[id] = carryForward(history[id], now); return; }
        try {
          await retryWithBackoff(async () => { fetched.push(id); if (id === "dead") throw new Error("ETIMEDOUT"); }, cfg, { sleep: noSleep });
          if (history[id]?.consecutiveFailures) out[id] = nextRecord(history[id], { ok: true }, now, cfg);
        } catch (e) {
          out[id] = nextRecord(history[id], { ok: false, error: e, probe: d.probe }, now, cfg);
          throw e;
        }
      }, 2);
      Object.assign(history, out);
    }
    expect(boardState(history.dead, cfg)).toBe("quarantined");
    for (const id of ["ok1", "ok2", "ok3"]) expect(history[id]).toBeUndefined();
    expect(redBoards(history, cfg).map((r) => r.boardId)).toEqual(["dead"]);
    // healthy boards fetched once per run (6), dead board: 3 runs x 3 attempts, then skipped until its probe (12h = run 6 is at 10h, so not yet)
    expect(fetched.filter((x) => x === "ok1")).toHaveLength(6);
    expect(fetched.filter((x) => x === "dead")).toHaveLength(9);
  });
});

describe("flag, config and wiring", () => {
  it("is registered strict_true and default OFF; only the exact string 'true' enables it", () => {
    const f = FLAGS.find((x) => x.envVar === BOARD_SELF_HEAL_FLAG)!;
    expect(f).toMatchObject({ rule: "strict_true", defaultEnabled: false, scope: "server" });
    expect(selfHealEnabled(undefined)).toBe(false);
    for (const v of ["1", "TRUE", "yes", "", "false"]) expect(selfHealEnabled(v)).toBe(false);
    expect(selfHealEnabled("true")).toBe(true);
  });
  it("config falls back to defaults on junk and clamps ranges", () => {
    expect(loadSelfHealConfig({})).toEqual(DEFAULT_SELF_HEAL_CONFIG);
    expect(loadSelfHealConfig({ BOARD_QUARANTINE_AFTER: "abc", BOARD_RETRY_ATTEMPTS: "99", BOARD_PROBE_EVERY_HOURS: "-1" })).toEqual(DEFAULT_SELF_HEAL_CONFIG);
    expect(loadSelfHealConfig({ BOARD_QUARANTINE_AFTER: "7", BOARD_RETRY_ATTEMPTS: "2", BOARD_PROBE_EVERY_HOURS: "6" })).toMatchObject({ quarantineAfter: 7, maxAttempts: 2, probeEveryHours: 6 });
  });
  const ingest = readFileSync("scripts/ingest.ts", "utf8");
  it("ingest.ts: flag off keeps the original single fetchWithTimeout call", () => {
    expect(ingest).toContain("selfHealEnabled(process.env[BOARD_SELF_HEAL_FLAG])");
    expect(ingest).toContain("if (!SELF_HEAL_ON) {\n        rawJobs = await fetchRawJobsRaced(adapter, source, fetchCtx);");
    expect(ingest).toContain("const rawJobs = await fetchWithTimeout(() => adapter.fetchJobs(source, fetchCtx), getSourceTimeoutMs(source), source.name);");
    expect(ingest).toContain("if (SELF_HEAL_ON) {\n      const decision = decideBoard(");
  });
  it("ingest.ts: a skipped quarantined board is recorded as a visit with zero rows, not as a success", () => {
    // The property this cell is named for, not the statement order (22 Dec). The old cell asserted that `return`
    // came before `summary.sources.push`, which was true only while the skip leaked: the board never reached the run
    // summary, so no per_source_counts key was written, buildVisitIndex never saw it, and it stayed never-visited
    // forever while taking a promotion slot and up to 36 s of the never-visited budget on every visit to its shard.
    // That cell would have failed the fix that closes the leak, which is the same fault as a grep that passes on a
    // refactor: it pinned the shape of the code rather than what the code has to do.
    const skip = ingest.indexOf("is QUARANTINED");
    const push = ingest.indexOf("summary.sources.push(stats);", skip);
    const ret = ingest.indexOf("return;", push);
    expect(skip).toBeGreaterThan(-1);
    expect(push).toBeGreaterThan(skip);
    expect(ret).toBeGreaterThan(push);
    // And it is not a success: the board is recorded before anything is fetched, so the stats it contributes carry no
    // rows. The run's success counters are totalInserted + totalUpdated, which this entry cannot move.
    const block = ingest.slice(skip, ret);
    expect(block).not.toMatch(/stats\.(inserted|updated|fetched)\s*(\+\+|\+=)/);
  });
  it("ingest.ts: board_health goes only into per_source_counts.coverage, and only when the flag is on", async () => {
    // Behaviour, not the text of the code: a source-grep pinned to the old inline expression went red when
    // the record was extracted into recordIngestRun, and would have stayed green if the behaviour broke.
    const mod = await import("../../../../scripts/ingest");
    mod.__setIngestRunsCapabilityForTests(true);
    const inserted: any[] = [];
    const supabase = {
      from: () => ({
        insert: (rows: any[]) => {
          inserted.push(...rows);
          return Promise.resolve({ error: null });
        },
      }),
    };
    const summary = {
      startedAt: "2026-12-11T06:43:12.652Z", completedAt: "2026-12-11T07:46:57.864Z", durationSeconds: 1,
      totalInserted: 0, totalUpdated: 0, totalFailed: 0, totalWarnings: 0, writeErrorBudgetExceeded: false, sources: [],
    };
    const boardRecordsOut = { "greenhouse:acme": { status: "ok" } };
    const opts = { isDryRun: false, isShardedRun: true, isScheduledRun: true, boardRecordsOut };
    await mod.recordIngestRun(supabase as any, summary as any, { ...opts, selfHealOn: true });
    await mod.recordIngestRun(supabase as any, summary as any, { ...opts, selfHealOn: false });
    expect(inserted[0].per_source_counts.coverage.board_health).toEqual(boardRecordsOut);
    expect(inserted[1].per_source_counts.coverage.board_health).toBeUndefined();
    expect(inserted[0].coverage?.board_health).toBeUndefined();
  });
  it("honest UA: the self-heal module sets no headers and the shared fetch keeps its CareerMonke bot UA", () => {
    expect(readFileSync("src/lib/ingest/boardSelfHeal.ts", "utf8")).not.toMatch(/user-agent|headers/i);
    expect(readFileSync("scripts/utils/polite-fetch.ts", "utf8")).toContain("const USER_AGENT = 'CareerMonkeBot/1.0';");
  });
});
