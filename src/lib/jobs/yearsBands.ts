/**
 * Experience band as a real predicate on the stated required years (jobs.min/max_experience_years), multi-select.
 * Flag EXPERIENCE_BANDS_ENABLED, default OFF. Param `yearsBands`: comma list of tokens "0-1", "1-3", "3-5", "5-8", "8+".
 * Overlap rule is the existing one (requiredYears.ts): inclusive overlap, a job that states no years is KEPT.
 * Needs the service key and the experience columns (same prerequisites as yearsMin/yearsMax).
 */
import { buildRequiredYearsClause, type RequiredYearsRange } from "@/lib/jobs/requiredYears";

export const EXPERIENCE_BANDS_FLAG = "EXPERIENCE_BANDS_ENABLED";
export const experienceBandsEnabled = (v: string | undefined | null): boolean => v === "true";
export const YEARS_BANDS_PARAM = "yearsBands";

export const YEARS_BANDS: Record<string, RequiredYearsRange> = {
  "0-1": { min: 0, max: 1 },
  "1-3": { min: 1, max: 3 },
  "3-5": { min: 3, max: 5 },
  "5-8": { min: 5, max: 8 },
  "8+": { min: 8, max: null },
};

export function parseYearsBands(raw: string | null | undefined): string[] {
  if (!raw) return [];
  const out: string[] = [];
  for (const p of raw.split(",")) {
    const t = p.trim().replace(/\s/g, "");
    if (Object.prototype.hasOwnProperty.call(YEARS_BANDS, t) && !out.includes(t)) out.push(t);
  }
  return out;
}

/** `or(...)` expression: any selected band overlaps the job's stated range. null when nothing selected. */
export function yearsBandsOrExpression(bands: string[]): string | null {
  const clauses = bands.map((b) => buildRequiredYearsClause(YEARS_BANDS[b])).filter((c): c is string => Boolean(c));
  return clauses.length ? clauses.join(",") : null;
}
