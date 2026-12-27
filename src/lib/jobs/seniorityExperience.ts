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
    String.raw`|\b(?:founded|established|of\s+operation|operating\s+(?:for|since))\b` +
    // "In business" is the employer's age only when it stands alone: "20+ years in business and 42 schools". A domain
    // follows it just as often - "5+ years in business operations, strategy and program management" - and that is the
    // role's requirement. Measured: 1 row of the export and 2 of the fixture were blocked by the plain arm.
    String.raw`|\bin\s+business\b(?!\s+(?:operations|development|management|administration|analysis|strategy|consulting|sales|partners|intelligence))` +
    String.raw`|\bserving\s+(?:clients|customers)\b` +
    String.raw`|\b(?:our|the)\s+(?:company|team|firm|agency|group)\b` +
    // Owner, 15 Dec: the employer's age is often written with its own name as the subject - "MWDN is a global IT
    // outstaffing company with 24+ years of experience that connects..." - which the words above miss because the
    // article never appears. Measured: this one sentence put 24+ years on about twenty rows.
    String.raw`|\b(?:is|are|was|were)\s+an?\b[^.!?\n]{0,80}\b(?:company|firm|agency|studio|group|employer)\b` +
    String.raw`|\bwe(?:'ve|\s+(?:have|had|are|were|boast|boasts|bring|brings|gained|accumulated))\b`,
  "i"
);
const YEAR_WORD = String.raw`(?:years?|yrs?)`;
/**
 * Owner, 15 Dec: a number above this is junk rather than a requirement. A posting that says "24+ years of
 * experience" about its own history, or a stray figure next to the word years, must not become the bar.
 */
const JUNK_YEARS = 25;
/** A sentence that accepts something in place of the years does not state the years as a requirement. */
const ALTERNATIVE_OFFER = /\b(or\s+(?:an?\s+)?(?:equivalent|comparable|related|relevant)\b|or\s+a\s+(?:related\s+)?degree\b|or\s+equivalent\b|or\s+comparable\s+experience\b|equivalent\s+experience)/i;
// "5-8 years of product design work" is a requirement about the candidate even though it never says the
// word "experience": the years are attached to a body of work. The employer's age never reads this way
// ("Operating for over 20 years, we specialize in..."), so this widens the candidate side only.
const WORK_CONTEXT = new RegExp(String.raw`${YEAR_WORD}\s+of\s+[a-z][a-z\s/-]{0,40}?\bwork\b`, "i");

/**
 * Where the clause a years phrase sits in begins (27 Dec 2026).
 *
 * The company-history guard above is a guard on a SENTENCE, and a posting's opening sentence is usually about the
 * candidate: "We are looking for a backend engineer with 5+ years of experience" states the requirement, and it read as
 * the employer's age because `we are` is one of the history arms. The reader got no years chip and an unstated
 * experience part for a posting that states its requirement plainly.
 *
 * So the guard is applied to the clause the years phrase belongs to, not to everything in the sentence. A recruiting
 * opener or a role connector starts a new subject - what follows describes the role, not the employer - and the history
 * arms are then tested on that clause alone. An employer noun before a "with" keeps that "with" the employer's, so
 * "MWDN is a global IT outstaffing company with 24+ years" stays history.
 *
 * Measured, because a rule about text needs a size: on the archived Dec 17-18 export (807 bodies) this changes one row,
 * and on the 2,000-row scoring fixture (1,880 bodies) five rows - 18 score cells across three frozen profiles, 9 up, 4
 * down, 5 unchanged. The guard blocked only 2 of the export's 1,000 rows, so this is a correctness rule with a small
 * footprint, not a rescue of a large class. The large class in the same measurement is the sentence-level requirement
 * for the word "experience" (50 of the 77 rows that state a digit-years phrase and read as no requirement), which is a
 * separate change with its own traps - "must be at least 18 years of age" is not a requirement.
 */
const CLAUSE_BOUNDARY = new RegExp(
  String.raw`[.!?\n]` +
    String.raw`|\b(?:looking|seeking|searching|hiring|recruiting)\s+for\b` +
    String.raw`|\b(?:seeking|hiring|recruiting)\b` +
    String.raw`|\b(?:requires?|required|requiring|needs?|needed|must)\b` +
    String.raw`|\bwith\b` +
    String.raw`|\bwho\b` +
    String.raw`|\b(?:candidates?|applicants?|you|this role|the role|this position|the position|the job)\b`,
  "gi"
);
/**
 * An employer noun before a "with" makes that "with" the employer's: "MWDN is a global IT outstaffing company with
 * 24+ years of experience" is the company's age, while "...a backend engineer with 5+ years" is the role's.
 */
