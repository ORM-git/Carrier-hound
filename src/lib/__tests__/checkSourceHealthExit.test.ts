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
/** header.dataAsOf of the radar payload this run serves. The test owns it; nothing here reads the live site. */
let radarDataAsOf: string | null = null;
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
/** A cycle that finished: both shards present. */
const wholeCycle = (id: string, h: number): Row[] =>
  [0, 1].map((shard_id) => ({
    started_at: hoursAgo(h),
    finished_at: hoursAgo(h),
    status: "success",
    per_source_counts: { coverage: { cycle_id: id, shard_id, expected_shards: 2 } },
  }));

function runCli(): Promise<{ code: number | null; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, ["-r", "tsx", CLI], {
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
        // Freshness deliberately unconfigured, as the cron workflow runs it: it passes neither source list nor
        // mail settings, so an alert here is an attempt that ends in a notice, never a delivery.
        SOURCE_HEALTH_EXPECTED_SOURCES: "",
        SOURCE_HEALTH_STALE_HOURS: "24",
        APPS_SCRIPT_MAIL_URL: "",
        APPS_SCRIPT_MAIL_SECRET: "",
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
    res.writeHead(200, { "content-type": "application/json" });
    if (url.pathname === "/api/radar") {
      res.end(JSON.stringify({ header: { dataAsOf: radarDataAsOf } }));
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
      expect(r.stdout).toContain("Source health is healthy.");
      expect(r.stdout).not.toContain("::notice::source-health incomplete");
      expect(r.code).toBe(0);
    },
    120_000
  );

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
});
