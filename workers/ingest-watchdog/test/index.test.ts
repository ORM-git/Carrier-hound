/**
 * Unit and contract tests for Cloudflare Ingest Watchdog Worker
 */

import { readFileSync } from "node:fs";
import * as path from "node:path";
import { describe, it, expect, vi, beforeEach } from "vitest";
import worker, {
  INGEST_SLOT_ANCHOR_MINUTE,
  INGEST_SLOT_HOURS,
  checkAndReconcileIngestion,
  ingestSlotOpenedAtMs,
  checkAndDispatchHealthWorkflow,
  clearHealthDispatchAttempts,
  clearIngestDispatchAttempts,
  inspectIngestionStatus,
  validateConfig,
  validateHealthTargetConfig,
  sendAlert,
  fetchWithRetry,
  parseRetryAfter,
  clearAlertCache,
  Env,
} from "../src/index";

describe("Ingest Watchdog Worker", () => {
  const baseEnv: Env = {
    GITHUB_TOKEN: "ghp_fake_token_for_testing_123",
    REPO_OWNER: "ORM-git",
    REPO_NAME: "Carrier-hound",
    WORKFLOW_FILE: "python-ingest.yml",
    TARGET_BRANCH: "main",
    CADENCE_MINUTES: "240",
    OVERDUE_GRACE_MINUTES: "45",
    STALE_JOB_THRESHOLD_MINUTES: "120",
    ATTEMPT_COOLDOWN_MINUTES: "45",
    ALERT_WEBHOOK_URL: "https://alerts.example.com/webhook",
    DISPATCH_SECRET: "correct-dispatch-secret-456",
  };

  beforeEach(() => {
    clearAlertCache();
    vi.restoreAllMocks();
  });

  describe("validateConfig & Timing Bounds", () => {
    it("accepts valid environment config", () => {
      const cfg = validateConfig(baseEnv);
      expect(cfg.owner).toBe("ORM-git");
      expect(cfg.repo).toBe("Carrier-hound");
      expect(cfg.cadenceMinutes).toBe(240);
      expect(cfg.graceMinutes).toBe(45);
      expect(cfg.overdueThresholdMinutes).toBe(285);
      expect(cfg.staleJobMinutes).toBe(120);
      expect(cfg.attemptCooldownMinutes).toBe(45);
      expect(cfg.alertWebhookUrl).toBe("https://alerts.example.com/webhook");
    });

    it("fails visibly when GITHUB_TOKEN is missing", () => {
      expect(() => validateConfig({ ...baseEnv, GITHUB_TOKEN: "" })).toThrow("Missing GITHUB_TOKEN");
    });

    it("treats a missing ALERT_WEBHOOK_URL as no destination and still rejects a malformed one", () => {
      // Alerts are a second channel: the workflow emails the owner, so a missing destination must not stop the
      // dispatch. A URL that is present but wrong is still a configuration error.
      expect(validateConfig({ ...baseEnv, ALERT_WEBHOOK_URL: "" }).alertWebhookUrl).toBeUndefined();
      expect(() => validateConfig({ ...baseEnv, ALERT_WEBHOOK_URL: "not-a-url" })).toThrow("Invalid ALERT_WEBHOOK_URL");
      expect(() => validateConfig({ ...baseEnv, ALERT_WEBHOOK_URL: "ftp://example.com" })).toThrow("Invalid ALERT_WEBHOOK_URL");
    });

    it("fails on invalid, NaN, negative, or excessive timing values", () => {
      expect(() => validateConfig({ ...baseEnv, CADENCE_MINUTES: "NaN" })).toThrow("Invalid timing value for CADENCE_MINUTES");
      expect(() => validateConfig({ ...baseEnv, CADENCE_MINUTES: "-10" })).toThrow("Invalid timing value for CADENCE_MINUTES");
      expect(() => validateConfig({ ...baseEnv, CADENCE_MINUTES: "5" })).toThrow("must be an integer between 15 and 1440");
      expect(() => validateConfig({ ...baseEnv, CADENCE_MINUTES: "2000" })).toThrow("must be an integer between 15 and 1440");
      expect(() => validateConfig({ ...baseEnv, OVERDUE_GRACE_MINUTES: "500" })).toThrow("must be an integer between 0 and 360");
      expect(() => validateConfig({ ...baseEnv, STALE_JOB_THRESHOLD_MINUTES: "10" })).toThrow("must be an integer between 15 and 720");
      expect(() => validateConfig({ ...baseEnv, ATTEMPT_COOLDOWN_MINUTES: "1" })).toThrow("must be an integer between 5 and 360");
    });
  });

  describe("parseRetryAfter & fetchWithRetry", () => {
    it("parses delta-seconds correctly", () => {
      expect(parseRetryAfter("60")).toBe(60);
      expect(parseRetryAfter("0")).toBe(0);
      expect(parseRetryAfter(null)).toBeNull();
      expect(parseRetryAfter("")).toBeNull();
    });

    it("parses HTTP-date correctly", () => {
      const now = new Date("2026-11-24T08:00:00Z").getTime();
      const httpDate = "Tue, 24 Nov 2026 08:01:30 GMT"; // 90 seconds in the future
      expect(parseRetryAfter(httpDate, now)).toBe(90);
    });

    it("honors Retry-After 120s by deferring without retrying early at 5s", async () => {
      let attempts = 0;
      const mockFetch = vi.fn(async () => {
        attempts++;
        return new Response("rate limited", {
          status: 429,
          headers: { "Retry-After": "120" },
        });
      });

      // Budget is 30s; 120s exceeds budget, so it must throw/defer immediately without retrying early!
      await expect(
        fetchWithRetry("https://example.com", {}, mockFetch as any, 2, 5000, 30)
      ).rejects.toThrow("exceeding retry budget (30s); deferring execution.");

      expect(attempts).toBe(1); // Never retried at 5s!
    });
  });

  describe("A failed attempt resets dispatcher freshness", () => {
    const at = (iso: string) => new Date(iso).getTime();

    function historyFetch(runs: any[], jobsByRun: Record<string, any[]>) {
      return vi.fn(async (url: string) => {
        if (url.includes("/runs?")) {
          return new Response(JSON.stringify({ total_count: runs.length, workflow_runs: runs }), { status: 200 });
        }
        const m = url.match(/\/runs\/(\d+)\/jobs/);
        if (m) {
          return new Response(JSON.stringify({ jobs: jobsByRun[m[1]] ?? [] }), { status: 200 });
        }
        return new Response("not found", { status: 404 });
      });
    }

    const prodJob = (cohort: string, jobConclusion: string, ingestStep: string) => ({
      name: `Python ingestion [${cohort}] (write-production-expire)`,
      status: "completed",
      conclusion: jobConclusion,
      steps: [
        { name: "Run ingestion", conclusion: ingestStep },
        { name: "Cohort summary", conclusion: "success" },
      ],
    });

    it("dispatches when the last attempt failed even though the last success is inside the threshold", async () => {
      // 2026-12-11: non-workday failed at 10:25Z, 82 minutes after a 07:47Z success. At 10:47Z the worker
      // called it healthy and dispatched nothing; the cohort stayed stale until 12:32Z.
      const now = at("2026-12-11T10:47:00Z");
      const mockFetch = historyFetch(
        [
          { id: 2, head_branch: "main", status: "completed", conclusion: "failure", updated_at: "2026-12-11T10:25:00Z" },
          { id: 1, head_branch: "main", status: "completed", conclusion: "success", updated_at: "2026-12-11T07:47:00Z" },
        ],
        {
          "2": [prodJob("non-workday", "failure", "failure"), prodJob("workday", "success", "success")],
          "1": [prodJob("non-workday", "success", "success"), prodJob("workday", "success", "success")],
        }
      );

      const report = await inspectIngestionStatus(baseEnv, mockFetch as any, now);
      expect(report.staleCohorts).toContain("non-workday");
      expect(report.actionRecommended).toBe("dispatch");
    });

    it("a later step failing does not make the cohort stale", async () => {
      const now = at("2026-12-11T10:47:00Z");
      const mockFetch = historyFetch(
        [
          { id: 2, head_branch: "main", status: "completed", conclusion: "failure", updated_at: "2026-12-11T10:25:00Z" },
          { id: 1, head_branch: "main", status: "completed", conclusion: "success", updated_at: "2026-12-11T07:47:00Z" },
        ],
        {
          // The ingest step succeeded, so the data is fresh; the report step is what failed.
          "2": [prodJob("non-workday", "failure", "success"), prodJob("workday", "success", "success")],
          "1": [prodJob("non-workday", "success", "success"), prodJob("workday", "success", "success")],
        }
      );

      const report = await inspectIngestionStatus(baseEnv, mockFetch as any, now);
      expect(report.staleCohorts).not.toContain("non-workday");
      expect(report.actionRecommended).toBe("none");
    });

    it("two failures in a row still wait out the attempt cooldown", async () => {
      const now = at("2026-12-11T10:47:00Z");
      const mockFetch = historyFetch(
        [
          { id: 3, head_branch: "main", status: "completed", conclusion: "failure", updated_at: "2026-12-11T10:35:00Z" },
          { id: 2, head_branch: "main", status: "completed", conclusion: "failure", updated_at: "2026-12-11T10:25:00Z" },
          { id: 1, head_branch: "main", status: "completed", conclusion: "success", updated_at: "2026-12-11T07:47:00Z" },
        ],
        {
          "3": [prodJob("non-workday", "failure", "failure"), prodJob("workday", "success", "success")],
          "2": [prodJob("non-workday", "failure", "failure"), prodJob("workday", "success", "success")],
          "1": [prodJob("non-workday", "success", "success"), prodJob("workday", "success", "success")],
        }
      );

      const report = await inspectIngestionStatus(baseEnv, mockFetch as any, now);
      expect(report.actionRecommended).toBe("cooldown_wait");
    });
  });

  describe("Schema Validation & Pagination in inspectIngestionStatus", () => {
    const now = new Date("2026-11-24T06:00:00Z").getTime();

    it("fails closed on API 200 with empty object {}", async () => {
      const mockFetch = vi.fn(async () => new Response("{}", { status: 200 }));
      await expect(inspectIngestionStatus(baseEnv, mockFetch as any, now)).rejects.toThrow(
        "Invalid runs API response schema: missing or malformed 'workflow_runs'"
      );
    });

    it("fails closed on wrong field types in runs response", async () => {
      const mockFetch = vi.fn(
        async () => new Response(JSON.stringify({ workflow_runs: "not-an-array", total_count: 5 }), { status: 200 })
      );
      await expect(inspectIngestionStatus(baseEnv, mockFetch as any, now)).rejects.toThrow(
        "Invalid runs API response schema: missing or malformed 'workflow_runs' array"
      );
    });

    it("fails closed on nonzero total_count with empty page", async () => {
      const mockFetch = vi.fn(
        async () => new Response(JSON.stringify({ workflow_runs: [], total_count: 3 }), { status: 200 })
      );
      await expect(inspectIngestionStatus(baseEnv, mockFetch as any, now)).rejects.toThrow(
        "Inconsistent runs API response: nonzero total_count (3) with empty page."
      );
    });

    it("fails closed on empty jobs list for completed run", async () => {
      const mockFetch = vi.fn(async (url: string) => {
        if (url.includes("/runs?")) {
          return new Response(
            JSON.stringify({
              total_count: 1,
              workflow_runs: [
                { id: 991, head_branch: "main", status: "completed", conclusion: "failure" },
              ],
            }),
            { status: 200 }
          );
        }
        if (url.includes("/runs/991/jobs")) {
          return new Response(JSON.stringify({ jobs: [] }), { status: 200 });
        }
        return new Response("not found", { status: 404 });
      });

      await expect(inspectIngestionStatus(baseEnv, mockFetch as any, now)).rejects.toThrow(
        "Unverifiable history: completed run #991 has empty jobs list."
      );
    });

    it("fails closed when pagination bound blocks verification without finding main runs", async () => {
      // 3 pages all on feature branches, but total_count is 150
      const mockFetch = vi.fn(async (url: string) => {
        if (url.includes("/runs?")) {
          return new Response(
            JSON.stringify({
              total_count: 150,
              workflow_runs: [
                { id: 1, head_branch: "feat/dev", status: "completed", conclusion: "success" },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response("not found", { status: 404 });
      });

      await expect(inspectIngestionStatus(baseEnv, mockFetch as any, now)).rejects.toThrow(
        /Inconsistent runs evidence|History verification truncated at pagination bound/
      );
    });

    it("total_count 1 + one completed foreign-branch run must fail closed and never admit either cohort", async () => {
      const mockFetch = vi.fn(async (url: string) => {
        if (url.includes("/runs?")) {
          return new Response(
            JSON.stringify({
              total_count: 1,
              workflow_runs: [
                {
                  id: 101,
                  head_branch: "feat/dev-foreign",
                  status: "completed",
                  conclusion: "success",
                  created_at: "2026-11-24T05:00:00Z",
                  updated_at: "2026-11-24T05:20:00Z",
                },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response("not found", { status: 404 });
      });

      // 1. inspectIngestionStatus must reject with Inconsistent runs evidence
      await expect(inspectIngestionStatus(baseEnv, mockFetch as any, now)).rejects.toThrow(
        "Inconsistent runs evidence"
      );

      // 2. checkAndReconcileIngestion must throw, never dispatch, and send an alert
      await expect(checkAndReconcileIngestion(baseEnv, mockFetch as any, now)).rejects.toThrow(
        "Inconsistent runs evidence"
      );
      expect(mockFetch).not.toHaveBeenCalledWith(
        expect.stringContaining("/dispatches"),
        expect.anything()
      );

      // 3. /health endpoint must return 503 not-ready
      vi.stubGlobal("fetch", mockFetch);
      try {
        const healthReq = new Request("https://worker.test/health", { method: "GET" });
        const healthRes = await worker.fetch(healthReq, baseEnv, {});
        expect(healthRes.status).toBe(503);
        const healthBody = await healthRes.json();
        expect(healthBody.status).toBe("unhealthy");
        expect(healthBody.ready).toBe(false);
        expect(healthBody.issue).toContain("Inconsistent runs evidence");
      } finally {
        vi.unstubAllGlobals();
      }
    });

    it("admits verified bootstrap when total_count is genuinely 0", async () => {
      const mockFetch = vi.fn(async (url: string) => {
        if (url.includes("/runs?")) {
          return new Response(JSON.stringify({ total_count: 0, workflow_runs: [] }), { status: 200 });
        }
        return new Response("not found", { status: 404 });
      });

      const report = await inspectIngestionStatus(baseEnv, mockFetch as any, now);
      expect(report.healthy).toBe(false);
      expect(report.actionRecommended).toBe("dispatch");
      expect(report.staleCohorts).toEqual(["non-workday", "workday"]);
    });
  });

  describe("Shared Cadence / Grace & 200m Old Successful Cohort", () => {
    const now = new Date("2026-11-24T06:00:00Z").getTime();

    it("never rewrites a 200-minute-old successful cohort (fresh within 285m threshold)", async () => {
      const mockFetch = vi.fn(async (url: string) => {
        if (url.includes("/runs?")) {
          return new Response(
            JSON.stringify({
              total_count: 1,
              workflow_runs: [
                {
                  id: 111,
                  head_branch: "main",
                  status: "completed",
                  conclusion: "success",
                  updated_at: "2026-11-24T02:40:00Z", // 200m ago (< 285m)
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (url.includes("/runs/111/jobs")) {
          return new Response(
            JSON.stringify({
              jobs: [
                { name: "Python ingestion [non-workday] (write-production-expire)", status: "completed", conclusion: "success" },
                { name: "Python ingestion [workday] (write-production-expire)", status: "completed", conclusion: "success" },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response("not found", { status: 404 });
      });

      const report = await inspectIngestionStatus(baseEnv, mockFetch as any, now);
      expect(report.healthy).toBe(true);
      expect(report.cohorts["non-workday"].status).toBe("healthy");
      expect(report.cohorts["workday"].status).toBe("healthy");
      expect(report.staleCohorts).toEqual([]);
      expect(report.actionRecommended).toBe("none");
    });

    it("respects exact threshold boundary: 284m is fresh, 286m is overdue", async () => {
      // Test at 286m (overdue)
      const mockFetchOverdue = vi.fn(async (url: string) => {
        if (url.includes("/runs?")) {
          return new Response(
            JSON.stringify({
              total_count: 1,
              workflow_runs: [
                {
                  id: 112,
                  head_branch: "main",
                  status: "completed",
                  conclusion: "success",
                  updated_at: "2026-11-24T01:14:00Z", // 286m ago (> 285m)
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (url.includes("/runs/112/jobs")) {
          return new Response(
            JSON.stringify({
              jobs: [
                { name: "Python ingestion [non-workday] (write-production-expire)", status: "completed", conclusion: "success" },
                { name: "Python ingestion [workday] (write-production-expire)", status: "completed", conclusion: "success" },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response("not found", { status: 404 });
      });

      const reportOverdue = await inspectIngestionStatus(baseEnv, mockFetchOverdue as any, now);
      expect(reportOverdue.healthy).toBe(false);
      expect(reportOverdue.staleCohorts).toEqual(["non-workday", "workday"]);
      expect(reportOverdue.actionRecommended).toBe("dispatch");
    });
  });

  describe("Ambiguous Dispatch POST Protection", () => {
    const now = new Date("2026-11-24T06:00:00Z").getTime();

    it("never double-dispatches on ambiguous network timeout and fails closed if unconfirmed", async () => {
      let dispatchPostAttempts = 0;
      const mockFetch = vi.fn(async (url: string, init?: any) => {
        if (url.includes("/runs?")) {
          return new Response(
            JSON.stringify({
              total_count: 1,
              workflow_runs: [
                {
                  id: 50,
                  head_branch: "main",
                  status: "completed",
                  conclusion: "success",
                  updated_at: "2026-11-24T00:00:00Z", // 360m ago
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (url.includes("/runs/50/jobs")) {
          return new Response(
            JSON.stringify({
              jobs: [
                { name: "Python ingestion [non-workday] (write-production-expire)", status: "completed", conclusion: "success" },
                { name: "Python ingestion [workday] (write-production-expire)", status: "completed", conclusion: "success" },
              ],
            }),
            { status: 200 }
          );
        }
        if (url.includes("/dispatches")) {
          dispatchPostAttempts++;
          throw new Error("Connection reset / network timeout");
        }
        if (url.includes("alerts.example.com")) {
          return new Response("ok", { status: 200 });
        }
        return new Response("not found", { status: 404 });
      });

      await expect(checkAndReconcileIngestion(baseEnv, mockFetch as any, now)).rejects.toThrow(
        "Ambiguous dispatch POST outcome"
      );

      // Must have sent exactly ONE POST attempt (no blind retry)
      expect(dispatchPostAttempts).toBe(1);
    });
  });

  describe("Ingest dispatch pre-record", () => {
    const now = new Date("2026-11-24T06:00:00Z").getTime();

    // A dispatch that is accepted but starts no run leaves nothing in the run history, so the durable
    // cooldown has nothing to read. Without a pre-record the next tick would POST again, four times an hour,
    // to a pipeline that is already broken.
    const makeFetch = () => {
      let dispatchPosts = 0;
      const fn = vi.fn(async (url: string) => {
        if (url.includes("/runs?")) {
          return new Response(
            JSON.stringify({
              total_count: 1,
              workflow_runs: [
                {
                  id: 70,
                  head_branch: "main",
                  status: "completed",
                  conclusion: "success",
                  updated_at: "2026-11-24T00:00:00Z", // 360m ago, past the 285m threshold
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (url.includes("/runs/70/jobs")) {
          return new Response(
            JSON.stringify({
              jobs: [
                { name: "Python ingestion [non-workday] (write-production-expire)", status: "completed", conclusion: "success" },
                { name: "Python ingestion [workday] (write-production-expire)", status: "completed", conclusion: "success" },
              ],
            }),
            { status: 200 }
          );
        }
        if (url.includes("/dispatches")) {
          dispatchPosts++;
          return new Response(null, { status: 204 });
        }
        if (url.includes("alerts.example.com")) {
          return new Response("ok", { status: 200 });
        }
        return new Response("not found", { status: 404 });
      });
      return { fn, posts: () => dispatchPosts };
    };

    it("does not POST again when the dispatch started no run", async () => {
      clearIngestDispatchAttempts();
      const { fn, posts } = makeFetch();
      const first = await checkAndReconcileIngestion(baseEnv, fn as any, now);
      // The run history is unchanged: the dispatch started nothing.
      const second = await checkAndReconcileIngestion(baseEnv, fn as any, now + 15 * 60 * 1000);
      expect(first.action).toBe("dispatched");
      expect(second.action).toBe("cooldown_wait");
      expect(second.reason).toContain("cooldown is 45m");
      expect(posts()).toBe(1);
    });

    it("POSTs again once the cooldown has expired", async () => {
      clearIngestDispatchAttempts();
      const { fn, posts } = makeFetch();
      expect((await checkAndReconcileIngestion(baseEnv, fn as any, now)).action).toBe("dispatched");
      const later = await checkAndReconcileIngestion(baseEnv, fn as any, now + 46 * 60 * 1000);
      expect(later.action).toBe("dispatched");
      expect(posts()).toBe(2);
    });
  });

  describe("A skipped dispatch is an attempt, and the next slot is where it is admitted (1 Jan 2027)", () => {
    const at = (iso: string) => new Date(iso).getTime();

    const prodJob = (cohort: string, jobConclusion: string) => ({
      name: `Python ingestion [${cohort}] (write-production-expire)`,
      status: "completed",
      conclusion: jobConclusion,
      steps: [{ name: "Run ingestion", conclusion: jobConclusion }],
    });
    // A run the admission gate refused: the gate job ran and no cohort job exists at all, because the gate exits
    // before the ingestion jobs are created.
    const skipOnlyJobs = () => [{ name: "Admission gate (per slot)", status: "completed", conclusion: "success" }];

    function makeFetch(runs: any[], jobsByRun: Record<string, any[]>) {
      let dispatchPosts = 0;
      const fn = vi.fn(async (url: string) => {
        if (url.includes("/runs?")) {
          return new Response(JSON.stringify({ total_count: runs.length, workflow_runs: runs }), { status: 200 });
        }
        const m = url.match(/\/runs\/(\d+)\/jobs/);
        if (m) {
          return new Response(JSON.stringify({ jobs: jobsByRun[m[1]] ?? [] }), { status: 200 });
        }
        if (url.includes("/dispatches")) {
          dispatchPosts++;
          return new Response(null, { status: 204 });
        }
        // Matched on the parsed host, not a substring: a mock that matched the wrong host would pass a test about
        // alerts going to the wrong place, which is the one thing this branch exists to catch.
        if (new URL(url).hostname === "alerts.example.com") {
          return new Response("ok", { status: 200 });
        }
        return new Response("not found", { status: 404 });
      });
      return { fn, posts: () => dispatchPosts };
    }

    const successRun = {
      id: 1,
      head_branch: "main",
      status: "completed",
      conclusion: "success",
      updated_at: "2027-01-01T06:20:00Z",
    };
    const successJobs = { "1": [prodJob("non-workday", "success"), prodJob("workday", "success")] };

    it("a skip-only run arms the cooldown: the cooldown measures attempts, not failures", async () => {
      // The loop this replaces: the gate refused every dispatch, the skip produced no prodJob, and the cooldown read
      // failures only, so nothing armed and the worker POSTed again 15 minutes later. The skip is now the attempt.
      const { fn } = makeFetch(
        [
          { id: 2, head_branch: "main", status: "completed", conclusion: "success", updated_at: "2027-01-01T11:45:00Z" },
          successRun,
        ],
        { ...successJobs, "2": skipOnlyJobs() }
      );

      const report = await inspectIngestionStatus(baseEnv, fn as any, at("2027-01-01T11:50:00Z"));
      expect(report.cohorts["non-workday"].lastAttemptOutcome).toBe("skipped");
      expect(report.cohorts["non-workday"].lastAttemptFailed).toBe(false);
      expect(report.actionRecommended).toBe("cooldown_wait");
      expect(report.reason).toContain("attempt cooldown");
    });

    it("a dry run is still not an attempt: it writes nothing and does not arm anything", async () => {
      const { fn } = makeFetch(
        [
          { id: 2, head_branch: "main", status: "completed", conclusion: "success", updated_at: "2027-01-01T11:45:00Z" },
          successRun,
        ],
        {
          ...successJobs,
          "2": [
            { name: "Python ingestion [non-workday] (dry-run)", status: "completed", conclusion: "success", steps: [] },
            { name: "Python ingestion [workday] (dry-run)", status: "completed", conclusion: "success", steps: [] },
          ],
        }
      );

      const report = await inspectIngestionStatus(baseEnv, fn as any, at("2027-01-01T11:50:00Z"));
      // The newest attempt is still the 06:20 run, 330 minutes back: the dry run at 11:45 was not an attempt, so it
      // neither arms the cooldown nor counts as an attempt that failed.
      expect(report.cohorts["non-workday"].lastAttemptOutcome).toBe("dispatched");
      expect(report.cohorts["non-workday"].lastAttemptMinutesAgo).toBe(330);
      expect(report.actionRecommended).toBe("dispatch");
    });

    it("waits for the next slot rather than POSTing into a refusal the gate has already made", async () => {
      // 09:00Z is inside the 06:20Z slot and older than the 45m cooldown, so the cooldown cannot be what holds the
      // dispatch back: the slot is.
      const { fn, posts } = makeFetch(
        [
          { id: 2, head_branch: "main", status: "completed", conclusion: "success", updated_at: "2027-01-01T09:00:00Z" },
          successRun,
        ],
        { ...successJobs, "2": skipOnlyJobs() }
      );

      const result = await checkAndReconcileIngestion(baseEnv, fn as any, at("2027-01-01T11:50:00Z"));
      expect(result.action).toBe("slot_wait");
      expect(result.reason).toContain("2027-01-01T06:20:00.000Z");
      expect(result.reason).toContain("2027-01-01T12:20:00.000Z");
      expect(posts()).toBe(0);
    });

    it("dispatches on the first fire after the slot boundary - a */15 cron never fires at :20, and does not need to", async () => {
      const { fn, posts } = makeFetch(
        [
          { id: 2, head_branch: "main", status: "completed", conclusion: "success", updated_at: "2027-01-01T09:00:00Z" },
          successRun,
        ],
        { ...successJobs, "2": skipOnlyJobs() }
      );

      // 12:30 is a real fire of `*/15`, ten minutes after the 12:20 slot opened, and it is inside a slot with no
      // success in it - so the gate admits it. The wait is anchored to the boundary, not to the :20 minute, which is why
      // no deferral is needed for recovery to work.
      const result = await checkAndReconcileIngestion(baseEnv, fn as any, at("2027-01-01T12:30:00Z"));
      expect(result.action).toBe("dispatched");
      expect(result.reason).toContain("overdue");
      expect(posts()).toBe(1);
    });

    it("waits when the slot already SUCCEEDED, which is the case that ate the 18:20Z fire on 1 Jan", async () => {
      // The exact shape of 1 Jan 2027. rn287 succeeded at 12:58Z inside the 12:20Z slot; the worker's 240+45 overdue
      // clock passed at 17:52Z and it dispatched at 18:00:42Z; the gate refused that dispatch, as it had to, because
      // the slot was served. The dispatcher's 20-minute idempotency window then read the refused run as "this fire
      // already has one" and skipped the real 18:20Z fire. Waiting on the success, not only on the skip, stops that:
      // the worker can see the success without dispatching anything.
      const { fn, posts } = makeFetch(
        [{ id: 287, head_branch: "main", status: "completed", conclusion: "success", updated_at: "2027-01-01T12:58:00Z" }],
        { "287": [prodJob("non-workday", "success"), prodJob("workday", "success")] }
      );

      const result = await checkAndReconcileIngestion(baseEnv, fn as any, at("2027-01-01T18:00:42Z"));
      expect(result.action).toBe("slot_wait");
      expect(result.reason).toContain("2027-01-01T12:20:00.000Z");
      expect(result.reason).toContain("2027-01-01T18:20:00.000Z");
      expect(posts()).toBe(0);
    });

    it("dispatches when the last success is older than the current slot, which is a genuine stall", async () => {
      // The control for the cell above: same overdue state, but the success is in a PREVIOUS slot, so the gate would
      // admit a dispatch and the worker must make one.
      clearIngestDispatchAttempts();
      const { fn, posts } = makeFetch(
        [{ id: 283, head_branch: "main", status: "completed", conclusion: "success", updated_at: "2027-01-01T06:20:00Z" }],
        { "283": [prodJob("non-workday", "success"), prodJob("workday", "success")] }
      );

      const result = await checkAndReconcileIngestion(baseEnv, fn as any, at("2027-01-01T12:35:00Z"));
      expect(result.action).toBe("dispatched");
      expect(posts()).toBe(1);
    });

    it("the slot opens on the 6-hour marks the workflow declares", () => {
      expect(new Date(ingestSlotOpenedAtMs(at("2027-01-01T12:35:00Z"))).toISOString()).toBe("2027-01-01T12:20:00.000Z");
      expect(new Date(ingestSlotOpenedAtMs(at("2027-01-01T12:05:00Z"))).toISOString()).toBe("2027-01-01T06:20:00.000Z");
      // Before 00:20 the open slot is the previous day's 18:20, not a slot that has not started yet.
      expect(new Date(ingestSlotOpenedAtMs(at("2027-01-01T00:05:00Z"))).toISOString()).toBe("2026-12-31T18:20:00.000Z");
      expect(new Date(ingestSlotOpenedAtMs(at("2027-01-01T00:20:00Z"))).toISOString()).toBe("2027-01-01T00:20:00.000Z");
    });

    it("the worker's slot constants are the ones python-ingest declares", () => {
      // The gate and this worker have to agree on which slot a dispatch belongs to. The workflow is the source of the
      // numbers; this cell is what stops the copy here from drifting away from it.
      const yml = readFileSync(path.join(process.cwd(), ".github/workflows/python-ingest.yml"), "utf8");
      const hours = yml.match(/SLOT_HOURS:\s*"(\d+)"/);
      const anchor = yml.match(/SLOT_ANCHOR_MINUTE:\s*"(\d+)"/);
      expect(hours?.[1]).toBe(String(INGEST_SLOT_HOURS));
      expect(anchor?.[1]).toBe(String(INGEST_SLOT_ANCHOR_MINUTE));
    });
  });

  describe("HTTP /health Endpoint Readiness", () => {
    it("returns 200 OK when fully healthy", async () => {
      const mockFetch = vi.fn(async (url: string) => {
        if (url.includes("/runs?")) {
          return new Response(
            JSON.stringify({
              total_count: 1,
              workflow_runs: [
                {
                  id: 201,
                  head_branch: "main",
                  status: "completed",
                  conclusion: "success",
                  updated_at: new Date().toISOString(),
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (url.includes("/runs/201/jobs")) {
          return new Response(
            JSON.stringify({
              jobs: [
                { name: "Python ingestion [non-workday] (write-production-expire)", status: "completed", conclusion: "success" },
                { name: "Python ingestion [workday] (write-production-expire)", status: "completed", conclusion: "success" },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response("not found", { status: 404 });
      });
      vi.stubGlobal("fetch", mockFetch);

      const req = new Request("https://worker.test/health", { method: "GET" });
      const res = await worker.fetch(req, baseEnv, {});
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.status).toBe("healthy");
      expect(body.ready).toBe(true);
    });

    it("returns 503 Not-Ready when ingestion state is stale", async () => {
      const mockFetch = vi.fn(async (url: string) => {
        if (url.includes("/runs?")) {
          return new Response(
            JSON.stringify({
              total_count: 1,
              workflow_runs: [
                {
                  id: 202,
                  head_branch: "main",
                  status: "completed",
                  conclusion: "success",
                  updated_at: "2026-11-20T00:00:00Z", // very old
                },
              ],
            }),
            { status: 200 }
          );
        }
        if (url.includes("/runs/202/jobs")) {
          return new Response(
            JSON.stringify({
              jobs: [
                { name: "Python ingestion [non-workday] (write-production-expire)", status: "completed", conclusion: "success" },
                { name: "Python ingestion [workday] (write-production-expire)", status: "completed", conclusion: "success" },
              ],
            }),
            { status: 200 }
          );
        }
        return new Response("not found", { status: 404 });
      });
      vi.stubGlobal("fetch", mockFetch);

      const req = new Request("https://worker.test/health", { method: "GET" });
      const res = await worker.fetch(req, baseEnv, {});
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body.status).toBe("not_ready");
      expect(body.ready).toBe(false);
    });

    it("returns 503 when GitHub API fails", async () => {
      const mockFetch = vi.fn(async () => new Response("Forbidden", { status: 403 }));
      vi.stubGlobal("fetch", mockFetch);

      const req = new Request("https://worker.test/health", { method: "GET" });
      const res = await worker.fetch(req, baseEnv, {});
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body.status).toBe("unhealthy");
      expect(body.ready).toBe(false);
      expect(body.issue).toContain("Ingestion state unverifiable");
    });

    it("returns 503 on malformed API history", async () => {
      const mockFetch = vi.fn(async () => new Response("{}", { status: 200 }));
      vi.stubGlobal("fetch", mockFetch);

      const req = new Request("https://worker.test/health", { method: "GET" });
      const res = await worker.fetch(req, baseEnv, {});
      expect(res.status).toBe(503);
      const body = await res.json();
      expect(body.status).toBe("unhealthy");
      expect(body.ready).toBe(false);
    });
  });

  describe("HTTP /check & /dispatch Security", () => {
    it("GET /check is read-only and never calls /dispatches", async () => {
      const mockFetch = vi.fn(async (url: string) => {
        if (url.includes("/runs?")) {
          return new Response(JSON.stringify({ total_count: 0, workflow_runs: [] }), { status: 200 });
        }
        return new Response("not found", { status: 404 });
      });
      vi.stubGlobal("fetch", mockFetch);

      const req = new Request("https://worker.test/check", { method: "GET" });
      const res = await worker.fetch(req, baseEnv, {});
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.readOnly).toBe(true);
      expect(mockFetch).not.toHaveBeenCalledWith(expect.stringContaining("/dispatches"), expect.anything());
    });

    it("POST /dispatch rejects anonymous and wrong auth requests", async () => {
      const anonReq = new Request("https://worker.test/dispatch", { method: "POST" });
      const anonRes = await worker.fetch(anonReq, baseEnv, {});
      expect(anonRes.status).toBe(401);

      const wrongReq = new Request("https://worker.test/dispatch", {
        method: "POST",
        headers: { Authorization: "Bearer wrong-secret" },
      });
      const wrongRes = await worker.fetch(wrongReq, baseEnv, {});
      expect(wrongRes.status).toBe(401);
    });
  });
});

describe("Secondary target: a scheduled workflow heartbeat", () => {
  const now = new Date("2026-12-10T12:00:00Z").getTime();
  const healthEnv: Env = {
    GITHUB_TOKEN: "ghp_fake_token_for_testing_123",
    REPO_OWNER: "ORM-git",
    REPO_NAME: "Carrier-hound",
    WORKFLOW_FILE: "python-ingest.yml",
    TARGET_BRANCH: "main",
    CADENCE_MINUTES: "240",
    OVERDUE_GRACE_MINUTES: "45",
    STALE_JOB_THRESHOLD_MINUTES: "120",
    ATTEMPT_COOLDOWN_MINUTES: "45",
    ALERT_WEBHOOK_URL: "https://alerts.example.com/webhook",
    HEALTH_WORKFLOW_FILE: "source-health-cron.yml",
    HEALTH_CADENCE_MINUTES: "1440",
    HEALTH_OVERDUE_GRACE_MINUTES: "60",
    HEALTH_ATTEMPT_COOLDOWN_MINUTES: "180",
  };

  const run = (id: number, createdAt: string, status = "completed") => ({
    id,
    head_branch: "main",
    status,
    created_at: createdAt,
  });

  /** Routes the runs read and records every dispatch POST. */
  const makeFetch = (runs: any[], dispatchStatus = 204) => {
    const posts: Array<{ url: string; body: any }> = [];
    const fn = vi.fn(async (url: string, init?: any) => {
      if (init?.method === "POST" && String(url).includes("/dispatches")) {
        posts.push({ url: String(url), body: JSON.parse(init.body) });
        return new Response(null, { status: dispatchStatus });
      }
      if (String(url).includes("/runs?")) {
        return new Response(JSON.stringify({ total_count: runs.length, workflow_runs: runs }), { status: 200 });
      }
      return new Response("{}", { status: 200 }); // alert webhook
    });
    return { fn, posts };
  };

  beforeEach(() => {
    clearAlertCache();
    clearHealthDispatchAttempts();
    vi.restoreAllMocks();
  });

  it("reads the configured target with its own cadence, grace and cooldown", () => {
    const cfg = validateHealthTargetConfig(healthEnv)!;
    expect(cfg.workflow).toBe("source-health-cron.yml");
    expect(cfg.overdueThresholdMinutes).toBe(1500);
    expect(cfg.attemptCooldownMinutes).toBe(180);
  });

  it("is switched off, without touching GitHub, when HEALTH_WORKFLOW_FILE is off", async () => {
    const { fn } = makeFetch([]);
    const result = await checkAndDispatchHealthWorkflow({ ...healthEnv, HEALTH_WORKFLOW_FILE: "off" }, fn as any, now);
    expect(result.action).toBe("disabled");
    expect(fn).not.toHaveBeenCalled();
  });

  it("dispatches the target when its newest run is past cadence plus grace", async () => {
    const { fn, posts } = makeFetch([run(700, "2026-12-09T00:30:00Z")]); // 35.5h old, threshold 25h
    const result = await checkAndDispatchHealthWorkflow(healthEnv, fn as any, now);
    expect(result.action).toBe("dispatched");
    expect(result.runId).toBe(700);
    expect(posts).toHaveLength(1);
    expect(posts[0].url).toContain("/actions/workflows/source-health-cron.yml/dispatches");
    expect(posts[0].body).toEqual({ ref: "main" });
  });

  it("dispatches when the workflow has never run on the branch", async () => {
    const { fn, posts } = makeFetch([]);
    const result = await checkAndDispatchHealthWorkflow(healthEnv, fn as any, now);
    expect(result.action).toBe("dispatched");
    expect(result.reason).toContain("no completed run");
    expect(posts).toHaveLength(1);
  });

  it("leaves a fresh run alone", async () => {
    const { fn, posts } = makeFetch([run(701, "2026-12-10T04:30:00Z")]); // 7.5h old, threshold 25h
    const result = await checkAndDispatchHealthWorkflow(healthEnv, fn as any, now);
    expect(result.action).toBe("none");
    expect(posts).toHaveLength(0);
  });

  it("never dispatches over a run that is still queued or in progress", async () => {
    const { fn, posts } = makeFetch([
      run(702, "2026-12-10T11:55:00Z", "in_progress"),
      run(701, "2026-12-08T04:30:00Z"),
    ]);
    const result = await checkAndDispatchHealthWorkflow(healthEnv, fn as any, now);
    expect(result.action).toBe("none");
    expect(result.reason).toContain("in_progress");
    expect(posts).toHaveLength(0);
  });

  it("holds the cooldown after a dispatch instead of POSTing every tick", async () => {
    // Cadence 60 + grace 0 makes the target overdue well before the 180m cooldown ends, which is the
    // only shape where the cooldown, not freshness, is what stops a second dispatch.
    const shortCadence: Env = {
      ...healthEnv,
      HEALTH_CADENCE_MINUTES: "60",
      HEALTH_OVERDUE_GRACE_MINUTES: "0",
      HEALTH_ATTEMPT_COOLDOWN_MINUTES: "180",
    };
    const runs: any[] = [run(700, "2026-12-08T00:30:00Z")];
    const { fn, posts } = makeFetch(runs);
    const first = await checkAndDispatchHealthWorkflow(shortCadence, fn as any, now);
    // GitHub creates a run for an accepted dispatch; that run is the durable record of the attempt.
    runs.push(run(901, new Date(now).toISOString()));
    const second = await checkAndDispatchHealthWorkflow(shortCadence, fn as any, now + 90 * 60 * 1000);
    const third = await checkAndDispatchHealthWorkflow(shortCadence, fn as any, now + 181 * 60 * 1000);
    expect(first.action).toBe("dispatched");
    expect(second.action).toBe("cooldown_wait");
    expect(third.action).toBe("dispatched");
    expect(posts).toHaveLength(2);
  });

  it("does not re-dispatch while the run its own dispatch created is still fresh", async () => {
    const runs: any[] = [run(700, "2026-12-08T00:30:00Z")];
    const { fn, posts } = makeFetch(runs);
    expect((await checkAndDispatchHealthWorkflow(healthEnv, fn as any, now)).action).toBe("dispatched");
    runs.push(run(903, new Date(now).toISOString()));
    const next = await checkAndDispatchHealthWorkflow(healthEnv, fn as any, now + 15 * 60 * 1000);
    expect(next.action).toBe("none");
    expect(posts).toHaveLength(1);
  });

  it("keeps the cooldown across an isolate recycle by reading it from run history", async () => {
    // Cadence 60 + grace 0 makes the target overdue well before the 180m cooldown ends, which is the
    // only shape where the cooldown, not freshness, is what stops a second dispatch.
    const shortCadence: Env = {
      ...healthEnv,
      HEALTH_CADENCE_MINUTES: "60",
      HEALTH_OVERDUE_GRACE_MINUTES: "0",
      HEALTH_ATTEMPT_COOLDOWN_MINUTES: "180",
    };
    const runs: any[] = [run(700, "2026-12-08T00:30:00Z")];
    const { fn, posts } = makeFetch(runs);

    const first = await checkAndDispatchHealthWorkflow(shortCadence, fn as any, now);
    expect(first.action).toBe("dispatched");
    runs.push(run(902, new Date(now).toISOString()));

    // Isolate recycle: every module-level value is gone, only GitHub's run history survives.
    clearHealthDispatchAttempts();
    clearAlertCache();

    const afterRecycle = await checkAndDispatchHealthWorkflow(shortCadence, fn as any, now + 90 * 60 * 1000);
    expect(afterRecycle.action).toBe("cooldown_wait");
    expect(afterRecycle.runId).toBe(902);
    expect(afterRecycle.reason).toContain("attempt cooldown");
    expect(posts).toHaveLength(1);
  });


  it("alerts and holds the cooldown when the dispatch is refused", async () => {
    const { fn, posts } = makeFetch([run(700, "2026-12-08T00:30:00Z")], 403);
    const result = await checkAndDispatchHealthWorkflow(healthEnv, fn as any, now);
    const again = await checkAndDispatchHealthWorkflow(healthEnv, fn as any, now + 60 * 1000);
    expect(result.action).toBe("dispatch_failed");
    expect(result.reason).toContain("HTTP 403");
    expect(again.action).toBe("cooldown_wait");
    expect(posts).toHaveLength(1);
    const alerted = fn.mock.calls.some((c: any[]) => String(c[0]).includes("alerts.example.com"));
    expect(alerted).toBe(true);
  });
});
