/**
 * Normalized seniority level and years-of-experience bounds with provenance (checklist #16).
 * Pure and offline: nothing in matching, scoring, ranking, the API or the UI reads the persisted
 * columns yet; ingestion writes them only when the owner-applied 20261206g columns exist.
 *
 * Contract:
 * - Level reuses the existing shared title heuristic (experienceLevels.ts): intern from
 *   job_type = internship, then director/lead/senior/entry from the same title keywords and
 *   priority. A heuristic hit is recorded with provenance "job_type" or "title_keyword" and the
 *   matched signal. When no signal matches, level is null and the unknown list says
 *   "no_level_signal" - the display fallback ("mid" when nothing matches) is a rendering default,
 *   never persisted as if it were evidence.
 * - Years bounds come only from explicit statements in the description text: "3+ years",
 *   "3-5 years", "at least 3 years", "minimum of 5 years", "up to 4 years", each requiring an
 *   experience word ("experience", "experienced", "in a ... role" is not enough) near the number.
 *   Provenance "description_text" with the exact matched fragment. Nothing is inferred from
 *   seniority words, title or level: unknown beats a guess.
 * - A contradictory pair (min > max) is kept in conflicts and neither bound is set.
 */
import { isDirectorTitle, type CanonicalExperienceLevel } from "./experienceLevels";

export const extractorVersion = "seniority-experience-v1";

export type LevelProvenance = "job_type" | "title_keyword";
export type YearsProvenance = "description_text";

export interface LevelEvidence {
  provenance: LevelProvenance;
  /** The matched signal: the job_type value or the title keyword that fired. */
  signal: string;
}

export interface YearsEvidence {
  provenance: YearsProvenance;
  /** The exact description fragment the bound came from. */
  sourceText: string;
}

export interface SeniorityExperienceContract {
  contractVersion: string;
  level: { value: CanonicalExperienceLevel | null; evidence: LevelEvidence | null };
  years: { min: number | null; max: number | null; evidence: YearsEvidence[] };
  unknown: Array<{ field: "level" | "years"; reason: string }>;
  conflicts: Array<{ field: "years"; reason: string; min: number; max: number }>;
}

const TITLE_SIGNALS: Array<{ level: CanonicalExperienceLevel; re: RegExp; signal: string }> = [
  { level: "lead", re: /staff|principal|lead/i, signal: "title:staff/principal/lead" },
  { level: "senior", re: /senior|sr\./i, signal: "title:senior" },
  { level: "entry", re: /junior|entry|associate/i, signal: "title:junior/entry/associate" },
];

/** Detects the level signal the shared heuristic would fire on, or null when it would fall back. */
function levelSignal(title?: string | null, jobType?: string | null): { level: CanonicalExperienceLevel; evidence: LevelEvidence } | null {
  const jt = (jobType || "").trim().toLowerCase();
  if (jt === "internship") return { level: "intern", evidence: { provenance: "job_type", signal: "job_type:internship" } };
  if (isDirectorTitle(title)) return { level: "director", evidence: { provenance: "title_keyword", signal: "title:director/vp/head-of/chief" } };
  const t = title || "";
  for (const s of TITLE_SIGNALS) if (s.re.test(t)) return { level: s.level, evidence: { provenance: "title_keyword", signal: s.signal } };
  return null;
}

// Experience context that must appear within the same fragment for a number of years to count.
const EXPERIENCE_WORD = /experienc/i;
// Company-history sentences are not candidate requirements (QA 6 Dec, refined 14 Dec): the years have
// to be predicated on the employer. "Operating for over 20 years, we specialize in..." and "We have 15
// years of experience building teams" are about the company; "We need 5-8 years of experience" is about
// the candidate and must still count, so a bare "we" is not enough to skip a sentence.
const COMPANY_HISTORY_WORD = new RegExp(
  String.raw`over\s+the\s+years` +
    String.raw`|\b(?:founded|established|in\s+business|of\s+operation|operating\s+(?:for|since))\b` +
    String.raw`|\bserving\s+(?:clients|customers)\b` +
    String.raw`|\b(?:our|the)\s+(?:company|team|firm|agency|group)\b` +
    String.raw`|\bwe(?:'ve|\s+(?:have|had|are|were|boast|boasts|bring|brings|gained|accumulated))\b`,
  "i"
);
const YEAR_WORD = String.raw`(?:years?|yrs?)`;
// "5-8 years of product design work" is a requirement about the candidate even though it never says the
// word "experience": the years are attached to a body of work. The employer's age never reads this way
// ("Operating for over 20 years, we specialize in..."), so this widens the candidate side only.
const WORK_CONTEXT = new RegExp(String.raw`${YEAR_WORD}\s+of\s+[a-z][a-z\s/-]{0,40}?\bwork\b`, "i");

