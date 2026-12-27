/**
 * Freshness / status timestamp evaluator (86-list row 38). OFFLINE and UNWIRED: reads a JSON corpus of jobs-shaped
 * rows, writes nothing. "now" is a REQUIRED parameter; this file never reads the wall clock.
 * Design note: docs/freshness-timestamps.md.
 *
 *   npx tsx scripts/analysis/timestamp-freshness-evaluator.ts --now 2026-12-03T00:00:00Z [corpus.json]
 *   (default corpus: scripts/analysis/fixtures/timestamp-corpus.json, SYNTHETIC)
 *
 * Honesty rule: a missing timestamp is reported as missing, never filled from another field.
 */
import fs from "node:fs";
import path from "node:path";
import { BOARD_SEEN_WINDOW_DAYS } from "../../src/lib/ingestion/boardSeenWindow";

/** The field a corpus uses to state that a row's board was read, and when. Optional: absent means no board evidence. */
export const BOARD_SEEN_FIELD = "board_seen_at";

export const TS_FIELDS = ["posted_at", "created_at", "first_seen_at", "discovered_at", "last_seen_at", "expires_at"] as const;
type TsField = (typeof TS_FIELDS)[number];
export type TsRow = { id: string; is_active?: boolean | null; status?: string | null } & Partial<Record<TsField, string | null>> & Record<string, unknown>;

export interface Params {
  /** Reference instant (ISO). Required: tests and reports must be reproducible. */
  now: string;
  /** An active row not seen for longer than this is stale-but-listed. */
  staleAfterHours: number;
  /** posted_at within this many seconds of first_seen_at is a suspected ingestion stamp (row 38 diagnose SQL uses 5). */
  stampToleranceSeconds: number;
}

export const VIOLATIONS = [
  "unparseable_timestamp", "future_timestamp", "missing_first_seen", "last_seen_before_first_seen",
  "posted_after_first_seen", "created_after_last_seen", "suspected_stamped_posted_at",
  "missing_last_seen_while_listed", "stale_but_listed", "expired_but_listed",
] as const;
export type Violation = (typeof VIOLATIONS)[number];
export interface RowResult { id: string; violations: Array<{ kind: Violation; detail: string }> }
export interface Evaluation {
  status: "ok" | "invalid";
  reason?: string;
  rows: RowResult[];
  counts: Record<Violation, number>;
  clean: number;
}

const zero = () => Object.fromEntries(VIOLATIONS.map((v) => [v, 0])) as Record<Violation, number>;

