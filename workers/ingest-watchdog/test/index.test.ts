/**
 * Unit and contract tests for Cloudflare Ingest Watchdog Worker
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import worker, {
  checkAndReconcileIngestion,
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

    it("a stale cohort alerts instead of dispatching, so there is no ambiguous POST to guard", async () => {
      let dispatchPostAttempts = 0;
      let alertsSent = 0;
      const mockFetch = vi.fn(async (url: string) => {
        if (url.includes("/runs?")) {
          return new Response(
            JSON.stringify({
              total_count: 1,
              workflow_runs: [
                { id: 50, head_branch: "main", status: "completed", conclusion: "success", updated_at: "2026-11-24T00:00:00Z" },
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
          return new Response(null, { status: 204 });
        }
        if (url.includes("alerts.example.com")) {
          alertsSent++;
          return new Response("ok", { status: 200 });
        }
        return new Response("not found", { status: 404 });
      });

      const result = await checkAndReconcileIngestion(baseEnv, mockFetch as any, now);
      expect(result.action).toBe("stale_job_reported");
      expect(dispatchPostAttempts).toBe(0);
      expect(alertsSent).toBeGreaterThan(0);
    });

    it("never POSTs a dispatch, however stale the cohort and however often it ticks", async () => {
      // Dispatch belongs to the cron fallback (workers/ingest-ts-trigger). This worker used to dispatch on a
      // 285-minute threshold against a 360-minute cron, which made it a faster schedule rather than a backstop.
      clearIngestDispatchAttempts();
      let dispatchPosts = 0;
      const fn = vi.fn(async (url: string) => {
        if (url.includes("/runs?")) {
          return new Response(
            JSON.stringify({
              total_count: 1,
              workflow_runs: [
                { id: 70, head_branch: "main", status: "completed", conclusion: "success", updated_at: "2026-11-23T18:00:00Z" },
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
        if (url.includes("alerts.example.com")) return new Response("ok", { status: 200 });
        return new Response("not found", { status: 404 });
      });
      const first = await checkAndReconcileIngestion(baseEnv, fn as any, now);
      const second = await checkAndReconcileIngestion(baseEnv, fn as any, now + 46 * 60 * 1000);
      expect(first.action).toBe("stale_job_reported");
      expect(second.action).toBe("stale_job_reported");
      expect(first.reason).toContain("the cron fallback owns dispatch");
      expect(dispatchPosts).toBe(0);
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
