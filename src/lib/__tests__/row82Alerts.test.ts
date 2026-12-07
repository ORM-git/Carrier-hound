/** Row 82 scheduled alerts runner: pure compute, paged read with a mocked client, delivery with mocked email + Sentry. */
import fs from "node:fs";
import { describe, expect, it, vi } from "vitest";
import {
  CONFIG_PATH, computeRow82, deliver, fetchActiveJobs, hasRepostColumn, parseConfig, summarize, type JobRow,
} from "../../../scripts/row82-alerts";
import { buildSourceHealthMail } from "@/lib/observability/sourceHealthEmail";

const NOW = "2026-12-07T12:00:00.000Z";
const ago = (h: number) => new Date(Date.parse(NOW) - h * 3_600_000).toISOString();
const cfg = parseConfig(fs.readFileSync(CONFIG_PATH, "utf8"));
const job = (o: Partial<JobRow> = {}): JobRow => ({
  source: "greenhouse", company: "Acme Corp", title: "Senior Engineer", country_code: "US",
  apply_url: "https://boards.greenhouse.io/acme/jobs/1", last_seen_at: ago(2), role_category: "SDE", ...o,
});
// Enough jobs to cover every tracked cell well above the minimum, unique requisitions.
const healthy = (): JobRow[] => cfg.trackedCoverage.countries.flatMap((cc) => cfg.trackedCoverage.categories.flatMap((cat) =>
  Array.from({ length: 6 }, (_, i) => job({ country_code: cc, role_category: cat, title: `Engineer ${cc} ${cat} ${i}`, apply_url: `https://x.test/${cc}/${cat}/${i}` }))));

describe("config", () => {
  it("the repo config parses and holds every threshold", () => {
    expect(cfg.thresholds).toMatchObject({ maxFreshnessLagP90Hours: expect.any(Number), maxDuplicateRate: expect.any(Number) });
    expect(cfg.workdayFreshnessLag.warningMs).toBeGreaterThan(0);
  });
  it("a missing threshold is refused, never defaulted", () => {
    const bad = JSON.parse(fs.readFileSync(CONFIG_PATH, "utf8"));
    delete bad.thresholds.maxDuplicateRate;
    expect(() => parseConfig(JSON.stringify(bad))).toThrow(/maxDuplicateRate/);
  });
});

describe("computeRow82", () => {
  it("healthy inventory: no alerts; repost unverifiable without the column (never 0%)", () => {
    const r = computeRow82(healthy(), false, cfg, NOW);
    expect(r.alerts).toEqual([]);
    expect(r.rates.repostRate).toBeNull();
    expect(r.repost_status).toMatch(/unverifiable/);
    expect(r.freshness.p50).toBeCloseTo(2);
    expect(r.freshness).toHaveProperty("p90");
    expect(r.freshness).toHaveProperty("p99");
  });

  it("duplicate requisitions (same role, apply URL equal after normalisation) cross the duplicate threshold", () => {
    const rows = healthy();
    rows.push(...Array.from({ length: 20 }, (_, i) => job({ source: i % 2 ? "lever" : "ashby", apply_url: "https://boards.greenhouse.io/acme/jobs/1?utm_source=x" })));
    const r = computeRow82(rows, false, cfg, NOW);
    expect(r.rates.duplicateCopies).toBeGreaterThan(0);
    expect(r.alerts.map((a) => a.kind)).toContain("duplicate_rate_exceeded");
  });

  it("repost rate is measured once the column exists", () => {
    const rows = healthy().map((r, i) => ({ ...r, repost_count: i % 3 === 0 ? 1 : 0 }));
    const r = computeRow82(rows, true, cfg, NOW);
    expect(r.rates.repostRate).toBeGreaterThan(cfg.thresholds.maxRepostRate);
    expect(r.alerts.map((a) => a.kind)).toContain("repost_rate_exceeded");
  });

  it("a stale source alerts per source; a missing tracked country x occupation cell alerts as zero", () => {
    const rows = healthy().filter((r) => !(r.country_code === "DE" && r.role_category === "DATA"));
    rows.push(job({ source: "workday", last_seen_at: ago(500), title: "Old role", apply_url: "https://x.test/old" }));
    const details = computeRow82(rows, false, cfg, NOW).alerts.map((a) => a.detail);
    expect(details).toContain("DE/DATA: 0 jobs below minimum 5");
    expect(details.some((d) => d.startsWith("workday: p90 freshness lag"))).toBe(true);
  });

  it("untracked cells are reported but never alert", () => {
    const r = computeRow82([...healthy(), job({ country_code: "NP", role_category: "SDE", apply_url: "https://x.test/np" })], false, cfg, NOW);
    expect(r.coverage.find((c) => c.countryCode === "NP")?.count).toBe(1);
    expect(r.alerts).toEqual([]);
  });

  it("a workday ingest report goes through row82AlertEvaluator with the config's thresholds", () => {
    const report = { dry_run: false, finished_at: NOW, sources: [{ source: "workday:slow", source_type: "workday", last_success_at: ago(100) }] };
    const r = computeRow82(healthy(), false, cfg, NOW, report);
    expect(r.workday_report?.events[0]).toMatchObject({ source: "workday:slow", severity: "critical" });
    expect(r.alerts.map((a) => a.kind)).toEqual(["workday_freshness_lag_exceeded"]);
  });
});