interface YearsHit { min: number | null; max: number | null; sourceText: string; start: number; end: number }

/**
 * Spelled-out numbers, for the postings that write their requirement in words.
 *
 * Owner, 15 Dec 2026: a live Five9 posting (Senior CPQ Developer) reads "seven or more years of experience,
 * including at least five years of hands-on Salesforce development, at least three years of hands-on CPQ
 * implementation or development, and at least two years of Experience Cloud development" - and every bound
 * was stored null, so the detail page told the reader "Not stated by this job" about a requirement the
 * posting states four times. Every pattern below used to require a digit, and the words are not rare:
 * measured over 600 rows of the search route (593 carrying a description), 10 more rows state a bound in
 * words than in digits - 233 before, 243 after - and all 10 read as genuine candidate requirements, none
 * a company-age sentence.
 *
 * Only the number is spelled out here; the guards are the ones the digit patterns already use, so a word
 * number needs the same experience word in its sentence and is skipped in the same company-history
 * sentences. The matched fragment is kept in the source's own words, never re-rendered as digits.
 */
const WORD_NUMBERS: Record<string, number> = {
  one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fifteen: 15, twenty: 20,
};
const WORD_NUMBER = `(${Object.keys(WORD_NUMBERS).join("|")})`;
const wordNumber = (token: string | undefined): number | null => {
  const n = WORD_NUMBERS[(token || "").toLowerCase()];
  return typeof n === "number" ? n : null;
};

function yearsHits(description: string): YearsHit[] {
  const hits: YearsHit[] = [];
  // Ranges and open bounds with an explicit years word. Each match is then required to sit inside
  // a fragment (its surrounding sentence-ish window) that mentions experience.
  const patterns: Array<{ re: RegExp; read: (m: RegExpMatchArray) => { min: number | null; max: number | null } }> = [
    { re: new RegExp(String.raw`(\d{1,2})\s*(?:-|–|to)\s*(\d{1,2})\s*(?:\+\s*)?${YEAR_WORD}`, "gi"),
      read: (m) => ({ min: Number(m[1]), max: Number(m[2]) }) },
    { re: new RegExp(String.raw`(?:at least|minimum of|minimum|min\.?)\s*(\d{1,2})\s*(?:\+\s*)?${YEAR_WORD}`, "gi"),
      read: (m) => ({ min: Number(m[1]), max: null }) },
    { re: new RegExp(String.raw`(\d{1,2})\s*\+\s*${YEAR_WORD}`, "gi"),
      read: (m) => ({ min: Number(m[1]), max: null }) },
    { re: new RegExp(String.raw`(?:up to|maximum of|max\.?)\s*(\d{1,2})\s*${YEAR_WORD}`, "gi"),
      read: (m) => ({ min: null, max: Number(m[1]) }) },
    // A plain "5 years of experience": the experience word is the context, so it counts on its own.
    { re: new RegExp(String.raw`(\d{1,2})\s*${YEAR_WORD}\s+of\s+experience`, "gi"),
      read: (m) => ({ min: Number(m[1]), max: Number(m[1]) }) },
    // The same four shapes with the number spelled out: "at least five years", "seven or more years",
    // "one to two years", "three years of experience".
    { re: new RegExp(String.raw`(?:at least|minimum of|minimum|min\.?)\s+${WORD_NUMBER}\s*(?:\+\s*|or more\s*)?${YEAR_WORD}`, "gi"),
      read: (m) => ({ min: wordNumber(m[1]), max: null }) },
    { re: new RegExp(String.raw`\b${WORD_NUMBER}\s*(?:\+\s*|or more\s*)${YEAR_WORD}`, "gi"),
      read: (m) => ({ min: wordNumber(m[1]), max: null }) },
    { re: new RegExp(String.raw`\b${WORD_NUMBER}\s*(?:-|–|to)\s*${WORD_NUMBER}\s*${YEAR_WORD}`, "gi"),
      read: (m) => ({ min: wordNumber(m[1]), max: wordNumber(m[2]) }) },
    { re: new RegExp(String.raw`\b${WORD_NUMBER}\s+${YEAR_WORD}\s+of\s+experience`, "gi"),
      read: (m) => ({ min: wordNumber(m[1]), max: wordNumber(m[1]) }) },
  ];
  for (const { re, read } of patterns) {
    let m: RegExpExecArray | null;
    while ((m = re.exec(description)) !== null) {
      const match: RegExpExecArray = m;
      const at = match.index ?? 0;
      const window = description.slice(Math.max(0, at - 80), Math.min(description.length, at + match[0].length + 80));
      // The experience word must sit inside the same sentence-ish window as the number.
      const sentence = window.split(/(?<=[.!?\n])/).find((s) => s.includes(match[0])) ?? window;
      const context = description.slice(Math.max(0, at - 24), Math.min(description.length, at + match[0].length + 60));
      if (!EXPERIENCE_WORD.test(sentence) && !WORK_CONTEXT.test(context)) continue;
      if (COMPANY_HISTORY_WORD.test(sentence)) continue;
      const { min, max } = read(match);
      if (min === null && max === null) continue;
      if ((min !== null && (min < 0 || min > 60)) || (max !== null && (max < 0 || max > 60))) continue;
      // A hit already covered by a wider match on the same span is skipped, by span overlap: "3-5 years"
      // and "Up to 4 years" are read by their own pattern, so the plain "N years of experience" pattern
      // must not read their number a second time (it would turn "up to 4" into a 4+ floor).
      const end = at + match[0].length;
      if (hits.some((h) => at < h.end && h.start < end)) continue;
      hits.push({ min, max, sourceText: match[0], start: at, end });
      if (match[0] === "") re.lastIndex++; // guard against zero-width loops
    }
  }
  return hits;
}

