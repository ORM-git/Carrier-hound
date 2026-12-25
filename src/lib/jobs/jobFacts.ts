/**
 * The six facts a job listing carries, computed once for both surfaces.
 *
 * The detail listed six (location, job type, work model, level, experience, salary) and the card drew fewer:
 * level came from a second copy of inferJobLevel that returned "" for titles with no keyword, experience came
 * from a different derivation (payload bounds on the card, description on the detail), and the salary string
 * differed ("Unlisted" here, "Not disclosed" there). Owner, 12 Dec, twice: "5 he andar but bahar 4", then
 * "isme 6 he to card me bhi 6 dikhna chyiye".
 *
 * One function, one source per fact. Both the card and the detail read it; neither derives its own.
 */

import { formatJobType } from "./formatJobType";
import { inferJobLevel } from "./jobLevel";
import { isDuplicateWorkModelLocation, workModelDetailLabel } from "./workModel";
import { seniorityExperience } from "./seniorityExperience";

/** What a surface says when the source does not carry the fact. Never a blank chip. */
export const UNKNOWN_LOCATION = "Unlisted";
export const UNKNOWN_SALARY = "Unlisted";
/**
 * Owner, 13 Dec: "Jiska experience nahi he, 0+ experience likh dena". A job that states no years still draws the
 * chip. It fires only when experienceFact read the row and found nothing - never as a stand-in for a row whose
 * text was not sent to the surface.
 */
export const UNKNOWN_EXPERIENCE = "0+ years";

export interface JobFacts {
  /** Always a value: the job's own location, or UNKNOWN_LOCATION. */
  location: string;
  /** True when the location only repeats the work model ("Remote"), so the row would say it twice. */
  locationRepeatsWorkModel: boolean;
  /** Null when the source carries no job type; the row is then omitted rather than invented. */
  jobType: string | null;
  workModel: string;
  level: string;
  /** Always a value: the job's stated requirement, or UNKNOWN_EXPERIENCE. */
  experience: string;
  /** Always a value: the job's salary text, or UNKNOWN_SALARY. */
  salary: string;
}

interface FactSource {
  title?: string | null;
  type?: string | null;
  location?: string | null;
  /** A row's flag is nullable in the type it is read from (`JobScoringCandidate.remote`), and nothing here reads it:
   *  the field is on the shape because the chip and the scorer both pass their own row. Narrowing the call site would
   *  put a `?? undefined` in one place for a field this code never looks at, and the next caller would meet it again. */
  remote?: boolean | null;
  remoteScope?: string | null;
  salary?: string | null;
  description?: string | null;
  /** A display string some rows carry directly. */
  experience?: unknown;
  /**
   * The years the posting states, derived at ingest from the body the row no longer carries (see scoringInputs.ts).
   * A lean feed row has no description, so without this the years are unreadable there; the fit path has read the
   * same field since 16 Dec (src/lib/matcher/scoring.ts).
   */
  requiredYearsMin?: unknown;
  min_experience_years?: unknown;
  /** The pair ingest fills. Read before min/max_experience_years, which production has NULL on every row. */
  experience_years_min?: unknown;
  experience_years_max?: unknown;
  max_experience_years?: unknown;
}

/**
 * The chip is about 70px of text at 390px, so the label is the shortest honest form (owner, 13 Dec: "7+ years exp"
 * truncated to "7+ years ..."). "7+ yrs", "5-8 yrs", "5 yrs", "up to 3 yrs".
 */
function shortYears(lo: number | null, hi: number | null): string {
  if (lo !== null && hi !== null && hi !== lo) return `${lo}-${hi} yrs`;
  if (lo !== null && hi !== null) return `${lo} yrs`;
  if (lo !== null) return `${lo}+ yrs`;
  if (hi !== null) return `up to ${hi} yrs`;
  return "";
}

