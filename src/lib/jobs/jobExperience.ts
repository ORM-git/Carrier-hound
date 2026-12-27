/**
 * src/lib/jobs/jobExperience.ts
 *
 * What the JOB asks for in years and seniority, read deterministically from its own title and description.
 *
 * Why this exists: the match score's experience component is computed from the candidate's years alone
 * (src/lib/matcher/scoring.ts: yearsOfExperience), and its seniority component reads the job TITLE only
 * (detectJobSeniority(title)). So a job that says "7+ years" and a job that says "new grad" score identically for
 * the same candidate. The job side of that comparison has never been extracted.
 *
 * No model, no network. Every value is a number or a level the ad states, and where the ad states nothing the
 * answer is null and counted - a null that is counted is worth more than a guess that looks like data.
 */

export type SeniorityLevel = "intern" | "entry" | "mid" | "senior" | "lead";

export interface JobExperienceInput {
  title?: string | null;
  description?: string | null;
}

export interface JobExperienceResult {
  /** Lower bound of the years the ad asks for, or null when it states none. */
  requiredYearsMin: number | null;
  /** Upper bound when the ad gives a range, else null. */
  requiredYearsMax: number | null;
  /** The level the ad states, from the title first and the body second. */
  seniority: SeniorityLevel | null;
  /** Where the seniority came from, so a disagreement between title and body stays visible. */
  senioritySource: "title" | "description" | null;
  /** Where the years came from. */
  yearsSource: "description" | null;
}

/** Characters of description read. Long ads put requirements in the first third; this is the same window as skills. */
export const EXPERIENCE_SCAN_CHARS = 8000;

/** A number followed by years, with the shapes job ads actually use. Ordered most specific first. */
const YEARS_PATTERNS: RegExp[] = [
  // "3-5 years", "3–5 years", "3 to 5 years"
  /\b(\d{1,2})\s*(?:-|–|—|to)\s*(\d{1,2})\s*\+?\s*(?:years?|yrs?)\b/i,
  // "5+ years", "5 plus years"
  /\b(\d{1,2})\s*(?:\+|plus)\s*(?:years?|yrs?)\b/i,
  // "minimum of 5 years", "at least 5 years", "min 5 years"
  /\b(?:minimum(?:\s+of)?|at\s+least|min\.?)\s*(\d{1,2})\s*(?:years?|yrs?)\b/i,
  // "5 years of experience", "5 years' experience", "5 years professional experience"
  /\b(\d{1,2})\s*(?:years?|yrs?)(?:'|’)?\s+(?:of\s+)?(?:[a-z-]+\s+){0,3}experience\b/i,
];

const TITLE_LEVELS: Array<[RegExp, SeniorityLevel]> = [
  [/\b(?:intern|internship|trainee|apprentice|working student|werkstudent)\b/i, "intern"],
  [/\b(?:junior|jr\.?|entry[- ]level|new grad|graduate|associate)\b/i, "entry"],
  [/\b(?:staff|principal|lead|head of|director|vp|vice president|chief|manager)\b/i, "lead"],
  [/\b(?:senior|sr\.?|iii|iv)\b/i, "senior"],
];

const BODY_LEVELS: Array<[RegExp, SeniorityLevel]> = [
  [/\b(?:internship|intern position|trainee|working student)\b/i, "intern"],
  [/\b(?:entry[- ]level|new grad(?:uate)?|recent graduate|0-2 years|no experience required)\b/i, "entry"],
  [/\b(?:senior[- ]level|senior (?:engineer|developer|manager|analyst|scientist)|staff[- ]level|principal[- ]level)\b/i, "senior"],
];

function titleSeniority(title: string): SeniorityLevel | null {
  for (const [re, level] of TITLE_LEVELS) if (re.test(title)) return level;
  return null;
}

function bodySeniority(text: string): SeniorityLevel | null {
  for (const [re, level] of BODY_LEVELS) if (re.test(text)) return level;
  return null;
}

/** The years a single pattern yields, or null. */
function yearsFrom(text: string): { min: number; max: number | null } | null {
  for (const re of YEARS_PATTERNS) {
    const m = re.exec(text);
    if (!m) continue;
    const a = Number(m[1]);
    if (!Number.isFinite(a) || a < 0 || a > 40) continue;
    const b = m[2] !== undefined ? Number(m[2]) : null;
    if (b !== null && (!Number.isFinite(b) || b < a || b > 40)) return { min: a, max: null };
    return { min: a, max: b };
  }
  return null;
}

export function extractJobExperience(input: JobExperienceInput): JobExperienceResult {
  const title = (input.title || "").trim();
  const description = (input.description || "").slice(0, EXPERIENCE_SCAN_CHARS);
  const years = description ? yearsFrom(description) : null;
  const fromTitle = titleSeniority(title);
  const fromBody = description ? bodySeniority(description) : null;
  // The title wins when it states a level, because it is the employer's own label for the role. A body-only level
  // fills the gap rather than overriding it, and `senioritySource` keeps which one answered visible.
  return {
    requiredYearsMin: years?.min ?? null,
    requiredYearsMax: years?.max ?? null,
    seniority: fromTitle ?? fromBody ?? null,
    senioritySource: fromTitle ? "title" : fromBody ? "description" : null,
    yearsSource: years ? "description" : null,
  };
}
