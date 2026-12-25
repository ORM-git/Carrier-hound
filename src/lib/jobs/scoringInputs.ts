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

/** A body shorter than this cannot state a requirement, and a row that cannot be derived stays null. */
export const SCORING_INPUTS_MIN_BODY = 60;

/**
 * When a stored value may be derived again from a longer body.
 *
 * 25 Dec 2026: the rule used to require the body to have DOUBLED as well as grown by 200 characters. That was a cost
 * guard, and it had a consequence nobody wanted: a description arriving in pieces never moved the stored skills or
 * years, because 1,800 characters growing to 3,000 is not double. The score is now meant to fall when better evidence
 * says the match is worse (owner, 25 Dec: "whatever description we have, use it"), and it cannot fall if the value it
 * reads never changes. So the ratio is gone and the absolute growth is the only gate: any meaningful growth re-derives.
 * The cost this re-admits is one derivation per body that grows by 200+ characters, which is bounded by the number of
 * times a body actually grows.
 */
export const SCORING_INPUTS_REDERIVE_MIN_GROWTH = 200;

export interface ScoringInputs {
  v: number;
  /** The skills the posting evidences: its own list, its title, and its description text. */
  skills: string[];
  /** The years the posting states, or null when it states none. Null is a fact, not a missing value. */
  requiredYearsMin: number | null;
  /**
   * The trimmed body length this value was derived from, when the writer knew it.
   *
   * Absent on every value written before 18 Dec, and absent is not zero: without it there is no way to tell a body
   * from a snippet, so a value carrying no `from` is never derived again. The version is NOT bumped for it, because
   * the derivation itself has not changed - bumping would throw away 500k correct values and put every scored row back
   * on its text for a field only the writer reads.
   */
  from?: number;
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
  return {
    v: SCORING_INPUTS_VERSION,
    skills,
    requiredYearsMin: years.requiredYearsMin,
    from: (row.description ?? "").trim().length,
  };
}

/**
 * A derivation that states nothing: no skill evidenced and no year count.
 *
 * Storing it is a claim - the posting requires nothing - and a stored value wins over the row's text, so it freezes
 * the row against the body that arrives later. Not storing it is not a claim, which is the whole asymmetry. Measured
 * 18 Dec: 0 of 6 real bodies said nothing, 10 of 12 snippet-shaped slices did, and the greenhouse board wave of 1,749
 * per-city posts said nothing in every row it wrote.
 */
export function saysNothing(inputs: { skills: string[]; requiredYearsMin: number | null }): boolean {
  return inputs.skills.length === 0 && inputs.requiredYearsMin === null;
}

/** Whether a body grew enough to justify deriving its value again, measured against the body it replaces. */
export function bodyGrewMaterially(fromChars: number, nextChars: number): boolean {
  return nextChars - fromChars >= SCORING_INPUTS_REDERIVE_MIN_GROWTH;
}

/**
 * Whether a stored value may be derived again, given the length of the body in hand now.
 *
 * A value with no `from` cannot be judged by growth, so it is derived once and then judged like any other.
 *
 * What this guard is NOT: it is not a floor against a worse answer. A derivation that finds FEWER skills or LOWER
 * requirements wins and replaces the stored value - the score is allowed to fall when better evidence says the match is
 * worse (owner, 25 Dec 2026). The one thing it refuses is a NULL derivation overwriting a value that stated something:
 * an extractor that finds nothing in a longer body is reporting a failure of extraction, not evidence about the job, and
 * erasing a stated requirement on the strength of a failed read is the wrong trade in every direction.
 */
export function shouldRederiveScoringInputs(stored: ScoringInputs, bodyChars: number): boolean {
  if (bodyChars < SCORING_INPUTS_MIN_BODY) return false;
  // A value with no recorded body length cannot be judged by growth, and leaving it alone forever is the bug this
  // replaces: the pre-18-Dec values would never see a longer body. Deriving once is bounded (the value is written with
  // its `from` afterwards, so it is judged by growth from then on) and it is the only way those rows ever improve.
  if (stored.from === undefined) return true;
  return bodyGrewMaterially(stored.from, bodyChars);
}

