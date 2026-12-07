/**
 * Row 82 alert evaluator. Pure: it sends, persists and schedules nothing itself. Its one caller is
 * scripts/row82-alerts.ts (--report), which delivers the events through the source-health email + Sentry path. Source of truth: docs/proposed/row82-alert-contract.md (#854). Thresholds are caller policy only;
 * there are no defaults. Event candidates are returned, never delivered.
 */
import { percentile } from "@/lib/observability/slo";
import type { SourceHealthResult } from "@/lib/observability/sourceHealth";

type Status = SourceHealthResult["status"];

/** Caller-supplied threshold policy for workday_freshness_lag (ms). At least one level is required. */
export interface Row82Policy {
  workdayFreshnessLag: { warningMs?: number; criticalMs?: number };
}

/** Contract section 6 event shape. */
export interface Row82AlertEvent {
  alert_id: string;
  metric: "workday_freshness_lag";
  source: string;
  severity: "warning" | "critical";
  state: "firing" | "resolved";
  value: number;
  threshold: number;
  sampled_at: string;
  reason: string;
}

export interface FreshnessLagResult {
  status: Status;
  reason?: string;
  sampled_at: string | null;
  samples: Array<{ source: string; lag_ms: number }>;
  /** Eligible Workday sources whose last_success_at was null or unparseable. */
  excluded_sources: number;
  /** Workday sources excluded as deferred or in cooldown. */
  deferred_sources: number;
  p50_ms: number | null;
  p95_ms: number | null;
}

export interface UndefinedMetricResult {
  status: "no_data";
  defined: false;
  value: null;
  reason: string;
}

export interface Row82Evaluation {
  workday_freshness_lag: FreshnessLagResult;
  apply_url_collision_rate: UndefinedMetricResult;
  repost_rate: UndefinedMetricResult;
  country_occupation_coverage: UndefinedMetricResult;
  events: Row82AlertEvent[];
}

// Undefined metrics are no_data whatever the report holds (contract 3.1, 3.4, 3.5): never 0%, never an event.
const UNDEFINED = {
  apply_url_collision_rate: "no qualified denominator (contract 3.1, owner decision 7.3)",
  repost_rate: "no repost link to an earlier job exists (contract 3.4)",
  country_occupation_coverage: "country/occupation data is not in the report (contract 3.5)",
} as const;

const positive = (v: unknown): v is number => typeof v === "number" && Number.isFinite(v) && v > 0;

function validPolicy(policy: unknown): Row82Policy | null {
  const lag = (policy as Row82Policy | null)?.workdayFreshnessLag;
  if (!lag || typeof lag !== "object") return null;
  const { warningMs: w, criticalMs: c } = lag;
  if (w === undefined && c === undefined) return null;
  if ((w !== undefined && !positive(w)) || (c !== undefined && !positive(c))) return null;
  if (w !== undefined && c !== undefined && c < w) return null;
  return policy as Row82Policy;
}

const parse = (v: unknown) => (typeof v === "string" && v ? Date.parse(v) : NaN);

export function evaluateRow82Report(report: unknown, policy: unknown): Row82Evaluation {
  const undefinedMetrics = Object.fromEntries(
    Object.entries(UNDEFINED).map(([k, reason]) => [k, { status: "no_data", defined: false, value: null, reason }])
  ) as Pick<Row82Evaluation, keyof typeof UNDEFINED>;
  const lag = (status: Status, reason: string, extra: Partial<FreshnessLagResult> = {}): Row82Evaluation => ({
    workday_freshness_lag: {
      status, reason, sampled_at: null, samples: [], excluded_sources: 0, deferred_sources: 0,
      p50_ms: null, p95_ms: null, ...extra,
    },
    ...undefinedMetrics,
    events: [],
  });

  const pol = validPolicy(policy);
  if (!pol) return lag("invalid", "policy must set a positive warningMs and/or criticalMs (criticalMs >= warningMs); no defaults");
  if (!report || typeof report !== "object" || Array.isArray(report)) return lag("invalid", "report must be an object");
  const r = report as Record<string, unknown>;
  // Contract section 2: an absent dry_run counts as a dry run (ingest_report.py reads it with default True).
  if (r.dry_run !== false) return lag("no_data", "dry-run report");
  const finished = parse(r.finished_at);
  if (!Number.isFinite(finished)) return lag("invalid", "report finished_at is missing or unparseable");
  if (!Array.isArray(r.sources)) return lag("invalid", "report sources must be an array");

  const sampledAt = new Date(finished).toISOString();
  const deferredIds = new Set(
    (Array.isArray(r.deferred_sources) ? r.deferred_sources : []).map((d) => String((d as { source?: unknown })?.source))
  );
  const samples: FreshnessLagResult["samples"] = [];
  let excluded = 0;
  let deferred = 0;
  for (const s of r.sources as Array<Record<string, unknown>>) {
    if (s?.source_type !== "workday") continue;
    const source = String(s.source);
    // A completed board also gets cooldown_reason "completed" and a future next_eligible_at
    // (workday_schedule.record_attempt), so only a non-"completed" reason marks cooldown here.
    const cooling = s.cooldown_reason != null && s.cooldown_reason !== "completed";
    if (deferredIds.has(source) || cooling) { deferred++; continue; }
    const last = parse(s.last_success_at);
    if (!Number.isFinite(last)) { excluded++; continue; }
    samples.push({ source, lag_ms: finished - last });
  }
  // Filter before percentile(): it does not drop NaN or negative values itself (contract 3.2).
  const clean = samples.filter((x) => Number.isFinite(x.lag_ms) && x.lag_ms >= 0);
  const values = clean.map((x) => x.lag_ms);
  const base = { sampled_at: sampledAt, samples: clean, excluded_sources: excluded, deferred_sources: deferred };
  if (values.length === 0) return lag("no_data", "no eligible Workday samples", base);

  const { warningMs, criticalMs } = pol.workdayFreshnessLag;
  const events: Row82AlertEvent[] = [];
  for (const { source, lag_ms } of clean) {
    const [severity, threshold] =
      criticalMs !== undefined && lag_ms > criticalMs ? (["critical", criticalMs] as const)
      : warningMs !== undefined && lag_ms > warningMs ? (["warning", warningMs] as const)
      : [null, 0];
    if (!severity) continue;
    events.push({
      alert_id: `workday_freshness_lag:${source}:${sampledAt}`,
      metric: "workday_freshness_lag", source, severity, state: "firing",
      value: lag_ms, threshold, sampled_at: sampledAt,
      reason: `freshness lag ${lag_ms} ms exceeds ${severity} threshold ${threshold} ms`,
    });
  }
  return {
    workday_freshness_lag: {
      status: events.length ? "degraded" : "healthy", ...base,
      p50_ms: percentile(values, 50), p95_ms: percentile(values, 95),
    },
    ...undefinedMetrics,
    events,
  };
}
