/**
 * Row 82 scheduled alerts: duplicate and repost rates, freshness-lag quantiles (p50/p90/p99, overall and per source),
 * country x occupation coverage, plus the Workday freshness-lag evaluator on an ingest report when one is given.
 * READ-ONLY on the database: one paged SELECT on public.jobs (service role) and a column probe.
 *
 *   npx tsx scripts/row82-alerts.ts                       # dry run: prints metrics and would-be alerts, sends nothing
 *   npx tsx scripts/row82-alerts.ts --deliver             # alerts go out through the source-health email + Sentry path
 *   npx tsx scripts/row82-alerts.ts --report r.json       # also evaluates a python-ingest workday report
 *   npx tsx scripts/row82-alerts.ts --test-alert          # sends one clearly labelled TEST alert (no DB read)
 *
 * Thresholds: scripts/config/row82-alerts.json only (PROPOSAL until the owner sets them from live baselines).
 * Exit codes: 0 = evaluated (alerts or not; delivery is the signal, not a red run), 2 = config/DB unavailable,
 * 1 = --test-alert could not be delivered by email.
 */
import fs from "node:fs";
import {
  coverageMatrix, duplicateAndRepostRates, evaluateAlerts, freshnessLagQuantiles,
  type AlertCandidate, type AlertThresholds, type QuantileResult,
} from "../src/lib/ingestion/alertMetrics";
import { evaluateRow82Report, type Row82Policy } from "../src/lib/observability/row82AlertEvaluator";
import { sendSourceHealthAlert, type MailDispatch, type SourceHealthEmailEnv } from "../src/lib/observability/sourceHealthEmail";
import { VISIBLE_SOURCE_FILTER } from "../src/lib/jobs/sourcePolicy";
import { roleDedupeKey } from "./utils/crossSourceDedupe";

export const CONFIG_PATH = "scripts/config/row82-alerts.json";
export const PAGE_SIZE = 1000;
const COLUMNS = "source,company,title,country_code,apply_url,last_seen_at,role_category";

export interface Row82Config {
  thresholds: AlertThresholds;
  workdayFreshnessLag: Row82Policy["workdayFreshnessLag"];
  trackedCoverage: { countries: string[]; categories: string[] };
}
export interface JobRow {
  source: string | null; company: string | null; title: string | null; country_code: string | null;
  apply_url: string | null; last_seen_at: string | null; role_category: string | null; repost_count?: number | null;
}
export interface Row82Result {
  sampled_at: string;
  active_jobs: number;
  repost_status: "measured" | "unverifiable: jobs.repost_count is not applied";
  rates: ReturnType<typeof duplicateAndRepostRates>;
  freshness: QuantileResult;
  freshness_by_source: Record<string, QuantileResult>;
  coverage: ReturnType<typeof coverageMatrix>;
  workday_report: ReturnType<typeof evaluateRow82Report> | null;
  alerts: AlertCandidate[];
}

const posNum = (v: unknown) => typeof v === "number" && Number.isFinite(v) && v >= 0;

/** Refuses a config with a missing or non-numeric threshold: there are no defaults. */
export function parseConfig(text: string): Row82Config {
  const c = JSON.parse(text) as Row82Config;
  const t = c?.thresholds;
  const keys: Array<keyof AlertThresholds> = ["maxFreshnessLagP90Hours", "maxDuplicateRate", "maxRepostRate", "minJobsPerCoverageCell"];
  const bad = keys.filter((k) => !posNum(t?.[k]));
  if (bad.length) throw new Error(`row82 config: thresholds.${bad.join(", ")} must be non-negative numbers`);
  const cov = c.trackedCoverage;
  if (!Array.isArray(cov?.countries) || !Array.isArray(cov?.categories)) throw new Error("row82 config: trackedCoverage.countries/categories must be arrays");
  return c;
}