describe("fetchActiveJobs", () => {
  function client(rows: JobRow[], error?: { message: string }) {
    const calls: Array<{ cols: string; ors: string[]; range: [number, number] }> = [];
    return {
      calls,
      from(t: string) {
        expect(t).toBe("jobs");
        const st = { cols: "", ors: [] as string[] };
        const q: any = {
          select(c: string) { st.cols = c; return q; },
          or(f: string) { st.ors.push(f); return q; },
          order() { return q; },
          range(a: number, b: number) {
            calls.push({ ...st, range: [a, b] });
            return Promise.resolve(error ? { data: null, error } : { data: rows.slice(a, b + 1), error: null });
          },
        };
        return q;
      },
    };
  }

  it("pages active + visible rows only and asks for repost_count only when it exists", async () => {
    const c = client(healthy());
    const rows = await fetchActiveJobs(c, false, 50);
    expect(rows).toHaveLength(healthy().length);
    expect(c.calls[0].ors).toEqual(["is_active.eq.true,status.eq.active", "source_type.is.null,source_type.neq.jobspy"]);
    expect(c.calls[0].cols).not.toContain("repost_count");
    const c2 = client([]);
    await fetchActiveJobs(c2, true);
    expect(c2.calls[0].cols).toContain("repost_count");
  });

  it("a read error throws (exit 2 upstream) instead of evaluating partial data", async () => {
    await expect(fetchActiveJobs(client([], { message: "denied" }), false)).rejects.toThrow(/denied/);
  });
});

describe("hasRepostColumn", () => {
  const probe = (error: unknown) => ({ from: () => ({ select: () => ({ limit: () => Promise.resolve({ error }) }) }) });
  it("missing column = false, present = true, any other error throws", async () => {
    expect(await hasRepostColumn(probe(null))).toBe(true);
    expect(await hasRepostColumn(probe({ code: "42703", message: "column jobs.repost_count does not exist" }))).toBe(false);
    await expect(hasRepostColumn(probe({ code: "57014", message: "timeout" }))).rejects.toThrow(/timeout/);
  });
});

describe("delivery through the source-health email + Sentry path", () => {
  const env = { APPS_SCRIPT_MAIL_URL: "https://mail.test/exec", APPS_SCRIPT_MAIL_SECRET: "s", SOURCE_HEALTH_ALERT_EMAIL: "owner@example.com" };

  it("sends one mail with its own dedupe key and one Sentry message", async () => {
    const dispatch = vi.fn().mockResolvedValue({ ok: true, reply: "ok" });
    const sentry = vi.fn().mockResolvedValue(undefined);
    const alerts = computeRow82([job({ source: "workday", last_seen_at: ago(500) })], false, cfg, NOW).alerts;
    const r = await deliver(alerts, { env, dispatch, sentry }, { at: NOW });
    expect(r.email).toBe("sent");
    const payload = dispatch.mock.calls[0][0].payload;
    expect(payload.dedupeKey).toBe("source-health-row82-degraded-2026-12-07");
    expect(payload.subject).toContain("row82 DEGRADED");
    expect(payload.body).toContain(summarize(alerts).slice(0, 80));
    expect(sentry).toHaveBeenCalledWith("row82-alerts", expect.stringContaining("[row82]"), expect.objectContaining({ test: false }));
  });

  it("test alert is clearly labelled and uses a separate dedupe key", async () => {
    const dispatch = vi.fn().mockResolvedValue({ ok: true, reply: "ok" });
    const sentry = vi.fn().mockResolvedValue(undefined);
    await deliver([], { env, dispatch, sentry }, { test: true, at: NOW });
    const payload = dispatch.mock.calls[0][0].payload;
    expect(payload.dedupeKey).toBe("source-health-row82-test-degraded-2026-12-07");
    expect(payload.body).toContain("TEST ALERT");
    expect(sentry.mock.calls[0][1]).toBe("[row82] TEST alert");
  });

  it("not configured: no mail, reason reported; the gate's own mail is unchanged without a topic", async () => {
    const dispatch = vi.fn();
    const r = await deliver([], { env: {}, dispatch, sentry: vi.fn().mockResolvedValue(undefined) }, { test: true, at: NOW });
    expect(r.email).toBe("not_configured");
    expect(dispatch).not.toHaveBeenCalled();
    expect(buildSourceHealthMail({ kind: "degraded", summary: "x", at: NOW }, "a@b.co").dedupeKey).toBe("source-health-degraded-2026-12-07");
  });
});