const EMPLOYER_NOUN = /\b(?:company|firm|agency|studio|group|employer|business|organi[sz]ation)\b/i;

/** The clause a match belongs to: from the last boundary before it, to 40 characters past its end. */
function clauseAround(sentence: string, phrase: string): string {
  const at = sentence.indexOf(phrase);
  if (at < 0) return sentence;
  let start = 0;
  CLAUSE_BOUNDARY.lastIndex = 0;
  let boundary: RegExpExecArray | null;
  while ((boundary = CLAUSE_BOUNDARY.exec(sentence)) !== null) {
    const end = boundary.index + boundary[0].length;
    if (end > at) break;
    if (/^with$/i.test(boundary[0]) && EMPLOYER_NOUN.test(sentence.slice(Math.max(0, boundary.index - 80), boundary.index))) {
      // The employer's own "with": hand back the span that names it, so the guard reads the sentence as the history it
      // is rather than as a requirement attached to the role.
      return sentence.slice(Math.max(0, boundary.index - 80), Math.min(sentence.length, at + phrase.length + 40));
    }
    start = end;
  }
  return sentence.slice(start, Math.min(sentence.length, at + phrase.length + 40));
}

/**
 * What makes a years phrase a requirement when the posting never says the word "experience" (27 Dec 2026).
 *
 * The guard below required that word, so "5+ years designing and deploying automated industrial equipment" and
 * "4+ years in CRM / lifecycle / retention marketing" read as no requirement at all: no years chip, and an experience
 * part the score leaves unstated for a posting that states its requirement plainly. Measured on two corpora (807 and
 * 1,880 bodies with text): 50 and 96 rows state a digit-years phrase and are blocked by nothing else.
 *
 * The phrase has to be doing the work of a requirement, and its own grammar says so:
 * - followed by what the years were spent on - a gerund ("years designing"), or in/within/with/as/of/using/across and
 *   a noun phrase ("years in B2B sales", "years of quota-carrying sales");
 * - followed by a requirement word ("years required", "years preferred", "years minimum");
 * - or sitting in a labelled field ("Exp : 5+ Years", "Years of Exp: 20+ Years").
 * A bare "<N> years" with none of those stays unstated. It depends on the verb, and the gerund or the preposition is
 * the verb test; when neither is there the phrase is not treated as a requirement.
 */