/** Pure. Same rows + config + clock -> same result. */
export function computeRow82(rows: JobRow[], repostKnown: boolean, cfg: Row82Config, nowIso: string, report?: unknown): Row82Result {
  const bySource: Record<string, Array<string | null>> = {};
  for (const r of rows) (bySource[r.source || "unknown"] ??= []).push(r.last_seen_at);
  const freshness = freshnessLagQuantiles(nowIso, rows.map((r) => r.last_seen_at));
  const freshness_by_source = Object.fromEntries(Object.entries(bySource).map(([s, v]) => [s, freshnessLagQuantiles(nowIso, v)]));
  const rates = duplicateAndRepostRates(rows.map((r) => ({
    dedupeHash: r.company && r.title ? roleDedupeKey({ company: r.company, title: r.title, country_code: r.country_code, apply_url: r.apply_url }) : null,
    repostCount: repostKnown && typeof r.repost_count === "number" ? r.repost_count : null,
  })));
  const tracked = cfg.trackedCoverage.countries.flatMap((countryCode) => cfg.trackedCoverage.categories.map((category) => ({ countryCode, category })));
  const trackedKeys = new Set(tracked.map((t) => `${t.countryCode}|${t.category}`));
  // Alert only on tracked cells; the full matrix is still reported for baselining.
  const coverage = coverageMatrix(rows.map((r) => ({ countryCode: r.country_code?.trim().toUpperCase() || null, category: r.role_category || null })), tracked);
  const alerts = evaluateAlerts({
    freshness, freshnessBySource: freshness_by_source, rates,
    coverage: coverage.filter((c) => trackedKeys.has(`${c.countryCode}|${c.category}`)),
  }, cfg.thresholds);
  let workday_report: Row82Result["workday_report"] = null;
  if (report !== undefined) {
    workday_report = evaluateRow82Report(report, { workdayFreshnessLag: cfg.workdayFreshnessLag });
    for (const e of workday_report.events) {
      alerts.push({ kind: "workday_freshness_lag_exceeded", value: e.value, threshold: e.threshold, detail: `workday ${e.source}: ${e.severity} ${e.reason}` });
    }
  }
  return {
    sampled_at: nowIso, active_jobs: rows.length,
    repost_status: repostKnown ? "measured" : "unverifiable: jobs.repost_count is not applied",
    rates, freshness, freshness_by_source, coverage, workday_report, alerts,
  };
}

/** False only when jobs.repost_count is truly missing (same codes as canonicalJobWrite.isMissingColumnError); other errors throw. */
export async function hasRepostColumn(supabase: any): Promise<boolean> {
  const { error } = await supabase.from("jobs").select("repost_count").limit(1);
  if (!error) return true;
  if (error.code === "42703" || error.code === "PGRST204" || /column .* does not exist|could not find the .* column/i.test(String(error.message || ""))) return false;
  throw new Error(`repost_count probe failed: ${error.message ?? "unknown"}`);
}

/** Active, visible jobs (same rule as jobs_public + sourcePolicy), ordered by id so pages never overlap. */
export async function fetchActiveJobs(supabase: any, withRepost: boolean, pageSize = PAGE_SIZE): Promise<JobRow[]> {
  const rows: JobRow[] = [];
  for (let from = 0; ; from += pageSize) {
    const { data, error } = await supabase.from("jobs").select(withRepost ? `${COLUMNS},repost_count` : COLUMNS)
      .or("is_active.eq.true,status.eq.active").or(VISIBLE_SOURCE_FILTER)
      .order("id", { ascending: true }).range(from, from + pageSize - 1);
    if (error) throw new Error(`jobs read failed: ${error.message ?? "unknown"}`);
    rows.push(...((data ?? []) as JobRow[]));
    if (!data || data.length < pageSize) return rows;
  }
}

