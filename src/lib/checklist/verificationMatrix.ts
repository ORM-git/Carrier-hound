/**
 * Checklist verification matrix and closeout evidence (rows 01-04, 33, 36, 48, 83, plus all 86 rows). Pure and
 * UNWIRED: no DB call, fetch or SQL execution. QA compares live evidence against it later.
 *
 * Rules: a row becomes Built only from LIVE evidence with no open gate; Built rows stay Built unless live evidence
 * fails. Synthetic fixtures, docs claims, migration files, dropdown counts and contract tests never count as live.
 */
import { CHECKLIST_ROWS } from "@/lib/checklist/checklistRows";

export const CONTRACT_VERSION = "checklist-verification-matrix-v1";

export type Closeout = "Built" | "Partial" | "Blocked" | "Decision" | "Out of scope";
export interface MatrixRow {
  id: string;
  /** Status recorded in the owner's checklist, verbatim. */
  recordedStatus: string;
  area: string;
  title: string;
  /** Strongest current evidence pointer, verbatim from the checklist. */
  evidence: string;
  gap: string;
  closeout: Closeout;
  /** Owner decision, dependency or verification still required; null when none. */
  gate: string | null;
  buildTask: boolean;
}

export type EvidenceKind = "live" | "synthetic_fixture" | "contract_test" | "docs_claim" | "migration_file" | "dropdown_count" | "screenshot";
export interface RowEvidence { rowId: string; kind: EvidenceKind; pointer: string; passed: boolean; gateResolvedBy?: string | null }

const LIVE: EvidenceKind[] = ["live"];

/** Apply supplied evidence to one row. Only live evidence moves a row; a gate needs an explicit resolution record. */
export function evaluateRow(row: MatrixRow, evidence: RowEvidence[]): { closeout: Closeout; reason: string; counted: RowEvidence[]; ignored: RowEvidence[] } {
  const mine = evidence.filter((e) => e.rowId === row.id);
  const counted = mine.filter((e) => LIVE.includes(e.kind));
  const ignored = mine.filter((e) => !LIVE.includes(e.kind));
  if (counted.some((e) => !e.passed)) return { closeout: row.closeout === "Built" ? "Partial" : row.closeout, reason: "live evidence failed", counted, ignored };
  if (row.closeout === "Built") return { closeout: "Built", reason: "built; no failing live evidence", counted, ignored };
  if (row.closeout === "Decision" || row.closeout === "Out of scope") return { closeout: row.closeout, reason: row.gate ?? row.closeout, counted, ignored };
  const gateResolved = !row.gate || counted.some((e) => typeof e.gateResolvedBy === "string" && e.gateResolvedBy.length > 0);
  if (counted.length && gateResolved) return { closeout: "Built", reason: "passing live evidence and gate resolved", counted, ignored };
  return { closeout: row.closeout, reason: counted.length ? `gate open: ${row.gate}` : "no live evidence", counted, ignored };
}

export function buildMatrix(evidence: RowEvidence[] = []) {
  return { contractVersion: CONTRACT_VERSION, rows: CHECKLIST_ROWS.map((r) => ({ ...r, ...evaluateRow(r, evidence) })) };
}

// Row 04: speed evidence must name what it measured.
export type TimingMeasure = "network_ttfb" | "server_route" | "isolated_compute";
export function speedEvidence(e: { measure?: string | null; environment?: string | null; samples?: number | null }) {
  const ok = ["network_ttfb", "server_route", "isolated_compute"].includes(String(e?.measure)) && !!e.environment && Number.isSafeInteger(e.samples) && (e.samples as number) > 0;
  return ok ? { status: "present" as const, measure: e.measure as TimingMeasure, provesIndexOrCacheDesign: false }
    : { status: "unknown" as const, reason: "speed evidence must name measure (network_ttfb|server_route|isolated_compute), environment and sample count" };
}

// Row 48: capacity test plan. Every field is required before a run; results never become a claim without a run.
export const ROW48_CAPACITY_PLAN = {
  environment: "staging clone (not production); owner names project/branch before run",
  dataset: { jobsRows: [100_000, 1_000_000], source: "synthetic rows generated in staging; not a production copy" },
  concurrency: [10, 50, 200],
  routes: ["/api/jobs/search", "/api/jobs/recommended", "/api/jobs/[id]"],
  latencyTargetsMs: { p50: null, p95: null } as { p50: number | null; p95: number | null },
  errorBudget: { maxErrorRate: null as number | null, counts: "5xx and timeouts" },
  cost: { maxRunUsd: null as number | null, note: "owner sets budget; run aborts above it" },
  rollback: "drop staging dataset; no production change is made by the test",
  claimRule: "no million-job or production-capacity claim without measured p50/p95/error results from this plan",
} as const;
export function capacityPlanReady(plan: typeof ROW48_CAPACITY_PLAN) {
  const missing = [plan.latencyTargetsMs.p50 == null && "p50 target", plan.latencyTargetsMs.p95 == null && "p95 target",
    plan.errorBudget.maxErrorRate == null && "error budget", plan.cost.maxRunUsd == null && "cost cap"].filter(Boolean) as string[];
  return missing.length ? { status: "Decision" as const, missing } : { status: "ready_to_run" as const, missing };
}

// Row 83: read-only preflight. The SQL lives in a docs file and is never executed here.
export const ROW83_PREFLIGHT = {
  sqlFile: "docs/proposed/row83-schema-preflight.READONLY.sql",
  criteria: [
    "every migration filename in supabase/migrations appears in supabase_migrations.schema_migrations (or the owner's ledger) before any new migration",
    "jobs_source_source_job_id_unique exists on public.jobs",
    "jobs_search_vector_idx, idx_jobs_title_trgm and jobs_title_trgm_idx presence is reported (duplicate title trigram is flagged, not dropped)",
    "files annotated NOT_APPLIED are absent from the ledger",
    "EXPLAIN plans for the listed queries use an index scan; times are recorded, not judged without an owner budget",
  ],
} as const;
