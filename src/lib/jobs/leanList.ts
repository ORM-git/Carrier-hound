import { extractSkillsFromJob } from "@/lib/matcher/scoring";
import { experienceFact } from "./jobFacts";
import { seniorityExperience } from "./seniorityExperience";

/**
 * Lean Pro list rows. The Recommended and Search list responses for a Pro viewer carry only what a card needs:
 * the description (the largest field) is left empty and the row says so with `lean: true`. The full record
 * is fetched on demand by the single-job detail endpoint, which stays complete.
 *
 * The client Experience filter used to read the full description text per row. The server now derives the
 * matching buckets from the SAME text (title + description + skills) with the SAME rules and sends them as a
 * few short strings, so the filter result is identical without shipping the description.
 */
export const EXPERIENCE_BUCKETS = ["1-3 Years", "3-5 Years", "5+ Years", "8+ Years"] as const;
export type ExperienceBucket = (typeof EXPERIENCE_BUCKETS)[number];

/**
 * The years a band asks for, or null for a value that is not a band ("All Experience").
 *
 * A band is a question about years. Until 24 Dec the answer was a keyword test on the row's text, and the 3-5 band
 * ended `|| !t.includes("senior")`, so EVERY row whose text did not say "senior" matched it - including a row that
 * stated no years at all. A row with no years is not a row with 3-5 years; the honest answer is that it does not
 * satisfy the band (owner, 24 Dec: "an empty result for a band is better than a wrong row in it").
 */
const EXPERIENCE_BANDS: Record<string, { min: number; max: number | null }> = {
  "1-3 Years": { min: 1, max: 3 },
  "3-5 Years": { min: 3, max: 5 },
  "5+ Years": { min: 5, max: null },
  "8+ Years": { min: 8, max: null },
};

export function experienceBand(bucket: string | null | undefined): { min: number; max: number | null } | null {
  return bucket ? EXPERIENCE_BANDS[bucket] ?? null : null;
}

/**
 * The years a row states, from the one extractor ingest uses, or from the structured bounds when the row carries them.
 *
 * Null means the row states no years. Nothing is inferred from a seniority word or a title: a title that says
 * "Senior" is not a years value, and treating it as one is how a 10+ years card ended up under a 3-5 filter.
 */
export function statedYearsRange(job: {
  title?: string | null;
  description?: string | null;
  type?: string | null;
  job_type?: string | null;
  experience_years_min?: unknown;
  experience_years_max?: unknown;
  min_experience_years?: unknown;
  max_experience_years?: unknown;
  requiredYearsMin?: unknown;
}): { min: number | null; max: number | null } | null {
  const num = (v: unknown) => (typeof v === "number" && Number.isFinite(v) && v >= 0 ? v : null);
  // The populated pair first (25 Dec 2026: min/max_experience_years are NULL on all 755,446 active rows). The server
  // bands on this pair, so the client mirror has to read the same one or the two layers disagree about which rows
  // state years - which their own comments say they must not.
  const lo = num(job.experience_years_min) ?? num(job.min_experience_years);
  const hi = num(job.experience_years_max) ?? num(job.max_experience_years);
  if (lo !== null || hi !== null) return { min: lo, max: hi };
  const required = num(job.requiredYearsMin);
  if (required !== null) return { min: required, max: null };
  const years = seniorityExperience({
    title: job.title,
    type: job.type ?? job.job_type ?? null,
    description: job.description,
  }).years;
  if (years.min !== null || years.max !== null) return { min: years.min, max: years.max };
  return null;
}

/** True when the years a row states overlap the band: a stated 8+ does not satisfy 3-5, a stated 3 does. */
export function yearsSatisfyBand(
  range: { min: number | null; max: number | null } | null,
  band: { min: number; max: number | null },
): boolean {
  if (!range) return false;
  const rowMin = range.min ?? 0;
  const rowMax = range.max ?? Number.POSITIVE_INFINITY;
  const bandMin = band.min;
  const bandMax = band.max ?? Number.POSITIVE_INFINITY;
  return rowMin <= bandMax && bandMin <= rowMax;
}

/**
 * The text rule, kept for callers that have text and nothing else.
 *
 * It can only answer a keyword question, never a years question, so the one band that used to be satisfied by the
 * ABSENCE of a word no longer is: "3-5 Years" now needs the row to say 3-5 (or "mid"), exactly as the other bands
 * need their own literal. A caller that has the row must use `jobMatchesExperience`, which reads the years.
 */
