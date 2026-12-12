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

/**
 * What a surface says when the source does not carry the fact. One registry, so the wording cannot drift between the
 * card, the detail and any later surface, and so a new fact gets a decided placeholder instead of a blank slot.
 *
 * The rule (owner, 12 Dec): a placeholder says we do not know. Never a number, never a claim - "0+ experience" was
 * rejected because a zero states a fact we do not have. "Not disclosed" for something the listing withholds,
 * "Not specified" for something it does not state.
 */
export const FACT_PLACEHOLDERS = {
  /** The listing names no place. */
  location: "Location unlisted",
  /** The listing withholds pay. */
  salary: "Not disclosed",
  /** The listing states no experience requirement. */
  experience: "Not specified",
  /** The title states no seniority. */
  level: "Not specified",
  /** The listing states no employment type. */
  jobType: "Not specified",
  /** The listing states no work model. */
  workModel: "Not specified",
} as const;

export const UNKNOWN_LOCATION = FACT_PLACEHOLDERS.location;
export const UNKNOWN_SALARY = FACT_PLACEHOLDERS.salary;

/**
 * Six facts, six values, always. Every field is a string: a fact the source does not carry reads as its placeholder
 * rather than dropping its slot, because a five-fact card reads as broken and a zero reads as a fact.
 */
export interface JobFacts {
  /** The job's own location, or FACT_PLACEHOLDERS.location when it names no place. */
  location: string;
  jobType: string;
  workModel: string;
  level: string;
  experience: string;
  /** The job's salary text, or FACT_PLACEHOLDERS.salary when the listing withholds it. */
  salary: string;
}

interface FactSource {
  title?: string | null;
  type?: string | null;
  location?: string | null;
  remote?: boolean;
  remoteScope?: string | null;
  salary?: string | null;
  description?: string | null;
  /** A display string some rows carry directly. */
  experience?: unknown;
  min_experience_years?: unknown;
  max_experience_years?: unknown;
}

/** "5-8 years of product design" must not render as the cut-off "5-8 years of": "of" needs "experience" after it. */
const EXPERIENCE_IN_TEXT = /(\d+\+?\s*(?:-\s*\d+\+?)?\s*years?(?:\s*of\s+experience|\s*experience|\s*exp\b)?)/i;

/**
 * The one experience label. Priority: a display string the row already carries, then the description text,
 * then the structured bounds. The old card read only the bounds, which the feed payload does not carry, so it
 * drew nothing while the detail drew "7+ years exp" for the same job.
 */
export function experienceFact(job: FactSource | null | undefined): string | null {
  if (!job) return null;
  const direct = typeof job.experience === "string" ? job.experience.trim() : "";
  if (direct) return direct;

  const match = typeof job.description === "string" ? job.description.match(EXPERIENCE_IN_TEXT) : null;
  if (match) return /exp/i.test(match[0]) ? match[0] : `${match[0].trim()} exp`;

  const lo = typeof job.min_experience_years === "number" ? job.min_experience_years : null;
  const hi = typeof job.max_experience_years === "number" ? job.max_experience_years : null;
  // A stated zero is not a requirement. "0+ years exp" was rejected by the owner (12 Dec) because it states a fact
  // we do not have, and a source that writes 0 as its "not stated" default would put it on every card. So a zero
  // lower bound never becomes "0+": it either drops to the upper bound ("up to 3 years exp") or reads as unstated.
  if (lo != null && hi != null && hi !== lo && lo > 0) return `${lo}-${hi} years exp`;
  if (lo != null && hi != null && hi !== lo) return `up to ${hi} years exp`;
  if (lo != null && hi != null && lo > 0) return `${lo} years exp`;
  if (lo != null && hi == null && lo > 0) return `${lo}+ years exp`;
  if (hi != null && hi > 0) return `up to ${hi} years exp`;
  return null;
}

export function jobFacts(job: FactSource): JobFacts {
  const workModel = workModelDetailLabel(job) || FACT_PLACEHOLDERS.workModel;
  const rawLocation = job.location?.trim() || "";
  // A location that only repeats the work model ("Remote") names no place. Printing the same word in two slots is not
  // two facts, so that slot reads as unlisted and the six slots stay six.
  const location = rawLocation && !isDuplicateWorkModelLocation(rawLocation, workModel)
    ? rawLocation
    : FACT_PLACEHOLDERS.location;
  return {
    location,
    jobType: formatJobType(job.type) || FACT_PLACEHOLDERS.jobType,
    workModel,
    level: inferJobLevel(job.title || "") || FACT_PLACEHOLDERS.level,
    experience: experienceFact(job) ?? FACT_PLACEHOLDERS.experience,
    salary: job.salary?.trim() || FACT_PLACEHOLDERS.salary,
  };
}
