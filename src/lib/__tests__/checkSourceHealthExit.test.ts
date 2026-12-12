/**
 * The cron job's verdict, read from the CLI's exit code rather than from the classifier's return value.
 *
 * On 2026-12-12 45 classifier tests passed, CI was green, and the job was red: the script printed the amber
 * "incomplete" notice and then fell into its catch-all `status !== "healthy"` branch, attempted an unavailable
 * alert and exited 2. Nothing tested the path the workflow depends on. This runs scripts/check-source-health.ts
 * as the workflow runs it - bare, against ingest_runs rows - with a local stand-in for the Supabase REST endpoint,
 * and asserts the exit code itself.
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
let requests = 0;

const hoursAgo = (h: number) => new Date(Date.now() - h * 60 * 60 * 1000).toISOString();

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

beforeAll(async () => {
  server = createServer((_req, res) => {
    requests++;
    res.writeHead(200, { "content-type": "application/json" });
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
      requests = 0;
      const r = await runCli();

      // The fixture was actually read, so a passing exit is the script's judgement and not an empty read.
      expect(requests).toBeGreaterThan(0);
      const record = JSON.parse(r.stdout.trim().split("\n").find((l) => l.startsWith("{")) ?? "{}");
      expect(record.status).toBe("incomplete");
      expect(record.reason).toContain("did not complete");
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
      const r = await runCli();
      expect(r.stdout).toContain("Source health is healthy.");
      expect(r.stdout).not.toContain("::notice::source-health incomplete");
      expect(r.code).toBe(0);
    },
    120_000
  );
});
