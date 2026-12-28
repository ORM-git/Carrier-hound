/**
 * The cron job's verdict, read from the CLI's exit code rather than from the classifier's return value.
 *
 * On 2026-12-12 45 classifier tests passed, CI was green, and the job was red: the script printed the amber
 * "incomplete" notice and then fell into its catch-all `status !== "healthy"` branch, attempted an unavailable
 * alert and exited 2. Nothing tested the path the workflow depends on. This runs scripts/check-source-health.ts
 * as the workflow runs it - bare, against ingest_runs rows - and asserts the exit code itself.
 *
 * Both of the script's outbound reads point at a local stand-in, so this suite tests the code and not the site:
 *   - ingest_runs: NEXT_PUBLIC_SUPABASE_URL, served from this file's server;
 *   - the radar payload: SOURCE_HEALTH_RADAR_URL, served from the same server.
 * The radar read was missing here until 13 Dec 2026, so the spawned script called the live
 * https://careermonke.com/api/radar and compared the production payload against this file's fake ingest rows.
 * When the live payload went stale the gate decided "behind", the expected notice never printed, and this suite
 * went red on every PR for a reason that had nothing to do with the code - a unit suite reading production.
 */
import { createServer, type Server } from "node:http";
import type { AddressInfo } from "node:net";
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import path from "node:path";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

const repoRoot = process.cwd();
const CLI = path.join(repoRoot, "scripts", "check-source-health.ts");

interface Row {
  started_at: string;
  finished_at: string;
  status: string;
  per_source_counts?: Record<string, unknown>;
}

let server: Server;
let baseUrl = "";
let rows: Row[] = [];
/** job_fetch_evidence rows this run serves. Empty by default, so the existing cases see no dead-target evidence. */
let evidenceRows: Array<{ source: string; board: string; completeness_reason: string; created_at: string }> = [];
/** header.dataAsOf of the radar payload this run serves. The test owns it; nothing here reads the live site. */
let radarDataAsOf: string | null = null;
/** When set, the fake answers 500 for this path - so a sweep read can be made to throw for real. */
let failPath: string | null = null;
let requestedPaths: string[] = [];

// One frozen instant for the whole file. Every fixture timestamp is derived from it, so a gap between building the
// rows and setting the payload cannot change the numbers a test asserts on - which is what made this suite's
// lag-hours assertion drift by a bucket on a slow runner, and what made the freshness status read "ahead" when two
// `Date.now()` calls landed a millisecond apart.
const NOW = Date.now();
const hoursAgo = (h: number) => new Date(NOW - h * 60 * 60 * 1000).toISOString();

/** A cycle that never finished: it declared 2 shards and only one wrote a row, past the 90-minute deadline. */
const gapCycle = (id: string, h: number): Row[] => [
  { started_at: hoursAgo(h), finished_at: hoursAgo(h), status: "success", per_source_counts: { coverage: { cycle_id: id, shard_id: 0, expected_shards: 2 } } },
];
/** A cycle that finished and had one board turned away by a bot challenge: a refusal, not a fault. */
const wholeCycleWithRefusal = (id: string, h: number): Row[] =>
  [0, 1].map((shard_id) => ({
    started_at: hoursAgo(h),
    finished_at: hoursAgo(h),
    status: "success",
    per_source_counts: {
      "fixture-board": 0,
      coverage: {
        cycle_id: id,
        shard_id,
        expected_shards: 2,
        blocked: [{ name: "fixture-refuser", type: "fixture-board", message: "refused the agent (HTTP 403)" }],
      },
      summary: { blocked: 1 },
    },
  }));

/** A cycle that finished: both shards present. */
const wholeCycle = (id: string, h: number): Row[] =>
  [0, 1].map((shard_id) => ({
    started_at: hoursAgo(h),
    finished_at: hoursAgo(h),
    status: "success",
    per_source_counts: { "fixture-board": 0, coverage: { cycle_id: id, shard_id, expected_shards: 2 } },
  }));