/**
 * Whether this row needs a derivation now: no usable value, or a value whose body has since been replaced by a
 * materially longer one.
 *
 * One predicate for every writer, so the cost guard in the ingest loop and the write shape below cannot drift apart.
 */
export function needsScoringInputsDerivation(existing: unknown, bodyChars: number): boolean {
  if (bodyChars < SCORING_INPUTS_MIN_BODY) return false;
  const stored = readScoringInputs(existing);
  return !stored || shouldRederiveScoringInputs(stored, bodyChars);
}

/**
 * The write shape for a body that arrives AFTER the row was written.
 *
 * The ingest derives from the in-memory row, so a posting whose body is fetched later - a deferred detail read, a
 * known row the adapter skips, the description backfill - lands with a body in job_descriptions and no value here.
 * Measured 17 Dec: 2 of 228 new paylocity rows in one window, both with bodies of 1,634 and 3,722 characters.
 *
 * Three guards keep it free on the common path of the INGEST fill, which is where the cost was measured. The backfill
 * loop does not claim that: writeDescriptions calls rowSkillsForIngest first for the pre-existing skills column,
 * whatever this decides.
 * - a row whose stored value can still stand is not re-derived, whatever its body says, so the ordinary rewrite of a
 *   known row does no extra work. "Can stand" is the freeze rule: no stored value at all, or one derived from a body
 *   at least twice as long ago as the body in hand and 200 characters shorter (see shouldRederiveScoringInputs);
 * - a body under SCORING_INPUTS_MIN_BODY cannot state a requirement, and a value derived from it would freeze the
 *   row at "no requirement stated" (the reason the ingest gate exists at all);
 * - a derivation that says nothing is not written, so a longer body that turns out to state nothing cannot replace a
 *   value that stated something.
 */
export function scoringInputsForLateBody(
  existing: unknown,
  row: ScoringInputSource
): { scoring_inputs?: ScoringInputs } {
  const body = (row.description || "").trim();
  if (!needsScoringInputsDerivation(existing, body.length)) return {};
  const derived = deriveScoringInputs({ ...row, description: body });
  if (saysNothing(derived)) return {};
  return { scoring_inputs: derived };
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
  const from = candidate.from;
  const carriedFrom = typeof from === "number" && Number.isFinite(from) && from >= 0 ? Math.floor(from) : undefined;
  return {
    v: SCORING_INPUTS_VERSION,
    skills: candidate.skills.slice(),
    requiredYearsMin: years,
    ...(carriedFrom === undefined ? {} : { from: carriedFrom }),
  };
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


/**
 * The ingest write shape for one row: `{ scoring_inputs }` when there is a body to read, `{}` otherwise.
 *
 * A stored value WINS over the row's text when the reader scores it, so a value derived from a missing or stub body
 * freezes that row at "no requirement stated" - and keeps winning after the body arrives. Measured 16 Dec: about a
 * quarter of active rows have no body, and the ungated ingest write put {"v":1,"skills":[],"requiredYearsMin":null}
 * on 7,013 of them in one night. Null means "not derived yet", which is what the reader already falls back on.
 *
 * The body length is not the only thing that can make a derivation say nothing: a real body can state no requirement at
 * all (a per-city retail post, 1,749 of them in one greenhouse board wave on 18 Dec). That is the same freeze by a
 * different route, so a derivation that says nothing is not written either - the row stays null and the reader keeps
 * falling back to its text, which is where that answer came from in the first place.
 */
export function scoringInputsForIngestRow(
  row: { title?: string | null; description?: string | null; skills?: string[] | null; category?: string | null },
  category: string
): { scoring_inputs?: ScoringInputs } {
  const body = (row.description || "").trim();
  if (body.length < SCORING_INPUTS_MIN_BODY) return {};
  const derived = deriveScoringInputs({
    title: row.title ?? "",
    description: body,
    skills: row.skills ?? undefined,
    category,
  });
  if (saysNothing(derived)) return {};
  return { scoring_inputs: derived };
}