export function seniorityExperience(job: {
  title?: string | null;
  job_type?: string | null;
  type?: string | null;
  description?: string | null;
}): SeniorityExperienceContract {
  const unknown: SeniorityExperienceContract["unknown"] = [];
  const conflicts: SeniorityExperienceContract["conflicts"] = [];

  const sig = levelSignal(job.title, job.job_type ?? job.type);
  const level = sig ? sig.level : null;
  if (!sig) unknown.push({ field: "level", reason: "no_level_signal" });

  let min: number | null = null;
  let max: number | null = null;
  const evidence: YearsEvidence[] = [];
  const description = job.description || "";
  if (description.trim()) {
    for (const h of yearsHits(description)) {
      evidence.push({ provenance: "description_text", sourceText: h.sourceText });
      if (h.min !== null) min = min === null ? h.min : Math.min(min, h.min);
      if (h.max !== null) max = max === null ? h.max : Math.max(max, h.max);
    }
  }
  if (min === null && max === null) unknown.push({ field: "years", reason: "not_stated" });
  if (min !== null && max !== null && min > max) {
    conflicts.push({ field: "years", reason: "min_exceeds_max", min, max });
    min = null;
    max = null;
  }

  return {
    contractVersion: extractorVersion,
    level: { value: level, evidence: sig?.evidence ?? null },
    years: { min, max, evidence },
    unknown,
    conflicts,
  };
}

/** Ingest write shape for the 20261206g columns; only called when the probe found them. */
export function seniorityExperienceIngestColumns(job: {
  title?: string | null;
  job_type?: string | null;
  type?: string | null;
  description?: string | null;
}): {
  seniority_level: CanonicalExperienceLevel | null;
  experience_years_min: number | null;
  experience_years_max: number | null;
  seniority_experience: SeniorityExperienceContract;
  seniority_experience_version: string;
} {
  const contract = seniorityExperience(job);
  return {
    seniority_level: contract.level.value,
    experience_years_min: contract.years.min,
    experience_years_max: contract.years.max,
    seniority_experience: contract,
    seniority_experience_version: contract.contractVersion,
  };
}