/**
 * Years the posting itself states. Read by the one extractor ingest uses (seniorityExperience), which
 * requires the years claim to be about the candidate: "Operating for over 20 years, we specialize in..."
 * is the employer's age, not a requirement, and must not become a chip (QA 14 Dec, Anovia job
 * 0f9491a3-8d94-4256-9575-0122c496779d: card "0+ years", detail "20 yrs").
 */
function statedYearsFromText(job: FactSource): string {
  const years = seniorityExperience({ title: job.title, type: job.type, description: job.description }).years;
  return shortYears(years.min, years.max);
}

/**
 * The one experience label. Priority: a display string the row already carries, then the description text,
 * then the structured bounds. The old card read only the bounds, which the feed payload does not carry, so it
 * drew nothing while the detail drew years for the same job.
 */
export function experienceFact(job: FactSource | null | undefined): string | null {
  if (!job) return null;
  const direct = typeof job.experience === "string" ? job.experience.trim() : "";
  if (direct) return direct;

  const fromText = typeof job.description === "string" ? statedYearsFromText(job) : "";
  if (fromText) return fromText;

  // The stored figure, for a row whose body is not on it. Placed after the row's own text and before the older
  // structured bounds: a row that carries its body is still parsed from it, a row that does not answers from what the
  // ingest derived out of that same body with the same extractor, and the bounds are the field populated on no rows.
  // Tested with typeof, not truthiness: a stored 0 is a statement ("up to N years"), not a missing value.
  if (typeof job.requiredYearsMin === "number" && Number.isFinite(job.requiredYearsMin) && job.requiredYearsMin >= 0) {
    return `${Math.trunc(job.requiredYearsMin)}+ yrs`;
  }

  // The populated pair first. Measured on production 25 Dec 2026, predicate `is_active and status='active'`: 52,172 of
  // 753,225 rows state both bounds and 120,384 more state a minimum with no maximum, while min/max_experience_years are
  // NULL on every row - which is why this chip was blank on every card. Counts move with expiries, so the predicate and
  // the date travel with them. The older names stay as a fallback so a payload or fixture that carries them still answers.
  const lo = typeof job.experience_years_min === "number"
    ? job.experience_years_min
    : (typeof job.min_experience_years === "number" ? job.min_experience_years : null);
  const hi = typeof job.experience_years_max === "number"
    ? job.experience_years_max
    : (typeof job.max_experience_years === "number" ? job.max_experience_years : null);
  return shortYears(lo, hi) || null;
}

/**
 * The minimum years the job asks for, read from the same source that draws the years chip.
 *
 * The scorer compared the resume against the midpoint of the job's LEVEL instead, which is a different question: a
 * posting asking for "2+ years" and a posting asking for nothing scored the same, and a reader with twelve years was
 * zeroed on a senior role whose own row said "0+ years". Reading the requirement from experienceFact means the chip
 * and the experience tile answer from one source, so the two surfaces cannot disagree about whether the job stated one.
 *
 * Null means the job states no years at all (the chip prints UNKNOWN_EXPERIENCE). "Up to 3 yrs" is a ceiling rather
 * than a minimum, so it reads as 0: there is nothing for a reader to fall short of.
 */
export function statedMinExperienceYears(job: FactSource | null | undefined): number | null {
  const label = experienceFact(job);
  if (!label) return null;
  if (/^up to\s+\d/i.test(label)) return 0;
  const m = label.match(/^(\d+)/);
  return m ? Number(m[1]) : null;
}

export function jobFacts(job: FactSource): JobFacts {
  const workModel = workModelDetailLabel(job);
  const location = job.location?.trim() || UNKNOWN_LOCATION;
  const salary = job.salary?.trim() || UNKNOWN_SALARY;
  return {
    location,
    locationRepeatsWorkModel: isDuplicateWorkModelLocation(location, workModel),
    jobType: formatJobType(job.type) || null,
    workModel,
    level: inferJobLevel(job.title || ""),
    experience: experienceFact(job) ?? UNKNOWN_EXPERIENCE,
    salary,
  };
}
