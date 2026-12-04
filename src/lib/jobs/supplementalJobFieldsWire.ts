/**
 * Row 84 wiring: turns the offline extractSupplementalFields result into optional job-detail fields.
 * Behind SUPPLEMENTAL_JOB_FIELDS_ENABLED (default OFF). OFF returns the job object untouched (same reference),
 * so the detail response is byte-identical. Every field is { value, reason }: value only when the source states it,
 * otherwise null with the reason. Conflicting sources are null too (no value is chosen).
 * Derived at read time from the stored description; recruiter and easy_apply have no structured source in any
 * adapter today, so they are always null with the contract's reason.
 * shortcut: read-time derivation, no stored column; add a column and write it at ingestion once an adapter maps
 * a structured recruiter/easy-apply field (no adapter does today).
 */
import { isFlagEnabled } from "@/lib/flags/flags";
import { extractSupplementalFields, CONTRACT_VERSION, type FieldResult } from "@/lib/jobs/supplementalJobFields";

export const SUPPLEMENTAL_FLAG = "SUPPLEMENTAL_JOB_FIELDS_ENABLED";

export interface SupplementalFieldWire<T> {
  value: T | null;
  reason: string | null;
}

export interface SupplementalJobFieldsWire {
  contractVersion: string;
  benefits: SupplementalFieldWire<string[]>;
  whyJoin: SupplementalFieldWire<string[]>;
  recruiter: SupplementalFieldWire<string>;
  easyApply: SupplementalFieldWire<boolean>;
}

function wire<T>(f: FieldResult, accept: (v: unknown) => v is T): SupplementalFieldWire<T> {
  if (f.status !== "present") return { value: null, reason: f.reason ?? f.status };
  // A present value of the wrong shape is not shown: null with a reason, never coerced.
  return accept(f.value) ? { value: f.value, reason: null } : { value: null, reason: "source value has an unexpected shape" };
}

const isStringList = (v: unknown): v is string[] => Array.isArray(v) && v.length > 0 && v.every((s) => typeof s === "string" && s.trim() !== "");
const isString = (v: unknown): v is string => typeof v === "string" && v.trim() !== "";
const isBool = (v: unknown): v is boolean => typeof v === "boolean";

export function supplementalFieldsFromRow(row: { id?: unknown; source?: unknown; source_job_id?: unknown; description?: unknown }): SupplementalJobFieldsWire {
  const r = extractSupplementalFields({
    // The detail query does not select source/source_job_id; the job id is the stable row identity there.
    source: typeof row.source === "string" && row.source ? row.source : "jobs",
    sourceJobId: typeof row.source_job_id === "string" && row.source_job_id ? row.source_job_id : String(row.id ?? ""),
    sourceRowId: String(row.id ?? ""),
    parserVersion: CONTRACT_VERSION,
    description: typeof row.description === "string" ? row.description : null,
  });
  return {
    contractVersion: CONTRACT_VERSION,
    benefits: wire(r.fields.benefits, isStringList),
    whyJoin: wire(r.fields.why_join, isStringList),
    recruiter: wire(r.fields.recruiter, isString),
    easyApply: wire(r.fields.easy_apply, isBool),
  };
}

/** Flag OFF (or any extractor error): returns `job` itself. ON: a copy with `supplemental` added. */
export function withSupplementalFields<J extends object>(job: J, env: Record<string, string | undefined> = process.env): J | (J & { supplemental: SupplementalJobFieldsWire }) {
  if (!isFlagEnabled(SUPPLEMENTAL_FLAG, env)) return job;
  try {
    return { ...job, supplemental: supplementalFieldsFromRow(job as never) };
  } catch {
    return job; // fail closed: no field rather than a broken detail response
  }
}
