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

/** What a surface says when the source does not carry the fact. Never a blank chip. */
export const UNKNOWN_LOCATION = "Location unlisted";
export const UNKNOWN_SALARY = "Not disclosed";

export interface JobFacts {
  /** Always a value: the job's own location, or UNKNOWN_LOCATION. */
  location: string;
  /** True when the location only repeats the work model ("Remote"), so the row would say it twice. */
  locationRepeatsWorkModel: boolean;
  /** Null when the source carries no job type; the row is then omitted rather than invented. */
  jobType: string | null;
  workModel: string;
  level: string;
  /** Null when nothing in the row states a requirement. */
  experience: string | null;
  /** Always a value: the job's salary text, or UNKNOWN_SALARY. */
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
  if (lo != null && hi != null && hi !== lo) return `${lo}-${hi} years exp`;
  if (lo != null && hi != null) return `${lo} years exp`;
  if (lo != null) return `${lo}+ years exp`;
  if (hi != null) return `up to ${hi} years exp`;
  return null;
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
    experience: experienceFact(job),
    salary,
  };
}
