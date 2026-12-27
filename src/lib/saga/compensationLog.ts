/**
 * Compensation action log helper (Backend row: Saga Pattern).
 *
 * Today the compensations (rollbackAllQuotas, settleBudget, refundSet) run inside one request and leave no durable
 * record. This helper is the append-only recorder for them. It is NOT wired into any live flow yet, and it needs the
 * owner-applied table public.compensation_log (proposed SQL, not in migrations). Until that table exists every call
 * returns { ok: false } and never throws, so nothing in a request can break because of it.
 *
 * Stores: saga name, step name, an opaque reference id, a status and small sanitized detail. Never row data, emails,
 * tokens or payment details (detail goes through sanitizeAuditMetadata, 4 KB cap).
 */
import { getSupabaseAdmin } from "../admin/auth";
import { sanitizeAuditMetadata } from "../admin/auditLog";
import { createLogger } from "@/lib/observability/logger";

const log = createLogger({ context: { module: "saga/compensationLog" } });

export const COMPENSATION_STATUSES = ["started", "succeeded", "failed", "skipped"] as const;
export type CompensationStatus = (typeof COMPENSATION_STATUSES)[number];

export interface CompensationEntry {
  saga: string;
  step: string;
  refId?: string | null;
  status: CompensationStatus;
  attempt?: number;
  detail?: Record<string, unknown> | null;
}

export interface CompensationRow {
  saga: string;
  step: string;
  ref_id: string | null;
  status: CompensationStatus;
  attempt: number;
  detail: Record<string, unknown>;
}

const NAME_RE = /^[a-z][a-z0-9_.:-]{0,63}$/;
const REF_RE = /^[A-Za-z0-9_.:-]{1,128}$/;

/** Validate and normalize one entry. Returns null when it is invalid (callers never throw on this). */
export function toCompensationRow(entry: CompensationEntry): CompensationRow | null {
  if (!entry || !NAME_RE.test(entry.saga ?? "") || !NAME_RE.test(entry.step ?? "")) return null;
  if (!COMPENSATION_STATUSES.includes(entry.status)) return null;
  const refId = entry.refId ?? null;
  if (refId !== null && !REF_RE.test(refId)) return null;
  const attempt = entry.attempt ?? 1;
  if (!Number.isInteger(attempt) || attempt < 1 || attempt > 1000) return null;
  return {
    saga: entry.saga,
    step: entry.step,
    ref_id: refId,
    status: entry.status,
    attempt,
    detail: sanitizeAuditMetadata(entry.detail ?? {}),
  };
}

/** Append one compensation record. Fail-open: any error is logged without payload and returns { ok: false }. */
export async function recordCompensation(
  entry: CompensationEntry,
  client?: any,
): Promise<{ ok: boolean }> {
  const row = toCompensationRow(entry);
  if (!row) return { ok: false };
  try {
    const admin = client ?? getSupabaseAdmin();
    // Explicit columns, never a spread or a passed-through object (mass-assignment guard).
    const { error } = await admin.from("compensation_log").insert({
      saga: row.saga,
      step: row.step,
      ref_id: row.ref_id,
      status: row.status,
      attempt: row.attempt,
      detail: row.detail,
    });
    if (error) {
      log.warn("compensation_log insert failed", { saga: row.saga, step: row.step, code: error.code ?? null });
      return { ok: false };
    }
    return { ok: true };
  } catch {
    log.warn("compensation_log unavailable", { saga: row.saga, step: row.step });
    return { ok: false };
  }
}
