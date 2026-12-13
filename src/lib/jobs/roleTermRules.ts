/**
 * What is a role term and what is not - the rules the resume-driven feed applies to a candidate's own words.
 *
 * These lived inside service.ts, which is fine until a second caller needs them: the candidate-pool prefilter in
 * recommendations.ts was adding every field keyword, role token and skill to a title ILIKE with no filtering at all,
 * so a resume heading ("Summary", "Education") or a degree line ("B.Tech Computer Science") became a search term and
 * matched half the corpus. The fix is to route that prefilter through these rules, not to write a second copy of them -
 * which is why they are here rather than exported from service.ts: service.ts already imports recommendations.ts, so
 * recommendations.ts importing service.ts would be a cycle.
 */

export const GENERIC_JOB_STOPWORDS = new Set([
  "engineer", "developer", "specialist", "manager", "lead", "senior", "junior",
  "associate", "staff", "principal", "intern", "consultant", "director", "head",
  "and", "the", "for", "with", "experienced", "entry", "level", "full", "stack",
  "tech", "general", "global", "member", "officer", "team"
]);

/** Resume section headings and document labels. A parser can hand these back as if they were roles. */
export const NON_ROLE_HEADINGS = new Set([
  "summary", "objective", "profile", "about", "education", "experience", "employment",
  "work", "skills", "skill", "projects", "project", "certifications", "certification",
  "achievements", "accomplishments", "awards", "languages", "interests", "references",
  "coursework", "activities", "contact", "personal", "details", "information", "overview",
  "highlights", "qualifications", "training", "publications", "volunteer", "declaration",
]);

/**
 * Degree tokens that never appear in a job title. A title ILIKE '%B.Tech%' matches nothing a candidate
 * wants, and "B.Tech Computer Science" is an education line the parser handed back as a role.
 */
export const STRICT_DEGREES = new Set([
  "btech", "bsc", "bcom", "bca", "barch", "mtech", "msc", "mcom", "mca", "mba", "phd",
  "hons", "honours", "cgpa", "gpa",
]);

/** Schooling words that also appear in real titles ("Graduate Engineer Trainee", "Master Data Analyst"). */
export const SCHOOL_WORDS = new Set([
  "be", "ba", "ma", "me", "bachelor", "bachelors", "master", "masters", "degree", "diploma",
  "university", "college", "school", "graduation", "graduate", "pursuing", "pursued",
]);

export const normalizeTermWord = (w: string) => w.toLowerCase().replace(/[.\u2019']/g, "").trim();

/** True when every word of the term is a heading, a degree or a school word, so it is not a job title. */
export function isNonRoleTerm(term: string): boolean {
  const words = term.split(/\s+/).filter(Boolean).map(normalizeTermWord);
  if (words.length === 0) return true;
  return words.every((w) => NON_ROLE_HEADINGS.has(w) || STRICT_DEGREES.has(w) || SCHOOL_WORDS.has(w));
}

/**
 * True when the term contains a degree at all. A degree never appears in a job title, so this is safe on a
 * whole role: "B.Tech Computer Science" is an education line the parser handed back as a role.
 *
 * Headings are deliberately NOT checked this way. "Project Manager", "Personal Assistant", "Education
 * Counsellor", "Contact Centre Agent" and "Training Specialist" all contain a heading word and are real
 * titles; rejecting any term that contains one deleted the only title term those candidates had, which
 * left the list empty and silently dropped them off the resume-driven feed.
 */
export function containsStrictDegree(term: string): boolean {
  return term
    .split(/\s+/)
    .filter(Boolean)
    .some((w) => STRICT_DEGREES.has(normalizeTermWord(w)));
}

/** A two-word fragment is not a title, so a heading word in it is junk ("Summary Computer"). */
export function fragmentHasNonRoleWord(term: string): boolean {
  return term
    .split(/\s+/)
    .filter(Boolean)
    .some((w) => NON_ROLE_HEADINGS.has(normalizeTermWord(w)) || STRICT_DEGREES.has(normalizeTermWord(w)));
}