export interface DeliveryDeps {
  env: SourceHealthEmailEnv & { GITHUB_SERVER_URL?: string; GITHUB_REPOSITORY?: string; GITHUB_RUN_ID?: string };
  dispatch: MailDispatch;
  sentry: (cron: string, message: string, extra?: Record<string, unknown>) => Promise<void>;
}

/** Summary is metric names and numbers only (no job rows, no secrets). */
export function summarize(alerts: AlertCandidate[]): string {
  return `${alerts.length} row82 alert(s): ${alerts.map((a) => a.detail).join("; ")}`.slice(0, 600);
}

export async function deliver(alerts: AlertCandidate[], deps: DeliveryDeps, opts: { test?: boolean; at: string }) {
  const summary = opts.test ? "TEST ALERT (row 82 delivery check; no metric crossed a threshold). Ignore." : summarize(alerts);
  const e = deps.env;
  const runUrl = e.GITHUB_SERVER_URL && e.GITHUB_REPOSITORY && e.GITHUB_RUN_ID ? `${e.GITHUB_SERVER_URL}/${e.GITHUB_REPOSITORY}/actions/runs/${e.GITHUB_RUN_ID}` : undefined;
  const email = await sendSourceHealthAlert({ kind: "degraded", summary, runUrl, at: opts.at, topic: opts.test ? "row82-test" : "row82" }, e, deps.dispatch);
  await deps.sentry("row82-alerts", opts.test ? "[row82] TEST alert" : `[row82] ${summary}`, { alerts: alerts.map((a) => ({ kind: a.kind, value: a.value, threshold: a.threshold })), test: Boolean(opts.test) });
  return { email: email.reason, sentry: "captured (DSN-gated; check the Sentry project)" };
}

async function realDeps(): Promise<DeliveryDeps> {
  const [{ dispatchAppsScriptMail }, { reportCronFailureMessage }] = await Promise.all([
    import("../src/lib/early-access/gmail"), import("./lib/cron-sentry"), // Sentry init only when delivering
  ]);
  return { env: process.env as DeliveryDeps["env"], dispatch: dispatchAppsScriptMail as unknown as MailDispatch, sentry: reportCronFailureMessage };
}

async function main(argv: string[]): Promise<number> {
  const at = new Date().toISOString();
  if (argv.includes("--test-alert")) {
    const r = await deliver([], await realDeps(), { test: true, at });
    console.log(JSON.stringify({ test_alert: r }));
    return r.email === "sent" ? 0 : 1;
  }
  const cfg = parseConfig(fs.readFileSync(CONFIG_PATH, "utf8"));
  const reportIdx = argv.indexOf("--report");
  const reportPath = reportIdx >= 0 ? argv[reportIdx + 1] : undefined;
  const report = reportPath && fs.existsSync(reportPath) ? JSON.parse(fs.readFileSync(reportPath, "utf8")) : undefined;
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) { console.error("[ROW82-UNAVAILABLE] Supabase service-role env is required (values redacted)."); return 2; }
  const { createClient } = await import("@supabase/supabase-js");
  const supabase = createClient(url, key, { auth: { persistSession: false } });
  const withRepost = await hasRepostColumn(supabase);
  const result = computeRow82(await fetchActiveJobs(supabase, withRepost), withRepost, cfg, at, report);
  console.log(JSON.stringify(result));
  if (result.alerts.length && argv.includes("--deliver")) console.log(JSON.stringify({ delivery: await deliver(result.alerts, await realDeps(), { at }) }));
  else if (result.alerts.length) console.log(`::notice::${result.alerts.length} row82 alert(s) not delivered (dry run; pass --deliver).`);
  return 0;
}

if (process.argv[1]?.replace(/\\/g, "/").endsWith("scripts/row82-alerts.ts")) {
  main(process.argv.slice(2)).then((code) => process.exit(code)).catch((e) => {
    console.error("[ROW82-UNAVAILABLE]", e instanceof Error ? e.message : "failed");
    process.exit(2);
  });
}
