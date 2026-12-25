/**
 * The decisions the required-years backfill makes about one row, kept out of the CLI so they can be tested.
 *
 * Two sources answer "what does this job ask for in years":
 *  - the contract the ingest already wrote into `jobs.seniority_experience` (`seniority-experience-v1`), which costs
 *    nothing to read and cannot invent a value because it is the extractor's own output; and
 *  - `parseYearsOfExperience` over the row's body, which is the extractor the band filter's semantics and the Python
 *    pipeline are contract-tested against.
 *
 * This module holds the rules that decide whether either answer may be written, and with what provenance. The three
 * that matter: never write a pair the contract called contradictory, never overwrite a provenance that is not ours, and
 * never write when the source states nothing.
 */
import { parseYearsOfExperience, REQUIRED_YEARS_SOURCE_DESCRIPTION } from "./requiredYears";

export const JSONB_SOURCE = "seniority_experience";
export const JSONB_CONTRACT_VERSION = "seniority-experience-v1";

export type BackfillMode = "jsonb" | "text" | "compare";

export interface YearsBounds {
  min: number | null;
  max: number | null;
}

/** The shape `seniorityExperienceIngestColumns` writes (src/lib/jobs/seniorityExperience.ts:237-256). */
export interface YearsContract {
  contractVersion?: string;
  years?: { min?: number | null; max?: number | null };
  conflicts?: Array<{ field?: string; reason?: string; min?: number; max?: number }>;
}

export interface BackfillRow {
  id: string;
  description?: string | null;
  seniority_experience?: unknown;
  experience_years_source?: string | null;
}

export function contractOf(row: Pick<BackfillRow, "seniority_experience">): YearsContract | null {
  const raw = row.seniority_experience;
  if (!raw || typeof raw !== "object") return null;
  return raw as YearsContract;
}

/** A pair the contract itself called contradictory is not a pair to write. */
export function conflictsOnYears(contract: YearsContract | null): boolean {
  return Array.isArray(contract?.conflicts) && contract!.conflicts!.some((c) => c?.field === "years");
}

/**
 * The contract's answer, or null when it states nothing.
 *
 * Null covers four different things on purpose - no contract, a contract of another version, a contradictory pair, and
 * a pair of nulls - because the caller's decision is the same for all four: this source cannot answer.
 */
export function jsonbBounds(row: Pick<BackfillRow, "seniority_experience">): YearsBounds | null {
  const contract = contractOf(row);
  if (!contract) return null;
  if (contract.contractVersion && contract.contractVersion !== JSONB_CONTRACT_VERSION) return null;
  if (conflictsOnYears(contract)) return null;
  const min = typeof contract.years?.min === "number" ? contract.years!.min! : null;
  const max = typeof contract.years?.max === "number" ? contract.years!.max! : null;
  if (min === null && max === null) return null;
  return { min, max };
}

/** The body's answer, or null when the text states no requirement (or states one ambiguously). */
export function textBounds(row: Pick<BackfillRow, "description">): YearsBounds | null {
  const parsed = parseYearsOfExperience(row.description ?? null);
  if (!parsed) return null;
  if (parsed.min_experience_years === null && parsed.max_experience_years === null) return null;
  return { min: parsed.min_experience_years, max: parsed.max_experience_years };
}

/** The provenance a mode is allowed to write. Anything else in the row is someone else's evidence. */
export function allowedSource(mode: BackfillMode): string {
  return mode === "jsonb" ? JSONB_SOURCE : REQUIRED_YEARS_SOURCE_DESCRIPTION;
}

/** True when this row's existing provenance is one this mode must leave alone. */
export function foreignProvenance(row: Pick<BackfillRow, "experience_years_source">, mode: BackfillMode): boolean {
  const existing = (row.experience_years_source ?? "").trim();
  return Boolean(existing) && existing !== allowedSource(mode);
}

export interface Answer {
  bounds: YearsBounds;
  source: string;
}

/**
 * What a wave would write for this row, or null for no write.
 *
 * `compare` prefers the contract-tested extractor and falls back to the contract, and its answer is only used to
 * count; nothing is written in that mode.
 */
export function answerFor(row: BackfillRow, mode: BackfillMode): Answer | null {
  if (foreignProvenance(row, mode)) return null;
  const fromJsonb = jsonbBounds(row);
  if (mode === "jsonb") return fromJsonb ? { bounds: fromJsonb, source: JSONB_SOURCE } : null;
  const fromText = textBounds(row);
  if (mode === "text") return fromText ? { bounds: fromText, source: REQUIRED_YEARS_SOURCE_DESCRIPTION } : null;
  if (fromText) return { bounds: fromText, source: REQUIRED_YEARS_SOURCE_DESCRIPTION };
  if (fromJsonb) return { bounds: fromJsonb, source: JSONB_SOURCE };
  return null;
}

/** Where two sources disagree, for the compare mode's counter. */
export function disagreement(row: BackfillRow): "disagree" | "only_jsonb" | "only_text" | "neither" | "agree" {
  const a = jsonbBounds(row);
  const b = textBounds(row);
  if (a && b) return a.min === b.min && a.max === b.max ? "agree" : "disagree";
  if (a) return "only_jsonb";
  if (b) return "only_text";
  return "neither";
}