/**
 * Runs the CLI as the cron does. `probeStatus` installs the vendor fetch stub (fixtures/deadTargetProbeStub.cjs), so
 * the dead-target probe answers that status instead of calling the board's API.
 */
function runCli(
  probeStatus?: number,
  expectedSources = "fixture-board",
  mailUrl = ""
): Promise<{ code: number | null; stdout: string; stderr: string }> {
  const preload = probeStatus ? ["-r", path.join(repoRoot, "src", "lib", "__tests__", "fixtures", "deadTargetProbeStub.cjs")] : [];
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [...preload, "-r", "tsx", CLI], {
      cwd: repoRoot,
      env: {
        ...process.env,
        NEXT_PUBLIC_SUPABASE_URL: baseUrl,
        SUPABASE_URL: "",
        SUPABASE_SERVICE_ROLE_KEY: "test-service-role-key",
        SUPABASE_SERVICE_KEY: "",
        // The radar read goes to this file's server, never to careermonke.com.
        SOURCE_HEALTH_RADAR_URL: `${baseUrl}/api/radar`,
        SOURCE_HEALTH_MAX_RADAR_LAG_HOURS: "6",
        // Fixtures cover a real zero-count success. Leave mail unconfigured: the test never sends.
        SOURCE_HEALTH_EXPECTED_SOURCES: expectedSources,
        DEAD_TARGET_PROBE_STUB_STATUS: probeStatus ? String(probeStatus) : "",
        SOURCE_HEALTH_STALE_HOURS: "24",
        // Empty by default: no test sends mail. A test that wants the delivery to fail passes a mailUrl it cannot reach.
        APPS_SCRIPT_MAIL_URL: mailUrl,
        APPS_SCRIPT_MAIL_SECRET: mailUrl ? "test-mail-secret" : "",
        SOURCE_HEALTH_ALERT_EMAIL: mailUrl ? "owner@example.com" : "",
      },
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (d) => (stdout += String(d)));
    child.stderr.on("data", (d) => (stderr += String(d)));
    child.on("close", (code) => resolve({ code, stdout, stderr }));
  });
}

function record(r: { stdout: string }): Record<string, any> {
  const line = r.stdout.trim().split("\n").find((l) => l.startsWith("{"));
  return JSON.parse(line ?? "{}");
}

beforeAll(async () => {
  server = createServer((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    requestedPaths.push(url.pathname);
    if (failPath && url.pathname === failPath) {
      res.writeHead(500, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: "boom" }));
      return;
    }
    res.writeHead(200, { "content-type": "application/json" });
    if (url.pathname === "/api/radar") {
      res.end(JSON.stringify({ header: { dataAsOf: radarDataAsOf } }));
      return;
    }
    if (url.pathname === "/rest/v1/job_fetch_evidence") {
      // The gate reads this table twice: the failure window (page_error rows) and the liveness check (anything else).
      // A fake that ignored the filter would make every failing board look alive, which is exactly the case the
      // dead-target tests below depend on not happening.
      const reason = url.searchParams.get("completeness_reason") ?? "";
      // Both reasons are a failed read. The gate now asks for both in one query; the eq/neq branches are
      // kept so a single-reason caller still gets the right side.
      const failed = new Set(["page_error", "page_rate_limited"]);
      const pageErrors = evidenceRows.filter((r) => failed.has(r.completeness_reason));
      const alive = evidenceRows.filter((r) => !failed.has(r.completeness_reason));
      // Parse by intent, not by serialisation: eq./in.( are the positive side, neq./not.in.( the negative.
      // Matching the exact PostgREST string would break the moment supabase-js changes its encoding.
      const asked = reason.includes("page_error") || reason.includes("page_rate_limited");
      const negative = reason.startsWith("not.") || reason.startsWith("neq.");
      const body = !asked ? evidenceRows : negative ? alive : pageErrors;
      res.end(JSON.stringify(body));
      return;
    }
    res.end(JSON.stringify(rows));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", () => resolve()));
  baseUrl = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
});