const REQUIREMENT_TAIL = /^[\s,;:(–-]*(?:[a-z]+ing\b|(?:in|within|with|as|of|using|across)\b)/i;
/** A labelled field states years without a sentence around them: "Exp : 5+ Years", "Years of Exp: 20+ Years". */
const LABELLED_YEARS_FIELD = /\b(?:exp|experience|yrs|years\s+of\s+exp)\b\s*[:–-]\s*$/i;
/**
 * The five things a years phrase can be that are NOT a requirement, named one by one because each is a sentence that
 * must stay unstated. Every one of them is a real string from the two corpora or its obvious neighbour:
 * - an age threshold: "at least 18 years of age", "18 years old", "21 years or older";
 * - an employer's own age: "20+ years in business and 42 schools", "founded 24 years ago", "operating for 20 years";
 * - a third-party industry statement: "For 30 years, the Life Sciences industry has relied on...";
 * - a benefit that accrues with tenure: "after 1 year" of insurance eligibility, "vesting after 3 years", "of service";
 * - a legal or eligibility condition: "authorized to work in the US for 3 years", "a clean driving record for 5 years".
 * The award and expertise arms are the two the measurement added: "15+ years as a Great Place to Work in Ireland" and
 * "With over 25+ years of expertise, Lepton delivers..." are the employer's, and reading them scored a job on the
 * company's history.
 */
const NOT_A_REQUIREMENT = new RegExp(
  String.raw`years?\s+of\s+age|years?\s+(?:or\s+)?older|years?\s+old` +
    String.raw`|\bin\s+business\b(?!\s+(?:operations|development|management|administration|analysis|strategy|consulting|sales|partners|intelligence))` +
    String.raw`|\bof\s+operation\b|\bin\s+operation\b|\bsince\b|\bago\b` +
    String.raw`|\b(?:after|within|for)\s+\d{1,2}\s+years?\b` +
    String.raw`|\b(?:vesting|vests?|tenure|sabbatical|seniority|of\s+service)\b` +
    String.raw`|\b(?:eligible|eligibility|authori[sz]ed\s+to\s+work|work\s+authori[sz]ation|driving\s+record|background\s+check)\b` +
    String.raw`|\bindustry\s+has\b` +
    String.raw`|years?\s+as\s+(?:an?\s+|the\s+)?(?:great\s+place|leader|employer|partner|provider|company|brand|award|best\s+workplace)` +
    String.raw`|years?\s+of\s+(?:expertise|excellence|success|innovation|growth|leadership)`,
  "i"
);
/** Where a bulleted or line-broken item begins and ends around a position. */
const ITEM_MARKS = ["\n", "•", "|", "</li>", "<li"] as const;

function itemAround(description: string, at: number): { text: string; start: number } {
  const start = Math.max(...ITEM_MARKS.map((mark) => description.lastIndexOf(mark, at)), 0);
  const ends = ITEM_MARKS.map((mark) => description.indexOf(mark, at)).filter((index) => index >= 0);
  const end = ends.length ? Math.min(...ends) : description.length;
  return { text: description.slice(start, end + 1), start };
}

/** The item before this one, or "" when there is nothing but whitespace and a bullet between them. */
function previousItem(description: string, itemStart: number): string {
  let cursor = Math.max(0, itemStart - 1);
  while (cursor > 0 && /[\s•|]/.test(description[cursor])) cursor--;
  const start = Math.max(...ITEM_MARKS.map((mark) => description.lastIndexOf(mark, cursor)), 0);
  return description.slice(start, itemStart);
}

/**
 * A person's career history is not the role's requirement (27 Dec 2026).
 *
 * A posting that introduces its leadership - "Marusa Fasano [CFO/Legal] - 25+ years in Finance, Strategy, M&A - Ex-CFO
 * @Curatible" - states years in the same grammar as a requirement list, and the requirement shapes above read it:
 * measured on the 2,000-row scoring fixture, that line scored the job on a CFO's career, at the 25-year junk cap.
 *
 * This gates ACCEPTANCE, not one branch of it. The first cut of this guard only replaced the "experience" word in the
 * requirement test, so "Former CFO with 20+ years of experience in financial leadership" was accepted because it
 * contains "experience" - the arm missed the majority of bios, which are written with that word. A sentence that is a
 * biography is not a requirement whatever words it contains.
 *
 * The markers are a former-title prefix, a person's title in brackets, and a prior-role phrase. Credentials are NOT
 * markers, and that is measured rather than preferred: MBA, CPA, CFA, PMP and PhD were tried and would have dropped 24
 * rows of the same fixture, every one a real requirement ("CPA license or equivalent, a minimum of 5 years...",
 * "BS/MS or a closely related field and 4+ years...", "MBA, CPA, CFA is often preferred - have 6-8 years..."). A
 * credential marks the candidate, not a biography. The junk cap stays as the backstop for a bio line this misses.
 */
const PERSON_BIO = new RegExp(
  String.raw`\b(?:ex-[a-z]|former(?:ly)?|previously|prior\s+(?:roles?|positions?)|alumn(?:us|i))\b` +
    String.raw`|\[[^\]]{0,30}\b(?:ceo|cfo|coo|cto|cmo|cpo|vp|founder|co-founder|president|director|partner|owner|chief)\b[^\]]{0,30}\]`,
  "i"
);

/**
 * A person's label - "Marusa Fasano [CFO/Legal]", "Priya Raman, formerly VP Engineering" - as opposed to a sentence.
 *
 * The distinction matters: a bio's bullets name a person and then state their years, so the marker is in the item above
 * the years. A requirement list two lines below a bio also has an item above it ("Ex-CFO/M&A @Curatible"), and that
 * item is a sentence, not a person's label, so the requirement is not swallowed by the bio above it.
 */
const PERSON_LABEL = new RegExp(
  String.raw`\[[^\]]{0,40}\]` +
    String.raw`|\b[A-Z][\w.'’-]+(?:\s+[A-Z][\w.'’-]+){1,3}\b[\s\S]{0,40}?\b(?:CEO|CFO|CTO|COO|CMO|CPO|VP|Founder|Co-founder|President|Director|Partner|Head|Chief)\b`
);

interface YearsHit { min: number | null; max: number | null; sourceText: string; start: number; end: number; alternative?: boolean }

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
      // A bio is not a requirement, whatever words it uses, so this is tested before any acceptance branch rather than
      // inside one: "Former CFO with 20+ years of experience" contains the experience word and was read as the bar.
      const item = itemAround(description, at);
      // A person's label sits at the END of the item above, because the bullet that follows it is the first thing said
      // about them: "…(exited / 0->$20m revenue)  Marusa Fasano [CFO/Legal]  • 25+ years in Finance".
      const above = previousItem(description, item.start).slice(-70);
      if (PERSON_BIO.test(item.text) || (PERSON_LABEL.test(above) && PERSON_BIO.test(above))) continue;
      // The requirement shapes above are the alternative to the word "experience", not a replacement for it: a phrase
      // that says "experience" is a requirement whatever else the sentence contains, so nothing here can take it away.
      const tail = description.slice(at + match[0].length, at + match[0].length + 48);
      const labelled = LABELLED_YEARS_FIELD.test(description.slice(Math.max(0, at - 24), at));
      const requirementShaped = (REQUIREMENT_TAIL.test(tail) || labelled) && !NOT_A_REQUIREMENT.test(sentence);
      if (!EXPERIENCE_WORD.test(sentence) && !WORK_CONTEXT.test(context) && !requirementShaped) continue;
      // The history arms are tested on the clause the years phrase sits in, not on the whole sentence: a recruiting
      // opener is not an employer-age statement (see CLAUSE_BOUNDARY).
      if (COMPANY_HISTORY_WORD.test(clauseAround(sentence, match[0]))) continue;
      const { min, max } = read(match);
      if (min === null && max === null) continue;
      if ((min !== null && (min < 0 || min > JUNK_YEARS)) || (max !== null && (max < 0 || max > JUNK_YEARS))) continue;
      // A statement that offers something instead of the years does not set the requirement: "or equivalent",
      // "or a related degree", "or comparable experience" all mean the number is one way in, not the bar. Marked
      // rather than dropped: a posting whose ONLY statement offers an alternative still states years, and losing
      // them there was measured on two rows (3 -> none, 2 -> none).
      const alternative = ALTERNATIVE_OFFER.test(sentence);
      // A hit already covered by a wider match on the same span is skipped, by span overlap: "3-5 years"
      // and "Up to 4 years" are read by their own pattern, so the plain "N years of experience" pattern
      // must not read their number a second time (it would turn "up to 4" into a 4+ floor).
      const end = at + match[0].length;
      if (hits.some((h) => at < h.end && h.start < end)) continue;
      hits.push({ min, max, sourceText: match[0], start: at, end, alternative });
      if (match[0] === "") re.lastIndex++; // guard against zero-width loops
    }
  }
  const stated = hits.filter((h) => !h.alternative);
  return stated.length > 0 ? stated : hits;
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
      // A single statement that contradicts itself ("8-2 years") is a conflict, and neither of its bounds is used.
      // Checked per statement rather than on the totals: with the highest-minimum rule two separate statements can
      // legitimately read "7+ years" and "3-5 years" without either of them being wrong.
      if (h.min !== null && h.max !== null && h.min > h.max) {
        conflicts.push({ field: "years", reason: "min_exceeds_max", min: h.min, max: h.max });
        continue;
      }
      evidence.push({ provenance: "description_text", sourceText: h.sourceText });
      // The HIGHEST stated minimum is the requirement (owner, 15 Dec): a posting that demands seven years and
      // then lists five, three and two for sub-skills is asking for seven, and reporting the lowest would tell a
      // reader with three years that they qualify. This was Math.min before.
      if (h.min !== null) min = min === null ? h.min : Math.max(min, h.min);
      if (h.max !== null) max = max === null ? h.max : Math.max(max, h.max);
    }
  }
  // Two separate statements can still contradict each other in the totals: "7+ years" sets min 7 while "up to 4
  // years" for a sub-skill sets max 4, and neither statement is wrong on its own - which is why the per-statement
  // check above cannot catch it. An inverted pair violates jobs_experience_years_ordered, and on the 04:17Z fire
  // (15 Dec 2026) that failed 28 job writes across a dozen boards with "new row for relation jobs violates check
  // constraint". The upper bound is the one to drop: keeping min is what stops a reader with three years being told
  // they qualify for a seven-year role, and no upper bound is a true statement where a wrong one is not.
  if (min !== null && max !== null && min > max) {
    conflicts.push({ field: "years", reason: "min_exceeds_max_totals", min, max });
    max = null;
  }
  if (min === null && max === null) unknown.push({ field: "years", reason: "not_stated" });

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
