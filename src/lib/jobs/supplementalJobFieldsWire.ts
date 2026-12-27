/**
 * Row 84 wiring: turns the offline extractSupplementalFields result into optional job-detail fields.
 * Behind SUPPLEMENTAL_JOB_FIELDS_ENABLED (default OFF). OFF returns the job object untouched (same reference),
 * so the detail response is byte-identical. Every field is { value, reason }: value only when the source states it,
 * otherwise null with the reason. Conflicting sources are null too (no value is chosen).
 * benefits/whyJoin are derived at read time from the stored description. recruiter and easy_apply come ONLY from
 * the stored jobs.recruiter / jobs.easy_apply columns (proposal 20261204g), written at ingestion from an adapter's
 * structured field. Lever and Ashby public payloads have no such field (checked 4 Dec), so today both stay null
 * with the contract's reason. Prose, title, apply URL and host never count.
 */
import { isFlagEnabled } from "@/lib/flags/flags";
import { extractSupplementalFields, CONTRACT_VERSION, type FieldResult, type StructuredField } from "@/lib/jobs/supplementalJobFields";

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

/** Stored structured columns -> caller-mapped evidence. Only a string recruiter / boolean easy_apply counts; null is absent. */
export function structuredFromStoredColumns(stored: { recruiter?: unknown; easy_apply?: unknown } | null | undefined): StructuredField[] {
  const out: StructuredField[] = [];
  if (typeof stored?.recruiter === "string" && stored.recruiter.trim() !== "") out.push({ field: "recruiter", name: "jobs.recruiter", value: stored.recruiter });
  if (typeof stored?.easy_apply === "boolean") out.push({ field: "easy_apply", name: "jobs.easy_apply", value: stored.easy_apply });
  return out;
}

/** Ingestion: the two stored columns. Flag OFF -> {} (payload unchanged). ON -> the adapter's structured values, else null. */
export function supplementalIngestColumns(job: { recruiter?: unknown; easy_apply?: unknown }, flag: string | undefined): { recruiter?: string | null; easy_apply?: boolean | null } {
  if (flag !== "true") return {};
  return {
    recruiter: typeof job.recruiter === "string" && job.recruiter.trim() !== "" ? job.recruiter : null,
    easy_apply: typeof job.easy_apply === "boolean" ? job.easy_apply : null,
  };
}

export function supplementalFieldsFromRow(row: { id?: unknown; source?: unknown; source_job_id?: unknown; description?: unknown }, structured: StructuredField[] = []): SupplementalJobFieldsWire {
  const r = extractSupplementalFields({
    // The detail query does not select source/source_job_id; the job id is the stable row identity there.
    source: typeof row.source === "string" && row.source ? row.source : "jobs",
    sourceJobId: typeof row.source_job_id === "string" && row.source_job_id ? row.source_job_id : String(row.id ?? ""),
    sourceRowId: String(row.id ?? ""),
    parserVersion: CONTRACT_VERSION,
    description: typeof row.description === "string" ? row.description : null,
    structured,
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
export function withSupplementalFields<J extends object>(job: J, env: Record<string, string | undefined> = process.env, structured: StructuredField[] = []): J | (J & { supplemental: SupplementalJobFieldsWire }) {
  if (!isFlagEnabled(SUPPLEMENTAL_FLAG, env)) return job;
  try {
    return { ...job, supplemental: supplementalFieldsFromRow(job as never, structured) };
  } catch {
    return job; // fail closed: no field rather than a broken detail response
  }
}

type StoredColumnsClient = { from(table: "jobs"): { select(cols: string): { eq(col: string, v: unknown): { maybeSingle(): PromiseLike<{ data: unknown; error: unknown }> } } } };

/**
 * Pro detail: reads jobs.recruiter / jobs.easy_apply (20261204g) only when the flag is ON, in its own query so the
 * main detail select is unchanged. Any error (column not applied yet, network) -> no structured evidence (fail closed).
 */
export async function withStoredSupplementalFields<J extends { id?: unknown }>(job: J, client: StoredColumnsClient, env: Record<string, string | undefined> = process.env) {
  if (!isFlagEnabled(SUPPLEMENTAL_FLAG, env)) return job;
  let structured: StructuredField[] = [];
  try {
    const { data, error } = await client.from("jobs").select("recruiter, easy_apply").eq("id", job.id).maybeSingle();
    if (!error) structured = structuredFromStoredColumns(data as { recruiter?: unknown; easy_apply?: unknown } | null);
  } catch {
    structured = [];
  }
  return withSupplementalFields(job, env, structured);
}
