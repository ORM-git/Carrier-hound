/**
 * src/lib/jobs/scoringInputs.ts
 *
 * What a job row contributes to a match score, derived once and carried as one value.
 *
 * Why one value and not two columns (16 Dec): the score reads two things out of a posting - the skills it evidences and
 * the years it states - and both come from the same text. Shipping only the skills moved the score on 3.4% to 17.4% of
 * 900 sampled rows, always upward for a senior reader (the stated requirement vanished) and downward for a graduate
 * (the figure was what earned the points). A schema that can hold one without the other is a schema that will.
 *
 * So the derivation is a single object and the column is a single jsonb. Writing half of it is not representable.
 *
 * The derivation runs on the SAME fields the scorer reads today, with the same functions, so a row that carries these
 * inputs scores identically to the same row carrying its text. That equality is the whole contract; the test beside
 * this file is the gate.
 */

import { extractJobExperience } from "@/lib/jobs/jobExperience";
import { extractSkillsFromJob, type StandardJobScoringInput } from "@/lib/matcher/scoring";

/** Bumped when the derivation changes. A stored object with another version is re-derived, never read as-is. */
export const SCORING_INPUTS_VERSION = 1;

export interface ScoringInputs {
  v: number;
  /** The skills the posting evidences: its own list, its title, and its description text. */
  skills: string[];
  /** The years the posting states, or null when it states none. Null is a fact, not a missing value. */
  requiredYearsMin: number | null;
}

export type ScoringInputSource = Pick<StandardJobScoringInput, "title" | "description" | "skills" | "category">;

/**
 * Derive both inputs from a row's text, exactly as the scorer would read them.
 *
 * `skills` here is the evidenced list, which is what the score consumes - not the row's stored `skills` column, which
 * the ingest fills from the title alone on purpose (see src/lib/ingest/rowSkills.ts). The two are different questions
 * asked of the same row and must not be conflated.
 */
export function deriveScoringInputs(row: ScoringInputSource): ScoringInputs {
  const skills = extractSkillsFromJob({
    title: row.title,
    description: row.description ?? "",
    skills: row.skills,
    category: row.category,
  } as StandardJobScoringInput);
  const years = extractJobExperience({ title: row.title, description: row.description ?? "" });
  return { v: SCORING_INPUTS_VERSION, skills, requiredYearsMin: years.requiredYearsMin };
}

/**
 * The write shape for a body that arrives AFTER the row was written.
 *
 * The ingest derives from the in-memory row, so a posting whose body is fetched later - a deferred detail read, a
 * known row the adapter skips, the description backfill - lands with a body in job_descriptions and no value here.
 * Measured 17 Dec: 2 of 228 new paylocity rows in one window, both with bodies of 1,634 and 3,722 characters.
 *
 * Two guards keep it free on the common path of the INGEST fill, which is where the cost was measured. The backfill
 * loop does not claim that: writeDescriptions calls rowSkillsForIngest first for the pre-existing skills column,
 * whatever this decides.
 * - a row that already carries a value is not re-derived, whatever its body says, so the ordinary rewrite of a known
 *   row does no extra work;
 * - a body under SCORING_INPUTS_MIN_BODY cannot state a requirement, and a value derived from it would freeze the
 *   row at "no requirement stated" (the reason the ingest gate exists at all).
 */
export function scoringInputsForLateBody(
  existing: unknown,
  row: ScoringInputSource
): { scoring_inputs?: ScoringInputs } {
  if (readScoringInputs(existing)) return {};
  const body = (row.description || "").trim();
  if (body.length < SCORING_INPUTS_MIN_BODY) return {};
  return { scoring_inputs: deriveScoringInputs({ ...row, description: body }) };
}

/**
 * Read a stored value, or null when it cannot be trusted.
 *
 * Anything that is not this version, or not the shape, reads as absent and the row falls back to its text. That is
 * what makes a derivation change safe: bump the version and every stored row is ignored until it is re-derived.
 */
export function readScoringInputs(value: unknown): ScoringInputs | null {
  if (!value || typeof value !== "object") return null;
  const candidate = value as Partial<ScoringInputs>;
  if (candidate.v !== SCORING_INPUTS_VERSION) return null;
  if (!Array.isArray(candidate.skills) || candidate.skills.some((s) => typeof s !== "string")) return null;
  const years = candidate.requiredYearsMin;
  if (!(years === null || (typeof years === "number" && Number.isFinite(years)))) return null;
  return { v: SCORING_INPUTS_VERSION, skills: candidate.skills.slice(), requiredYearsMin: years };
}

/**
 * The scoring input for a row that carries stored inputs, shaped so the scorer reads the stored figure and never the
 * text. Returns null when the row has nothing usable stored, which is the caller's signal to use the full row.
 */
export function leanScoringRow(row: Record<string, unknown>, stored: unknown): (Record<string, unknown> & {
  lean: true;
  evidencedSkills: string[];
  requiredYearsMin: number | null;
}) | null {
  const inputs = readScoringInputs(stored);
  if (!inputs) return null;
  return {
    ...row,
    description: "",
    lean: true,
    evidencedSkills: inputs.skills,
    requiredYearsMin: inputs.requiredYearsMin,
  };
}


/** A body shorter than this cannot state a requirement, and a row that cannot be derived stays null. */
export const SCORING_INPUTS_MIN_BODY = 60;

/**
 * The ingest write shape for one row: `{ scoring_inputs }` when there is a body to read, `{}` otherwise.
 *
 * A stored value WINS over the row's text when the reader scores it, so a value derived from a missing or stub body
 * freezes that row at "no requirement stated" - and keeps winning after the body arrives. Measured 16 Dec: about a
 * quarter of active rows have no body, and the ungated ingest write put {"v":1,"skills":[],"requiredYearsMin":null}
 * on 7,013 of them in one night. Null means "not derived yet", which is what the reader already falls back on.
 */
export function scoringInputsForIngestRow(
  row: { title?: string | null; description?: string | null; skills?: string[] | null; category?: string | null },
  category: string
): { scoring_inputs?: ScoringInputs } {
  const body = (row.description || "").trim();
  if (body.length < SCORING_INPUTS_MIN_BODY) return {};
  return {
    scoring_inputs: deriveScoringInputs({
      title: row.title ?? "",
      description: body,
      skills: row.skills ?? undefined,
      category,
    }),
  };
}