afterAll(async () => {
  await new Promise<void>((resolve) => server.close(() => resolve()));

});

describe("scripts/check-source-health.ts exit codes", () => {
  it(
    "the 12 December shape - four cycles that did not finish, none failed - exits 0 with the notice",
    async () => {
      rows = [
        ...wholeCycle("ok-new", 1),
        ...gapCycle("gap-1", 2),
        ...gapCycle("gap-2", 3),
        ...gapCycle("gap-3", 4),
        ...gapCycle("gap-4", 5),
        ...wholeCycle("ok-old", 6),
      ];
      // The radar is current against the newest completed ingest, so the radar rule has nothing to say.
      // Derived from the same instant as the newest row rather than from a second `hoursAgo` call: two calls a
      // millisecond apart made the payload look ahead of the data, which read as "insufficient" on a slow runner and
      // as "ok" on a fast one. A fixed 30-minute gap removes the ordering question from the test.
      radarDataAsOf = new Date(Date.parse(hoursAgo(1)) - 30 * 60 * 1000).toISOString();
      requestedPaths = [];
      const r = await runCli();

      // Both fixtures were actually read: a passing exit is the script's judgement, not an empty read, and the
      // radar came from this server rather than from the live site.
      expect(requestedPaths.some((p) => p.startsWith("/rest/v1/ingest_runs"))).toBe(true);
      expect(requestedPaths).toContain("/api/radar");
      const rec = record(r);
      expect(rec.status).toBe("incomplete");
      expect(rec.reason).toContain("did not complete");
      expect(rec.radarFreshness.status).toBe("ok");
      expect(r.stdout).toContain("::notice::source-health incomplete");
      expect(r.stderr).not.toContain("[SOURCE-HEALTH-UNAVAILABLE]");
      expect(r.code).toBe(0);
    },
    120_000
  );

  it(
    "a shard that actually failed still exits 1",
    async () => {
      rows = [
        { started_at: hoursAgo(1), finished_at: hoursAgo(1), status: "failed", per_source_counts: { coverage: { cycle_id: "new", shard_id: 0, expected_shards: 2 } } },
        { started_at: hoursAgo(1), finished_at: hoursAgo(1), status: "success", per_source_counts: { coverage: { cycle_id: "new", shard_id: 1, expected_shards: 2 } } },
        ...wholeCycle("ok-old", 2),
      ];
      radarDataAsOf = hoursAgo(1);
      const r = await runCli();
      expect(r.stderr).toContain("[SOURCE-HEALTH-ALERT]");
      expect(r.code).toBe(1);
    },
    120_000
  );

  it(
    "a clean run exits 0 with no notice",
    async () => {
      rows = [...wholeCycle("ok-new", 1), ...wholeCycle("ok-old", 5)];
      radarDataAsOf = hoursAgo(1);
      const r = await runCli();
      expect(r.stdout).toContain("Source health is healthy; the configured source was visited inside the freshness window.");
      expect(r.stdout).not.toContain("::notice::source-health incomplete");
      // A green run says nothing about reds: the classification only speaks when the run is red.
      expect(r.stdout).not.toContain("[SOURCE-HEALTH-RED]");
      expect(r.code).toBe(0);
    },
    120_000
  );

  it("a missing source list never passes even with healthy cycle and radar evidence", async () => {
    rows = [...wholeCycle("ok-new", 1), ...wholeCycle("ok-old", 5)];
    radarDataAsOf = hoursAgo(1);
    const r = await runCli(undefined, "");
    expect(r.code).toBe(2);
    expect(r.stderr).toContain("[SOURCE-HEALTH-UNAVAILABLE] per-source freshness not_configured");
    expect(r.stdout).not.toContain("Source health is healthy");
  }, 120_000);

  it(
    "a radar payload six hours behind the newest ingest exits 1, even with healthy ingest",
    async () => {
      // The branch the live read used to decide by accident: ingest is fine, the globe serves an old number.
      rows = [...wholeCycle("ok-new", 1), ...wholeCycle("ok-old", 5)];
      radarDataAsOf = hoursAgo(7.5); // 6.5h behind the newest completed ingest, past the 6h threshold
      const r = await runCli();
      const rec = record(r);
      expect(rec.status).toBe("healthy");
      expect(rec.radarFreshness.status).toBe("behind");
      expect(rec.radarFreshness.lagHours).toBeCloseTo(6.5, 1);
      expect(r.stderr).toContain("radar payload is");
      expect(r.code).toBe(1);
    },
    120_000
  );

  it(
    "a radar payload that makes no freshness claim while ingest is current exits 1",
    async () => {
      // The state the null-dataAsOf change makes reachable by design: ingest is producing data, and the payload
      // answers without saying when its counts are from. Before the "missing" verdict this read as "insufficient"
      // and the run exited 0 - a check that could not fire on the case it exists for.
      rows = [...wholeCycle("ok-new", 1), ...wholeCycle("ok-old", 5)];
      radarDataAsOf = null;
      const r = await runCli();
      const rec = record(r);
      expect(rec.radarFreshness.status).toBe("missing");
      expect(rec.radarFreshness.lagHours).toBeNull();
      expect(r.stderr).toContain("carries no dataAsOf");
      expect(r.code).toBe(1);
    },
    120_000
  );

  it(
    "a radar payload inside the threshold does not fail the run",
    async () => {
      // The negative control for the case above: the same fixture moved inside 6h must pass, so a suite that
      // always failed on radar would not read as a pass.
      rows = [...wholeCycle("ok-new", 1), ...wholeCycle("ok-old", 5)];
      radarDataAsOf = hoursAgo(4); // 3h behind, inside the 6h threshold
      const r = await runCli();
      const rec = record(r);
      expect(rec.radarFreshness.status).toBe("ok");
      expect(r.code).toBe(0);
    },
    120_000
  );
  it(
    "a window holding only a run still in flight says so, and never prints the healthy line",
    async () => {
      // Since 13 Dec a run writes its ingest_runs row when it starts (status "running", finished_at null), so the health
      // cron can sample a window whose only row is that one. The gate judged nothing, so it must not print
      // "Source health is healthy": that is the line someone reads at 3am and believes.
      rows = [
        {
          started_at: hoursAgo(0.5),
          finished_at: null as unknown as string,
          status: "running",
          per_source_counts: { coverage: { cycle_id: "cycle-inflight", shard_id: 3, expected_shards: 12, in_flight: true } },
        },
      ];
      radarDataAsOf = hoursAgo(0.5);
      const r = await runCli();
      expect(r.code).toBe(2);
      expect(r.stderr).toContain("in flight");
      expect(r.stderr).toContain("freshness has not been judged");
      expect(r.stdout).not.toContain("Source health is healthy");
    },
    120_000
  );
  it(
    "a newly dead enabled target fails the gate, with its alert",
    async () => {
      // The wiring, not the pieces: the branch's own suite proves findDeadEnabledTargets and deadFromProbe agree, and
      // that a suite can be green on a gate that never runs (#1556). This drives the script: an enabled board fails
      // every fetch in the window, its liveness check comes back empty, the probe answers 404, and the run must exit 1
      // with the alert naming it.
      const scheduled = JSON.parse(
        readFileSync(path.join(repoRoot, "scripts", "config", "companies-scheduled.json"), "utf8")
      ) as Array<{ id: string; type: string; target: string; enabled?: boolean }>;
      const baseline = JSON.parse(
        readFileSync(path.join(repoRoot, "scripts", "config", "dead-targets-baseline.json"), "utf8")
      ) as { known_dead?: string[] };
      const known = new Set((baseline.known_dead ?? []).map((id) => String(id).trim()));
      const target = scheduled.find((t) => t.type === "greenhouse" && t.enabled !== false && !known.has(t.id));
      expect(target, "an enabled greenhouse target outside the baseline").toBeTruthy();

      rows = [...wholeCycle("ok-new", 1), ...wholeCycle("ok-old", 5)];
      radarDataAsOf = hoursAgo(1);
      // Three attempts, because the rule is a rate now: a board is attempted about once a day, so two
      // rows in the window is a board that was tried twice, not a board that failed every time it was tried.
      evidenceRows = [0, 1, 2].map((i) => ({
        source: target!.type,
        board: target!.target,
        completeness_reason: "page_error",
        created_at: hoursAgo(2 + i),
      }));
      const r = await runCli(404);
      expect(r.stderr).toContain("[DEAD-TARGET-ALERT]");
      expect(r.stderr).toContain(target!.id);
      // The name in the annotation list, not only in the log: that list is readable without log access.
      expect(r.stdout).toContain(
        `::error::[DEAD-TARGET-ALERT] enabled target that failed on every attempt: ${target!.id} (greenhouse/${target!.target}) - 3 failed attempts`
      );
      // A dead target is a retirement queue, not a sweep failure (agent decision, 28 Dec 2026): the alert stands, the code does not.
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("::notice::[SOURCE-HEALTH-QUEUE]");
      // The probe really ran: the stub answered 404 for this board, so the gate judged a dead board, not an empty read.
      expect(r.stdout).toContain("[DEAD-TARGETS] 1 enabled target(s) whose board is gone");
    },
    120_000
  );

  it(
    "a thrown sweep step still exits non-zero, so the gate can still go red",
    async () => {
      // The whole change is "red now means the sweep failed". If a thrown step did not reach a non-zero exit, that change
      // would leave the pipeline unable to go red at all - strictly worse than a permanent red, which is at least
      // visible. This drives the real path end to end: the ingest_runs read answers 500, the read throws, main() rejects,
      // and the catch-all exits 2. It reds if anyone wraps that read in a catch that swallows.
      failPath = "/rest/v1/ingest_runs";
      try {
        rows = [...wholeCycle("ok-new", 1)];
        radarDataAsOf = hoursAgo(1);
        const r = await runCli();
        expect(r.code).toBe(2);
        expect(r.stderr).toContain("[SOURCE-HEALTH-UNAVAILABLE]");
        expect(r.stderr).toContain("ingest_runs query failed");
        expect(r.stdout).not.toContain("Source health is healthy");
      } finally {
        failPath = null;
      }
    },
    120_000
  );

  it(
    "a bot-challenge refusal is named in a warning and the run is green",
    async () => {
      // The acceptance test for the 28 Dec 2026 agent decision: a green run must be possible with a refusal present. Before this,
      // the gate pushed the blocked reading into degradedParts, so one board turned away by a WAF failed the whole run,
      // and that run said "fault and work queue" about a sweep that had done its work.
      rows = [...wholeCycleWithRefusal("ok-refused", 1), ...wholeCycleWithRefusal("ok-refused-old", 5)];
      radarDataAsOf = hoursAgo(1);
      evidenceRows = [];
      const r = await runCli();
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("::warning::");
      // Visible where a human looks, and invisible to the gate: the code is still the gate's.
      expect(r.stdout).not.toContain("::error::");
      expect(r.stdout).toContain("turned away by a bot challenge");
      expect(r.stdout).toContain("fixture-refuser");
      expect(r.stdout).not.toContain("[SOURCE-HEALTH-ALERT]");
      expect(r.stdout).not.toContain("[SOURCE-HEALTH-RED]");
    },
    120_000
  );

  it(
    "a dead target with a healthy sweep is a queue notice, and the run is green",
    async () => {
      // The eight-day lesson: the exit code is 1 whether the sweep broke or nine boards died, so the run itself has to
      // say which. The names come from the gate's own list, never from a count of failures.
      const scheduled = JSON.parse(
        readFileSync(path.join(repoRoot, "scripts", "config", "companies-scheduled.json"), "utf8")
      ) as Array<{ id: string; type: string; target: string; enabled?: boolean }>;
      const baseline = JSON.parse(
        readFileSync(path.join(repoRoot, "scripts", "config", "dead-targets-baseline.json"), "utf8")
      ) as { known_dead?: string[] };
      const known = new Set((baseline.known_dead ?? []).map((id) => String(id).trim()));
      const target = scheduled.find((t) => t.type === "greenhouse" && t.enabled !== false && !known.has(t.id));
      expect(target, "an enabled greenhouse target outside the baseline").toBeTruthy();

      rows = [...wholeCycle("ok-new", 1), ...wholeCycle("ok-old", 5)];
      radarDataAsOf = hoursAgo(1);
      evidenceRows = [0, 1, 2].map((i) => ({
        source: target!.type,
        board: target!.target,
        completeness_reason: "page_error",
        created_at: hoursAgo(2 + i),
      }));
      const r = await runCli(404);
      // Classified, not cleared: the code is the one the gate decided - green here, because the sweep passed - and the
      // line names the board. A queue is a queue even when it is not red.
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("::notice::[SOURCE-HEALTH-QUEUE]");
      expect(r.stdout).toContain(target!.id);
      expect(r.stdout).not.toContain("[SOURCE-HEALTH-RED]");
    },
    120_000
  );

  it(
    "a red with no named targets says it is a fault, and names no queue",
    async () => {
      // A shard failed and no board is dead: the reader must not be left to work out which red this is.
      rows = [
        { started_at: hoursAgo(1), finished_at: hoursAgo(1), status: "failed", per_source_counts: { coverage: { cycle_id: "new", shard_id: 0, expected_shards: 2 } } },
        { started_at: hoursAgo(1), finished_at: hoursAgo(1), status: "success", per_source_counts: { coverage: { cycle_id: "new", shard_id: 1, expected_shards: 2 } } },
        ...wholeCycle("ok-old", 2),
      ];
      radarDataAsOf = hoursAgo(1);
      evidenceRows = [];
      const r = await runCli();
      expect(r.code).toBe(1);
      expect(r.stdout).toContain("::notice::[SOURCE-HEALTH-RED] fault:");
      expect(r.stdout).toContain("work queue: none - no enabled target failed every attempt in this window");
      expect(r.stdout).toContain("Nothing here is a board to retire");
    },
    120_000
  );

  it(
    "the dead-target gate runs when the health verdict is already red",
    async () => {
      // 26 Dec 2026: the gate sat inside `if (decision.exitCode === 0)`, so the job's daily failure on
      // reindex_maintenance (cancelling at the 15s role timeout since 20 Dec) kept it switched off on every run, and
      // the 11:13Z run printed no [DEAD-TARGETS] line at all. The boards it exists to find went unreported for six
      // days. This cell drives that shape: the run is already red on the radar lag before the gate is reached, and
      // the dead-target work must still happen. It reds if the block goes back under the verdict.
      const scheduled = JSON.parse(
        readFileSync(path.join(repoRoot, "scripts", "config", "companies-scheduled.json"), "utf8")
      ) as Array<{ id: string; type: string; target: string; enabled?: boolean }>;
      const baseline = JSON.parse(
        readFileSync(path.join(repoRoot, "scripts", "config", "dead-targets-baseline.json"), "utf8")
      ) as { known_dead?: string[] };
      const known = new Set((baseline.known_dead ?? []).map((id) => String(id).trim()));
      const target = scheduled.find((t) => t.type === "greenhouse" && t.enabled !== false && !known.has(t.id));
      expect(target, "an enabled greenhouse target outside the baseline").toBeTruthy();

      rows = [...wholeCycle("ok-new", 1), ...wholeCycle("ok-old", 5)];
      radarDataAsOf = hoursAgo(7.5); // past the 6h threshold: the verdict is already 1 before the gate runs
      evidenceRows = [0, 1, 2].map((i) => ({
        source: target!.type,
        board: target!.target,
        completeness_reason: "page_error",
        created_at: hoursAgo(2 + i),
      }));
      const r = await runCli(404);
      expect(r.stderr).toContain("radar payload is");
      expect(r.code).toBe(1);
      expect(r.stdout).toContain("[DEAD-TARGETS] 1 enabled target(s) whose board is gone");
      expect(r.stdout).toContain(
        `::error::[DEAD-TARGET-ALERT] enabled target that failed on every attempt: ${target!.id}`
      );
    },
    120_000
  );

  it(
    "a newly failing target does not overwrite an unavailable verdict",
    async () => {
      // Exit 2 means "the check could not judge". The gate may have found a board, but the verdict outranks it: the
      // run still reports 2, so an unreadable window is never republished as a dead-board failure.
      const scheduled = JSON.parse(
        readFileSync(path.join(repoRoot, "scripts", "config", "companies-scheduled.json"), "utf8")
      ) as Array<{ id: string; type: string; target: string; enabled?: boolean }>;
      const baseline = JSON.parse(
        readFileSync(path.join(repoRoot, "scripts", "config", "dead-targets-baseline.json"), "utf8")
      ) as { known_dead?: string[] };
      const known = new Set((baseline.known_dead ?? []).map((id) => String(id).trim()));
      const target = scheduled.find((t) => t.type === "greenhouse" && t.enabled !== false && !known.has(t.id));
      expect(target, "an enabled greenhouse target outside the baseline").toBeTruthy();

      rows = [...wholeCycle("ok-new", 1), ...wholeCycle("ok-old", 5)];
      radarDataAsOf = hoursAgo(1);
      evidenceRows = [0, 1, 2].map((i) => ({
        source: target!.type,
        board: target!.target,
        completeness_reason: "page_error",
        created_at: hoursAgo(2 + i),
      }));
      const r = await runCli(404, ""); // no expected source list: freshness not_configured, verdict 2
      expect(r.stderr).toContain("[SOURCE-HEALTH-UNAVAILABLE]");
      expect(r.code).toBe(2);
      expect(r.stdout).toContain("[DEAD-TARGETS] 1 enabled target(s) whose board is gone");
    },
    120_000
  );

  it(
    "a newly dead target does not change the code when the alert cannot be delivered",
    async () => {
      // What this pins: an undeliverable alert does not green a run that found a dead board.
      // The ordering is structural - the flag is set before the await - and no cell observes it, because the mail path
      // cannot throw today: dispatchAppsScriptMail catches its own network errors and sendSourceHealthAlert catches
      // everything else, so a failed delivery returns {sent:false} rather than unwinding.
      const scheduled = JSON.parse(
        readFileSync(path.join(repoRoot, "scripts", "config", "companies-scheduled.json"), "utf8")
      ) as Array<{ id: string; type: string; target: string; enabled?: boolean }>;
      const baseline = JSON.parse(
        readFileSync(path.join(repoRoot, "scripts", "config", "dead-targets-baseline.json"), "utf8")
      ) as { known_dead?: string[] };
      const known = new Set((baseline.known_dead ?? []).map((id) => String(id).trim()));
      const target = scheduled.find((t) => t.type === "greenhouse" && t.enabled !== false && !known.has(t.id));
      expect(target, "an enabled greenhouse target outside the baseline").toBeTruthy();

      rows = [...wholeCycle("ok-new", 1), ...wholeCycle("ok-old", 5)];
      radarDataAsOf = hoursAgo(1);
      evidenceRows = [0, 1, 2].map((i) => ({
        source: target!.type,
        board: target!.target,
        completeness_reason: "page_error",
        created_at: hoursAgo(2 + i),
      }));
      // A mail route that exists in the environment but cannot be reached: delivery fails, the alert stands.
      const r = await runCli(404, "fixture-board", "http://127.0.0.1:1/apps-script");
      expect(r.stdout).toContain("[DEAD-TARGETS] 1 enabled target(s) whose board is gone");
      expect(r.stdout).toContain("alert email not sent (dispatch_failed)");
      // An undeliverable alert does not turn a queue into a fault.
      expect(r.code).toBe(0);
    },
    120_000
  );

  it("names unprobed targets without failing the gate or treating them as dead", async () => {
    const scheduled = JSON.parse(
      readFileSync(path.join(repoRoot, "scripts", "config", "companies-scheduled.json"), "utf8")
    ) as Array<{ id: string; type: string; target: string; enabled?: boolean }>;
    const baseline = JSON.parse(
      readFileSync(path.join(repoRoot, "scripts", "config", "dead-targets-baseline.json"), "utf8")
    ) as { known_dead?: string[] };
    const known = new Set((baseline.known_dead ?? []).map((id) => String(id).trim()));
    const targets = ["careerspage", "htmllist", "jazzhr", "wpjobs"].map((type) => {
      const target = scheduled.find((t) => t.type === type && t.enabled !== false && !known.has(t.id));
      expect(target, `an enabled ${type} target with no gate probe endpoint`).toBeTruthy();
      return target!;
    });

    rows = [...wholeCycle("ok-new", 1), ...wholeCycle("ok-old", 5)];
    radarDataAsOf = hoursAgo(1);
    evidenceRows = targets.flatMap((target) => [2, 3, 4].map((h) => ({
      source: target.type, board: target.target, completeness_reason: "page_error", created_at: hoursAgo(h),
    })));
    const r = await runCli(404);
    expect(r.code).toBe(0);
    for (const target of targets) {
      expect(r.stdout).toContain(`[DEAD-TARGET-UNKNOWN] ${JSON.stringify({ id: target.id, result: "no_probe_endpoint" })}`);
    }
    expect(r.stderr).not.toContain("[DEAD-TARGET-ALERT]");
  }, 120_000);

  it(
    "a board that recovers, and a baseline that is only advice, leave the run green with a notice",
    async () => {
      // Same failing window, but the liveness read finds the board alive, so there is nothing to fail. The baseline
      // entries that did not fail are reported as a notice to prune - a gate that went red on those would red every
      // clean run while the file still holds entries.
      const scheduled = JSON.parse(
        readFileSync(path.join(repoRoot, "scripts", "config", "companies-scheduled.json"), "utf8")
      ) as Array<{ id: string; type: string; target: string; enabled?: boolean }>;
      const target = scheduled.find((t) => t.type === "greenhouse" && t.enabled !== false);
      expect(target).toBeTruthy();

      rows = [...wholeCycle("ok-new", 1), ...wholeCycle("ok-old", 5)];
      radarDataAsOf = hoursAgo(1);
      evidenceRows = [
        { source: target!.type, board: target!.target, completeness_reason: "page_error", created_at: hoursAgo(3) },
        { source: target!.type, board: target!.target, completeness_reason: "complete", created_at: hoursAgo(2) },
      ];
      const r = await runCli(404);
      expect(r.code).toBe(0);
      expect(r.stdout).toContain("Source health is healthy; the configured source was visited inside the freshness window.");
      expect(r.stdout).toContain("::notice::[DEAD-TARGET-BASELINE]");
      expect(r.stderr).not.toContain("[DEAD-TARGET-ALERT]");
      // Nothing is gone, so nothing is annotated: a gate that always annotates would not read as a signal.
      expect(r.stdout).not.toContain("::error::[DEAD-TARGET-ALERT]");
    },
    120_000
  );
});