export function evaluateTimestamps(rows: unknown, params: unknown): Evaluation {
  const p = params as Params | null;
  const res: Evaluation = { status: "ok", rows: [], counts: zero(), clean: 0 };
  const now = Date.parse(String(p?.now));
  if (!Number.isFinite(now) || typeof p?.staleAfterHours !== "number" || !(p.staleAfterHours > 0) || typeof p?.stampToleranceSeconds !== "number" || p.stampToleranceSeconds < 0)
    return { ...res, status: "invalid", reason: "params need now (ISO), staleAfterHours > 0, stampToleranceSeconds >= 0; no defaults" };
  if (!Array.isArray(rows)) return { ...res, status: "invalid", reason: "rows must be an array" };

  for (const r of rows as TsRow[]) {
    const v: RowResult["violations"] = [];
    const add = (kind: Violation, detail: string) => v.push({ kind, detail });
    const t: Partial<Record<TsField, number>> = {};
    for (const f of TS_FIELDS) {
      const raw = r?.[f];
      if (raw === null || raw === undefined || raw === "") continue;
      const ms = typeof raw === "string" ? Date.parse(raw) : NaN;
      if (!Number.isFinite(ms)) { add("unparseable_timestamp", `${f}=${JSON.stringify(raw)}`); continue; }
      t[f] = ms;
      // expires_at is legitimately in the future.
      if (f !== "expires_at" && ms > now) add("future_timestamp", `${f}=${raw} is after now`);
    }
    const listed = r?.is_active === true && r?.status === "active";
    if (t.first_seen_at === undefined) add("missing_first_seen", "first_seen_at not stated");
    if (t.first_seen_at !== undefined && t.last_seen_at !== undefined && t.last_seen_at < t.first_seen_at) add("last_seen_before_first_seen", `${r.last_seen_at} < ${r.first_seen_at}`);
    if (t.posted_at !== undefined && t.first_seen_at !== undefined) {
      const d = (t.posted_at - t.first_seen_at) / 1000;
      if (Math.abs(d) <= p.stampToleranceSeconds) add("suspected_stamped_posted_at", `posted_at within ${p.stampToleranceSeconds}s of first_seen_at`);
      else if (d > 0) add("posted_after_first_seen", `posted_at is ${Math.round(d)}s after first_seen_at`);
    }
    if (t.created_at !== undefined && t.last_seen_at !== undefined && t.created_at > t.last_seen_at) add("created_after_last_seen", `${r.created_at} > ${r.last_seen_at}`);
    if (listed && t.last_seen_at === undefined) add("missing_last_seen_while_listed", "active row with no last_seen_at");
    // 24 Dec 2026: a fresh board read counts as a fresh sighting. The board-seen flag stops moving `last_seen_at` for a
    // board it read completely, so judging liveness on the stamp alone would report the whole active corpus as stale
    // the moment the flag went on - and this evaluator is how we tell a healthy crawl from a broken one. A row that
    // carries no board liveness is judged on the stamp, exactly as before, so the corpus that has no such field is
    // unaffected. The field is read, never inferred: no board_seen_at means no board evidence, not a filled-in one.
    const boardSeenMs = Date.parse(String((r as Record<string, unknown>)[BOARD_SEEN_FIELD] ?? ""));
    const boardFresh = Number.isFinite(boardSeenMs) && now - boardSeenMs <= BOARD_SEEN_WINDOW_DAYS * 86400e3;
    if (listed && t.last_seen_at !== undefined && !boardFresh && now - t.last_seen_at > p.staleAfterHours * 3600e3)
      add("stale_but_listed", `not seen for ${Math.round((now - t.last_seen_at) / 3600e3)}h > ${p.staleAfterHours}h`);
    if (listed && t.expires_at !== undefined && t.expires_at <= now) add("expired_but_listed", `expires_at ${r.expires_at} <= now`);

    res.rows.push({ id: String(r?.id ?? ""), violations: v });
    for (const x of v) res.counts[x.kind]++;
    if (!v.length) res.clean++;
  }
  return res;
}

export function render(e: Evaluation, corpus: string, params: Params): string {
  if (e.status !== "ok") return `invalid: ${e.reason}\n`;
  return [
    `timestamp freshness evaluator over ${corpus} (now=${params.now}, staleAfterHours=${params.staleAfterHours}, stampToleranceSeconds=${params.stampToleranceSeconds})`,
    `rows=${e.rows.length} clean=${e.clean}`,
    ...VIOLATIONS.map((k) => `  ${k}=${e.counts[k]}`),
    "violations:",
    ...e.rows.filter((r) => r.violations.length).map((r) => `  ${r.id}: ${r.violations.map((x) => `${x.kind} (${x.detail})`).join("; ")}`),
  ].join("\n") + "\n";
}

if (process.argv[1] && /timestamp-freshness-evaluator\.[cm]?[tj]s$/.test(process.argv[1])) {
  const argv = process.argv.slice(2);
  const nowAt = argv.indexOf("--now");
  if (nowAt < 0 || !argv[nowAt + 1]) { process.stderr.write("--now <ISO> is required (no wall clock)\n"); process.exit(2); }
  const rest = argv.filter((_, i) => i !== nowAt && i !== nowAt + 1);
  const corpus = rest[0] ?? path.join(__dirname, "fixtures", "timestamp-corpus.json");
  const params: Params = { now: argv[nowAt + 1], staleAfterHours: 72, stampToleranceSeconds: 5 };
  process.stdout.write(render(evaluateTimestamps(JSON.parse(fs.readFileSync(corpus, "utf8")).rows, params), path.relative(process.cwd(), corpus), params));
}