export function experienceTextMatches(bucket: string, text: string): boolean {
  const t = text.toLowerCase();
  if (bucket === "1-3 Years") return t.includes("1-3") || t.includes("1 to 3") || t.includes("entry") || t.includes("junior");
  if (bucket === "3-5 Years") return t.includes("3-5") || t.includes("3 to 5") || t.includes("mid");
  if (bucket === "5+ Years") return t.includes("5+") || t.includes("5 years") || t.includes("senior") || t.includes("lead");
  if (bucket === "8+ Years") return t.includes("8+") || t.includes("8 years") || t.includes("staff") || t.includes("principal");
  return true;
}

export function experienceSourceText(job: { title?: string | null; description?: string | null; skills?: string[] | null }): string {
  return `${job.title} ${job.description || ""} ${(job.skills || []).join(" ")}`;
}

/** Buckets a row matches, computed from its FULL text (call before the description is dropped). */
export function experienceBucketsFor(job: {
  title?: string | null;
  description?: string | null;
  skills?: string[] | null;
  type?: string | null;
  job_type?: string | null;
  min_experience_years?: unknown;
  max_experience_years?: unknown;
  requiredYearsMin?: unknown;
}): ExperienceBucket[] {
  // Years, not keywords (24 Dec): a row that states no years belongs to no band. It still appears in the feed - this
  // only decides which years filter can find it - and the bands get smaller as a result, which is the honest shape
  // until the model arm fills the years in.
  const range = statedYearsRange(job);
  return EXPERIENCE_BUCKETS.filter((b) => yearsSatisfyBand(range, EXPERIENCE_BANDS[b]!));
}

/** Experience filter for one list row: lean rows use the server-derived buckets, full rows the text itself. */
export function jobMatchesExperience(
  job: {
    title?: string | null;
    description?: string | null;
    skills?: string[] | null;
    lean?: boolean;
    experienceBuckets?: string[];
    type?: string | null;
    job_type?: string | null;
    min_experience_years?: unknown;
    max_experience_years?: unknown;
    requiredYearsMin?: unknown;
  },
  bucket: string,
): boolean {
  const band = experienceBand(bucket);
  // Not a years band ("All Experience", or a value from an older link): no filter.
  if (!band) return true;
  if (job.lean && Array.isArray(job.experienceBuckets)) {
    // A lean row carries the buckets the server derived from the full text, which is now the years rule. An empty
    // list means the row stated no years, and no band can find it.
    return job.experienceBuckets.includes(bucket);
  }
  return yearsSatisfyBand(statedYearsRange(job), band);
}

/**
 * Pro list serialization: description and raw skills dropped, derived facts kept. `evidencedSkills` is extractSkillsFromJob of the FULL row
 * (raw skills + description + title, category words removed, exact order and case): the only skill input the card fit score, ranking and
 * Why-match read. Detail rows (single-job endpoint, getLiveJobById) stay complete and keep the raw skills.
 * Derive everything else that reads the raw skills or description (role_category, top_keywords) BEFORE calling this.
 */
export function leanProListFields(row: { title?: string | null; description?: string | null; skills?: string[] | null; category?: string | null }) {
  return {
    description: "",
    skills: [] as string[],
    lean: true as const,
    // The card's experience chip, derived here from the FULL text because the description leaves this row.
    // One function for every path (this one and the full-row mappers call experienceFact), so a lean row and a
    // complete row can never print different years for the same job (owner, 13 Dec).
    experience: experienceFact(row),
    experienceBuckets: experienceBucketsFor(row),
    evidencedSkills: extractSkillsFromJob({ title: row.title || "", description: row.description || "", skills: row.skills || [], category: row.category || "" } as any),
  };
}

/**
 * Evidence for a lean row that arrived WITHOUT evidencedSkills (the previously deployed lean DTO: raw skills +
 * descriptionSkills). Same order and case as the old client: raw skills, then description skills, then title.
 * Must run BEFORE the raw skills are dropped.
 */
export function deriveLegacyLeanEvidence(row: { title?: string; category?: string; skills?: unknown; descriptionSkills?: unknown }): string[] {
  const raw = Array.isArray(row.skills) ? (row.skills as string[]) : [];
  const desc = Array.isArray(row.descriptionSkills) ? (row.descriptionSkills as string[]) : [];
  return extractSkillsFromJob({ title: row.title || "", description: "", skills: [...raw, ...desc], category: row.category || "" } as any);
}

/**
 * One compat normalizer for EVERY ingress (recommended, search, pro unlock): a lean row from a server that predates
 * evidencedSkills gets its evidence derived and its raw skills / descriptionSkills dropped. Rows that already carry
 * evidencedSkills, and every non-lean row, pass through untouched.
 */
export function normalizeLeanWireRow<T extends Record<string, any>>(row: T): T {
  if (!row || row.lean !== true || Array.isArray(row.evidencedSkills)) return row;
  const { descriptionSkills, ...rest } = row as any; void descriptionSkills;
  return { ...rest, evidencedSkills: deriveLegacyLeanEvidence(row), skills: [] } as T;
}
