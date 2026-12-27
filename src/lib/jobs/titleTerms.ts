import { skillValuePart } from "./skillKey";

/**
 * Title terms: the words a resume or a profile contributes to a `title ILIKE` filter, and the rules that keep
 * resume headings and degrees out of it.
 *
 * Two builders produce these terms - `extractCandidateRelevanceTerms` for a confirmed resume and
 * `buildRelevancePrefilter` for the recommendation pool - and only the first one used to apply any hygiene.
 * The second OR'd up to 59 leading-wildcard branches, headings and degrees included ("Summary", "B.Tech",
 * "B.Tech Computer Science"), over the whole corpus. One implementation, imported by both, is the fix: a
 * heading or a degree is not a job title, so neither builder may send one.
 */

/** Words that make a single token useless as a title term: they match most of the corpus. */
export const GENERIC_JOB_STOPWORDS = new Set([
  "engineer", "developer", "specialist", "manager", "lead", "senior", "junior",
  "associate", "staff", "principal", "intern", "consultant", "director", "head",
  "and", "the", "for", "with", "experienced", "entry", "level", "full", "stack",
  "tech", "general", "global", "member", "officer", "team"
]);

/**
 * How many title terms a query ORs together. Each term is another leading-wildcard ILIKE the database has to
 * match over the whole corpus, so this stays small on purpose: the strongest few terms carry the recall, and
 * the tail only made the query slower.
 */
export const CANDIDATE_MATCH_TERM_CAP = 6;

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
  const words = term.split(/\s+/).filter(Boolean).map(normalizeTermWord);
  if (words.some((w) => STRICT_DEGREES.has(w))) return true;
  // A degree written with a dot or a space is still a degree: "B.Tech" arrives as one word and is caught above,
  // but a token split ("B Tech Computer Science") arrives as "b" + "tech" and has to be rejoined to be seen.
  for (let i = 0; i < words.length - 1; i++) {
    if (STRICT_DEGREES.has(`${words[i]}${words[i + 1]}`)) return true;
  }
  return false;
}

/** A two-word fragment is not a title, so a heading word in it is junk ("Summary Computer"). */
export function fragmentHasNonRoleWord(term: string): boolean {
  return term
    .split(/\s+/)
    .filter(Boolean)
    .some((w) => NON_ROLE_HEADINGS.has(normalizeTermWord(w)) || STRICT_DEGREES.has(normalizeTermWord(w)));
}

/**
 * The title terms for one profile: whole role phrases first, then skills, then two-word role fragments, then
 * single words, each bucket hygiene-checked.
 *
 * `cap` defaults to CANDIDATE_MATCH_TERM_CAP, which is what a resume-driven match query uses. The SQL prefilter
 * passes no cap on purpose: it has to stay a superset of the in-JS relevance gate, and slicing its terms drops
 * on-role jobs from the pool (owner P0, 6 Dec, pinned in relevancePrefilterCap.test.ts).
 *
 * Bucketed so the strongest terms survive the cap: a whole role phrase identifies a candidate, a fragment of
 * one does not.
 */
export function extractTitleTerms(
  roleTexts: string[],
  rawSkills: string[],
  cap: number = CANDIDATE_MATCH_TERM_CAP
): string[] {
  const phrases: string[] = [];
  const skills: string[] = [];
  const pairs: string[] = [];
  const words: string[] = [];
  const seen = new Set<string>();

  const push = (bucket: string[], value: string) => {
    const v = value.replace(/[%_,()]/g, "").replace(/\s+/g, " ").trim();
    if (v.length < 3) return;
    const key = v.toLowerCase();
    if (seen.has(key)) return;
    seen.add(key);
    bucket.push(v);
  };

  for (const r of roleTexts) {
    if (!r || typeof r !== "string") continue;
    const clean = r.replace(/[\(\)\[\],\-\/]/g, " ").replace(/\s+/g, " ").trim();
    // Only a term that IS a heading or a degree is dropped whole; one that merely contains a heading
    // word is usually a real title, and dropping it was what emptied the list for whole job families.
    if (!clean || isNonRoleTerm(clean) || containsStrictDegree(clean)) continue;
    if (clean.length >= 4) push(phrases, clean);

    const parts = clean.split(/\s+/).filter(Boolean);
    if (parts.length >= 2) {
      for (let i = 0; i < parts.length - 1; i++) {
        const pair = `${parts[i]} ${parts[i + 1]}`;
        const lowerPair = pair.toLowerCase();
        if (lowerPair.includes("senior") || lowerPair.includes("junior")) continue;
        // "Summary Computer", "B.Tech Computer": the heading or degree makes the fragment junk.
        if (fragmentHasNonRoleWord(pair)) continue;
        // "Full Stack" and "Stack Developer" are made only of generic words and match nearly everything.
        if (parts.slice(i, i + 2).every((w) => GENERIC_JOB_STOPWORDS.has(w.toLowerCase()))) continue;
        push(pairs, pair);
      }
    }

    parts.forEach((w) => {
      const lower = w.toLowerCase().trim();
      if (lower.length >= 3 && !GENERIC_JOB_STOPWORDS.has(lower) && !isNonRoleTerm(w)) {
        push(words, w);
      }
    });
  }

  for (const raw of rawSkills) {
    // No title carries a resume's heading: "Tooling & DevOps: Kubernetes" is the term Kubernetes.
    const sk = skillValuePart(raw);
    if (!sk) continue;
    const lower = sk.toLowerCase().trim();
    if (lower.length >= 3 && !["css", "html", "git"].includes(lower) && !isNonRoleTerm(sk)) {
      push(skills, sk.trim());
    }
  }

  return [...phrases, ...skills, ...pairs, ...words].slice(0, cap);
}
