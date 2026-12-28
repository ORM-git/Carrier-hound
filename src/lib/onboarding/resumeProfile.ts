/**
 * src/lib/onboarding/resumeProfile.ts
 *
 * Turns extracted resume text (a resume, or a LinkedIn "Save to PDF" export) into the
 * small structured profile stored in public.onboarding_resume_profiles and used by
 * /api/jobs/recommended for ranking.
 *
 * Two sources, same output shape:
 *  - rules: deterministic, no network (always available)
 *  - ai:    the existing resume_extraction operation (src/lib/ai), merged over the rules result
 *
 * Only ranking-relevant fields are kept. No name, email, phone, URLs or raw text.
 * Edge-safe, pure TypeScript.
 */

import type { CandidateProfile } from "@/lib/resume/types";
import { parseResumeText, stripMarkdownForParsing, SKILLS_TAXONOMY } from "@/lib/resume/parser";
import { stripControlChars, stripHtmlAndExecutableMarkup } from "@/lib/security/xss";
import { placeName as sharedPlaceName } from "@/lib/geo/placeName";
import { findLocationLine } from "@/lib/resume/locationLine";

export interface OnboardingResumeEducation {
  degree: string;
  institution: string;
  year: string;
}

/**
 * One role as the onboarding door stores it. `candidate_profiles.experience_json` is the Resume page's format, and the
 * reader of that column (`loadResumeProfileForRanking`) takes `role`, `startDate` and `endDate` from each entry - so
 * these are the fields that have to survive, in that shape.
 *
 * SPEC 25 (29 Dec 2026): the field exists because the sync's full-fact-set branch copies `parsed.experience` into
 * `experience_json` and this profile had no such key, so the branch was correct and had nothing to copy - the reader
 * landed on /profile with "Work Experience 0" after uploading a resume that named their roles.
 */
export interface OnboardingResumeExperience {
  role: string;
  company: string;
  startDate: string;
  endDate: string;
  location?: string;
  bullets: string[];
}

export interface OnboardingResumeProfile {
  jobTitles: string[];
  skills: string[];
  yearsOfExperience: number | null;
  education: OnboardingResumeEducation[];
  location: string | null;
  preferredRoles: string[];
  /**
   * Optional on purpose: absent means "this parse carried no roles", and an absent key is the honest answer. It is
   * never written as an empty array - a profile that says `experience: []` is indistinguishable from a parse that
   * read the section and found nothing, and the card that added this field exists to stop that conflation.
   */
  experience?: OnboardingResumeExperience[];
}

export const PROFILE_LIMITS = {
  jobTitles: 10,
  skills: 40,
  education: 5,
  preferredRoles: 5,
  experience: 10,
  bulletsPerRole: 8,
  titleChars: 120,
  skillChars: 60,
  eduChars: 200,
  locationChars: 120,
  maxYears: 50,
  maxJsonBytes: 32768,
} as const;

export const EMPTY_RESUME_PROFILE: OnboardingResumeProfile = {
  jobTitles: [],
  skills: [],
  yearsOfExperience: null,
  education: [],
  location: null,
  preferredRoles: [],
};

const PLACEHOLDER = /needs confirmation|university \/ college|^candidate$/i;
const SECTION_HEADING =
  /^(contact|top skills|skills|languages|certifications|honors(?:-| & )awards|summary|experience|work experience|work history|professional experience|education|educational background|educational qualifications|academic background|academics|qualifications|projects|publications|profile|about|objective|interests|key responsibilities|responsibilities|roles(?: & | and )responsibilities|key achievements|achievements|tools|tools(?: & | and )technologies)\s*:?$/i;

/**
 * A section heading with no colon, arriving as if it were a skill.
 *
 * Row 61, 21 Dec: the label vocabulary strips "Frameworks & Libraries: React", but a PDF that prints the heading on
 * its own line and the skills on the next gives an item that is nothing but the heading. SECTION_HEADING covers the
 * ones a resume writes most ("Skills", "Tools & Technologies"), and this covers the rest of the same vocabulary, so a
 * heading is dropped wherever it came from and a real skill is never dropped for being short or unfamiliar.
 */
const BARE_SKILL_HEADING =
  /^(?:(?:programming|technical|core|key|soft|other|additional|general|primary|secondary|frontend|front-end|backend|back-end|full[- ]stack|cloud|devops|testing|version control|web|mobile|data|it|computer)\s+)?(?:skills?|languages?|tools?|technologies|frameworks?|libraries|databases?|platforms?|operating systems?|os|ides?|others?|methodology|methodologies|concepts|interests|hobbies|certifications?|projects?|web|competenc(?:y|ies))(?:(?:(?:\s*(?:&|and|\/)\s*)|\s+)(?:skills?|languages?|tools?|technologies|frameworks?|libraries|databases?|platforms?|others?|methodolog(?:y|ies)|concepts))?$/i;

const MONTHS: Record<string, number> = {
  jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, sept: 8, oct: 9, nov: 10, dec: 11,
};
const MONTH_RE = "(?:jan|feb|mar|apr|may|jun|jul|aug|sep|sept|oct|nov|dec)[a-z]*\\.?";
const DATE_TOKEN = `(?:${MONTH_RE}\\s+(?:19|20)\\d{2}|(?:0?[1-9]|1[0-2])[/.-](?:19|20)\\d{2}|(?:19|20)\\d{2})`;
const DATE_RANGE = new RegExp(
  `(${DATE_TOKEN})\\s*(?:-|–|—|to)\\s*(${DATE_TOKEN}|present|current|now|till date|today)`,
  "i"
);

/** Cleans one untrusted string: no markup, no control chars, single-spaced, capped. */
export function cleanField(input: unknown, max: number): string {
  if (input === null || input === undefined) return "";
  const s = stripControlChars(stripHtmlAndExecutableMarkup(String(input)))
    .replace(/https?:\/\/\S+/gi, "")
    .replace(/\s+/g, " ")
    .trim();
  return s.slice(0, max).trim();
}

function uniqueCaseless(items: string[], max: number): string[] {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const it of items) {
    const key = it.toLowerCase();
    if (!it || seen.has(key) || PLACEHOLDER.test(it)) continue;
    seen.add(key);
    out.push(it);
    if (out.length >= max) break;
  }
  return out;
}

/** Month index (year * 12 + month) for a date token, or null. */
export function parseMonthIndex(token: string, now: Date = new Date()): number | null {
  const t = token.trim().toLowerCase();
  if (/^(present|current|now|till date|today)$/.test(t)) return now.getUTCFullYear() * 12 + now.getUTCMonth();
  let m = t.match(new RegExp(`^(${MONTH_RE})\\s+((?:19|20)\\d{2})$`));
  if (m) {
    const mon = MONTHS[m[1].replace(/\./g, "").slice(0, 4) === "sept" ? "sept" : m[1].slice(0, 3)];
    return mon === undefined ? null : Number(m[2]) * 12 + mon;
  }
  m = t.match(/^(\d{1,2})[/.-]((?:19|20)\d{2})$/);
  if (m) return Number(m[2]) * 12 + (Number(m[1]) - 1);
  m = t.match(/^((?:19|20)\d{2})$/);
  if (m) return Number(m[1]) * 12;
  return null;
}

/** Total years covered by the given month ranges, overlaps merged, 1 decimal. */
export function yearsFromRanges(ranges: Array<[number, number]>): number | null {
  const valid = ranges.filter(([s, e]) => Number.isFinite(s) && Number.isFinite(e) && e >= s).sort((a, b) => a[0] - b[0]);
  if (valid.length === 0) return null;
  let total = 0;
  let [cs, ce] = valid[0];
  for (const [s, e] of valid.slice(1)) {
    if (s <= ce) ce = Math.max(ce, e);
    else {
      total += ce - cs;
      [cs, ce] = [s, e];
    }
  }
  total += ce - cs;
  const years = Math.round((total / 12) * 10) / 10;
  return Math.min(PROFILE_LIMITS.maxYears, Math.max(0, years));
}

function titleFromBeforeDate(before: string): string {
  const head = before.split(/\s+(?:-|–|—|\||@|at)\s+|,\s*|\s+\|\s*/i)[0] || "";
  return head.replace(/[\s,(|-]+$/, "").trim();
}

/** First character is a lowercase letter (works for accented letters without the regex u flag). */
function isLowerStart(t: string): boolean {
  const c = t.charAt(0);
  return c !== c.toUpperCase() && c === c.toLowerCase();
}

const RESPONSIBILITY_WORDS = /responsibilit|included|duties|achievements|projects|worked on/i;
const ROLE_WORDS =
  /\b(engineer|developer|analyst|manager|consultant|executive|lead|associate|designer|architect|administrator|specialist|officer|director|intern|scientist|marketer|recruiter|accountant|coordinator|representative|assistant|head|founder|owner|tester|programmer|trainee)\b/i;

function looksLikeTitleLine(line: string): boolean {
  const t = line.trim();
  return (
    t.length >= 2 &&
    t.length <= 80 &&
    !DATE_RANGE.test(t) &&
    !SECTION_HEADING.test(t) &&
    !/@|https?:|www\./i.test(t) &&
    !/^[\d\s()+.-]+$/.test(t) &&
    // A sentence, label or bullet is not a job title ("Key responsibilities included:").
    !/[:.]$/.test(t) &&
    !RESPONSIBILITY_WORDS.test(t) &&
    !/^[\s\-*\u2022\u00b7\u25aa\u25cf\u25cb\u25e6\u2013\u2014>]/.test(t) &&
    !isLowerStart(t) &&
    t.split(/\s+/).length <= 7
  );
}

/** Nearest line within 3 lines above `i` that carries a known role word; stops at a date line or
 *  section heading. A company-like line ("Tata Consultancy Services") has no role word and is never
 *  taken as the title, so no title is pushed when only a company is found. */
function titleFromPreviousLines(lines: string[], i: number): string {
  for (let k = i - 1; k >= 0 && k >= i - 3; k--) {
    const l = lines[k];
    if (DATE_RANGE.test(l) || SECTION_HEADING.test(l)) break;
    if (looksLikeTitleLine(l) && ROLE_WORDS.test(l)) return l;
  }
  return "";
}

/** Job titles and date ranges from lines like "Title - Company Jan 2020 - Present" or LinkedIn's
 *  "Company / Title / March 2021 - Present (3 years 9 months)". */
export function extractTimeline(lines: string[], now: Date = new Date()): { titles: string[]; ranges: Array<[number, number]> } {
  const titles: string[] = [];
  const ranges: Array<[number, number]> = [];
  for (let i = 0; i < lines.length; i++) {
    const m = lines[i].match(DATE_RANGE);
    if (!m) continue;
    const start = parseMonthIndex(m[1], now);
    const end = parseMonthIndex(m[2], now);
    // Education lines ("2014 - 2018") under an education heading are not jobs.
    let section = "";
    for (let j = i; j >= 0; j--) {
      if (SECTION_HEADING.test(lines[j])) {
        section = lines[j].toLowerCase();
        break;
      }
    }
    if (/education/.test(section)) continue;
    // End month is inclusive ("Jun 2018 - Dec 2019" is 19 months).
    if (start !== null && end !== null) ranges.push([start, end + 1]);
    const before = lines[i].slice(0, m.index).trim();
    let title = before.length > 2 ? titleFromBeforeDate(before) : "";
    if (!title && i > 0) title = titleFromPreviousLines(lines, i);
    title = cleanField(title, PROFILE_LIMITS.titleChars);
    if (title && looksLikeTitleLine(title)) titles.push(title);
  }
  return { titles: uniqueCaseless(titles, PROFILE_LIMITS.jobTitles), ranges };
}

/**
 * Rejoins what a PDF wrapped across two lines.
 *
 * Owner report 16 Dec: the stored profile held "Sys-" and "tem Design Basics." as two separate skills. Neither is a
 * skill and both are halves of one word - the PDF put "System Design Basics" over a line break and the hyphen came
 * with it. The section reader treats every line as one item, so the repair belongs here, before any line is read.
 *
 * Two shapes are joined, both unambiguous:
 *  - a word broken at a hyphen ("Sys-" + "tem Design Basics") - joined with no hyphen, because the hyphen was the
 *    break and not part of the word. A genuine compound broken this way ("front-" + "end") reads "frontend" after
 *    joining, which is the form a skills list would have stored anyway and is better than two fragments.
 *  - a date range broken after its dash ("Jan 2020 -" + "Present") - joined keeping the dash, so the range is still a
 *    range and the years it carries are still counted.
 * A hyphen with a space in front of it is a separator, not a break ("Languages -" + "Java"), and is left alone.
 */
export function joinBrokenLines(lines: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < lines.length; i++) {
    let line = lines[i];
    while (i + 1 < lines.length && /-$/.test(line)) {
      const next = lines[i + 1];
      const continuesWord = /[A-Za-z]-$/.test(line) && /^[a-z]/.test(next);
      const continuesRange = /\s-$/.test(line) && /^(present|current|now|today)\b/i.test(next);
      if (!continuesWord && !continuesRange) break;
      line = continuesWord ? line.slice(0, -1) + next : line + " " + next;
      i++;
    }
    out.push(line);
  }
  return out;
}

/**
 * The item-level twin of `joinBrokenLines`, for a skills list already stored in the database.
 *
 * Owner report 16 Dec, found on the live stored row: the list held "Google Cloud Plat-" and "form (GCP)." as two
 * adjacent items - one word broken over a PDF line break, stored before the line join existed. Cleaning each item on
 * its own drops the head (a token still hanging on its hyphen is debris) and keeps the tail, so the reader's list went
 * from two fragments to one meaningless one, "form (GCP)". A fragment that survives as a new artefact is worse than
 * the debris it replaced.
 *
 * So a trailing-hyphen item is joined to the next item before anything is stripped: "Google Cloud Plat-" plus
 * "form (GCP)." is "Google Cloud Platform (GCP).", which is a real skill and what the document says. Only a lowercase
 * continuation joins - a hyphen followed by a capital is a separator, not a broken word - and a fragment with nothing
 * to join to is still dropped by `cleanSkillItem`.
 */
export function joinBrokenSkillItems(items: string[]): string[] {
  const out: string[] = [];
  for (let i = 0; i < items.length; i++) {
    let item = items[i];
    while (i + 1 < items.length) {
      const next = items[i + 1].trim();
      // A word broken at a hyphen: the hyphen was the break, so it goes.
      if (/[A-Za-z]-$/.test(item.trim()) && /^[a-z]/.test(next)) {
        item = item.trim().slice(0, -1) + next;
        i++;
        continue;
      }
      // A bracketed list broken at a comma ("SQL (PostgreSQL" / "MySQL)"): the comma was the separator, so it comes
      // back - the two halves were one skill the line splitter cut in the middle of its brackets.
      if (unclosedBrackets(item) > 0) {
        item = item.trim() + ", " + next;
        i++;
        continue;
      }
      break;
    }
    out.push(item);
  }
  return out;
}

/** How many brackets an item opens and never closes. */
function unclosedBrackets(item: string): number {
  let depth = 0;
  for (const ch of item) {
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if ((ch === ")" || ch === "]" || ch === "}") && depth > 0) depth--;
  }
  return depth;
}

/**
 * The label in front of a list, which is a heading and not the first item.
 *
 * "Languages: Java, Python" inside a skills block is split on its commas, so the label used to travel into the
 * profile attached to the first skill ("Languages: Java"). Only category words are stripped, so an item that
 * legitimately contains a colon keeps it.
 *
 * Row 61, 20 Dec 2026: the strip was conditional and the live profile showed it. "Frameworks & Libraries: React" and
 * "Web: HTML5/CSS3" kept their labels while "Languages:" was stripped, and because the labelled item no longer matched
 * the bare "React" beside it, the same skill appeared twice in the list. Two shapes were missing rather than the rule
 * being wrong: a label naming two categories joined by "&", and the word "Web". Both are in the vocabulary now. The
 * list still grows by observation - a shape seen in a real profile - and an item that merely contains a colon
 * ("Node.js: Express") is untouched.
 */
const SKILL_LABEL_PREFIX =
  /^(?:(?:[A-Za-z][A-Za-z+/-]*\s*&\s*)?(?:(?:programming|technical|core|key|soft|other|additional|general|primary|secondary|frontend|front-end|backend|back-end|full[- ]stack|cloud|devops|testing|version control|web|mobile|data)\s+)?)(?:skills?|languages?|tools?|technologies|frameworks?|libraries|databases?|platforms?|operating systems?|os|ides?|others?|methodology|methodologies|concepts|interests|hobbies|certifications?|projects?|web)\s*:\s*/i;

/** Product names that really do start with a lowercase letter and are followed by a capitalised word. */
const MIXED_CASE_PREFIX =
  /^(?:iOS|iPadOS|macOS|watchOS|tvOS|iCloud|iMessage|iPhone|iPad|eCommerce|eLearning|eSports|jQuery|i18n|l10n)$/;

/**
 * One skill item, or null when what arrived is debris rather than a name.
 *
 * The rule is the owner's (16 Dec): better skills, not fewer. So this removes only what is structurally incomplete -
 * a bullet, a stray period, a label, an unjoined mid-word break - and never a short or unfamiliar token for being
 * short or unfamiliar. "R", "Go", "C++", "Vue" and "iOS App Development" all survive; "Sys-" and
 * "tem Design Basics." cannot.
 */
/**
 * Every skill, from every source, put through the same repairs before it is stored.
 *
 * Owner report 21 Dec, from a live profile: the stored list held "AWS (ECS, S3" and "Lambda)" beside a clean "AWS".
 * The document said "AWS (ECS, S3, Lambda)" on one line and the PDF wrapped it inside the parenthesis, so the section
 * reader saw two lines - and the line-level join repairs a hyphen break, not an open bracket. The item-level join
 * (joinBrokenSkillItems) already knows how to put a bracketed list back together, but it only ran when a stored row was
 * read, never when one was written, which is why the damage was on disk rather than only in memory.
 *
 * The shape decision: a parenthesised list stays ONE skill. "AWS (ECS, S3, Lambda)" is what the section splitter
 * already stores when the line is intact, so splitting here would make the same resume parse two different ways
 * depending on where the PDF happened to wrap, and the umbrella term is already in the taxonomy, so splitting would
 * also store "AWS" twice beside its own parts. One rule, one shape, whichever path produced the item.
 *
 * Separators are re-read with splitSkillList, which never splits inside brackets, so an item that arrives with a
 * comma at depth 0 ("Python, SQL") is still two skills, and all three bracket kinds, pipes, bullets and semicolons go
 * through that one function. A slash is deliberately not a separator: "HTML5/CSS3" is one skill.
 */
export function normalizeSkillItems(items: string[]): string[] {
  const out: string[] = [];
  for (const item of joinBrokenSkillItems(items)) {
    // An orphan tail: a closing bracket with no opener left, and nothing to join to. "GCP (Dataflow",
    // "Vertex AI)", "Rekognition)" is one parenthesis the PDF wrapped twice - the join closes it after the second
    // item, and the third is the remainder. It belongs inside the bracket the previous item just closed, so it is
    // spliced in before that bracket instead of being stored as a word ending in punctuation.
    const tail = String(item).trim().match(/^(.*?)([)\]}])$/);
    if (tail && opensBrackets(item) === 0) {
      const last = out[out.length - 1];
      if (last && last.endsWith(tail[2])) {
        out[out.length - 1] = `${last.slice(0, -1)}, ${tail[1].trim()}${tail[2]}`;
        continue;
      }
      // Nothing to splice into: the opener went with the head of the line ("VNet)" alone, where the document read
      // "Virtual Network (VNet)"). A closing bracket with no opener in its own item is debris, so it goes and the
      // word is kept - the alternative is storing a skill whose last character makes it match nothing.
      const trimmed = String(item).trim().replace(/[)\]}]+$/, "").trim();
      const cleaned = trimmed ? cleanSkillItem(trimmed) : null;
      if (cleaned) out.push(cleaned);
      continue;
    }
    for (const part of splitSkillList(item)) {
      const s = cleanSkillItem(part);
      if (s) out.push(s);
    }
  }
  return out;
}

/** Opening brackets in an item. With unclosedBrackets, it separates an orphan tail from a fresh item. */
function opensBrackets(item: string): number {
  return (String(item).match(/[({\[]/g) || []).length;
}

/**
 * The taxonomy's own words, keyed so case and punctuation cannot hide a match.
 *
 * A key drops everything that is not a letter, a digit or one of +# so that "Scikit-Learn", "scikit learn" and
 * "Scikit - learn" all compare equal. The taxonomy is the dictionary the repair is allowed to use, which keeps it
 * deterministic and free: no model, and no guessing at what a word was supposed to be.
 */
function skillKey(value: string): string {
  return String(value ?? "").toLowerCase().replace(/[^a-z0-9+#]/g, "");
}

const SKILL_TERM_KEYS = new Set(SKILLS_TAXONOMY.map(skillKey));

/** The taxonomy's own spelling for each key, so a repaired item is written the way the dictionary writes it. */
const SKILL_TERM_BY_KEY = new Map(SKILLS_TAXONOMY.map((term) => [skillKey(term), term]));

/** Words that introduce a skills list. A broken one ("Languag es:") is repaired so the label can then be stripped. */
/**
 * The single letters that are never a fragment: the two single-letter words in English ("a lot", "I think") and the
 * two single-letter skills ("R", "C"). The taxonomy carries "C#" and "Go" but neither "R" nor "C" on its own, so the
 * skills are named here rather than left to a lookup that would miss them.
 */
const SINGLE_LETTER_WORDS = new Set(["a", "i", "r", "c"]);

const SKILL_LABEL_WORDS = new Set([
  "skills", "skill", "languages", "language", "tools", "tool", "technologies", "technology", "frameworks",
  "framework", "libraries", "library", "databases", "database", "platforms", "platform", "concepts", "methodologies",
  "methodology", "os", "ides", "others", "certifications", "projects", "web", "interests", "hobbies", "operating",
  "programming", "technical", "core", "key", "soft", "data", "cloud", "devops", "testing", "mobile", "backend",
  "frontend",
]);

/**
 * A word the extractor split with a space, put back together - but only when the dictionary says what it was.
 *
 * Owner report 21 Dec, on the live profiles: "Scikit - learn", "Streamli t", "K - Means", "canvas - based scrubbers",
 * "complex SQ L", "Languag es: Python", "O rCAD" and "Python (NumPy )" were stored as skills. The PDF has the word
 * whole; the extraction puts a space where the line broke, or where it read the hyphen as a gap, and a skill with a
 * space inside the word matches nothing. Measured against every stored item on 21 Dec (512 distinct items, 770 rows,
 * 43 profiles): these rules change exactly those nine items and nothing else.
 *
 * The rules, in order, and why each is safe:
 *   1. " - " between two words is a hyphen when neither side is a skill on its own. A dash used as a list separator
 *      has a skill on at least one side ("Python - Advanced"), so that case is left alone.
 *   2. A one- or two-letter fragment joins its neighbour only when the join makes a taxonomy term or a list label.
 *      "SQ L" -> "SQL" and "Languag es:" -> "Languages:" are repaired; "REST API" and "Meta Ads" are untouched,
 *      because neither side is a fragment and the pair is already a phrase the taxonomy knows.
 *   3. A lone lowercase letter after a word of three or more letters is that word's tail: "Streamli t" -> "Streamlit".
 *      The other end of the same break joins too, but only when the lone letter is a CAPITAL that is neither a word
 *      ("a lot" stays two words) nor a skill on its own ("R", "C"): "O rCAD" -> "OrCAD". A capitalised single letter
 *      at the end is left alone, so "Model X" survives.
 *   4. A space in front of a closing bracket goes: "Python (NumPy )" -> "Python (NumPy)".
 */
export function repairSplitWords(item: string): string {
  let t = String(item ?? "");
  // Only the simple shape is touched: exactly one " - " in the item. Anything else is left as it came.
  const dashParts = t.split(/\s+-\s+/);
  if (dashParts.length === 2) {
    const [left, right] = dashParts;
    // A dash is a separator when either side is a skill on its own ("Python - Advanced"), and a hyphen when neither is.
    if (!SKILL_TERM_KEYS.has(skillKey(left)) && !SKILL_TERM_KEYS.has(skillKey(right))) t = `${left}-${right}`;
  }
  if (SKILL_TERM_KEYS.has(skillKey(t))) return t;
  let tokens = t.split(/\s+/).filter(Boolean);
  let joinedSomething = true;
  while (joinedSomething) {
    joinedSomething = false;
    for (let i = 0; i < tokens.length - 1; i++) {
      const a = tokens[i];
      const b = tokens[i + 1];
      const aCore = a.replace(/:$/, "");
      const bCore = b.replace(/:$/, "");
      if (aCore.length > 2 && bCore.length > 2) continue;
      if (!/^[A-Za-z.+#]+$/.test(aCore.replace(/^\(/, "")) || !/^[A-Za-z.+#]+$/.test(bCore)) continue;
      const merged = a + b;
      const makesTerm = SKILL_TERM_KEYS.has(skillKey(merged));
      const makesLabel = SKILL_LABEL_WORDS.has(merged.toLowerCase().replace(/:$/, ""));
      // A single letter is the tail of its neighbour when the join makes a term ("SQ L" -> "SQL"). A two-letter side is
      // only a fragment when the join makes a list label ("Languag es:" -> "Languages:"), so "Power BI" stays two words.
      const oneLetterTail = aCore.length === 1 || bCore.length === 1;
      if (!(oneLetterTail && makesTerm) && !makesLabel) continue;
      tokens = [...tokens.slice(0, i), merged, ...tokens.slice(i + 2)];
      joinedSomething = true;
      break;
    }
  }
  t = tokens.join(" ");
  t = t.replace(/\b([A-Za-z]{3,}) ([a-z])\b/g, "$1$2");
  // The other end of the same break: a lone letter in front of a word that starts lowercase ("O rCAD" -> "OrCAD").
  // A single letter that is a skill on its own ("R", "C") is left where it is, and a capitalised tail ("Model X")
  // is untouched by the rule above.
  const leading = t.split(/\s+/).filter(Boolean);
  // A capital in the middle of the second token is what marks a broken word ("rCAD"), not an ordinary word that
  // follows a one-letter skill or a sentence opener. Without that mark the join invents strings: "R studio" ->
  // "Rstudio", "I think" -> "Ithink", "P roducing" -> "Producing".
  if (leading.length > 1 && /^[A-Z]$/.test(leading[0]) && !SINGLE_LETTER_WORDS.has(leading[0].toLowerCase()) &&
      !SKILL_TERM_KEYS.has(skillKey(leading[0])) && /^[a-z]/.test(leading[1]) && leading[1].length >= 3 &&
      /[A-Z]/.test(leading[1].slice(1))) {
    t = [leading[0] + leading[1], ...leading.slice(2)].join(" ");
  }
  // A space that landed in front of a closing bracket is the same extraction gap ("Python (NumPy )").
  return t.replace(/\s+([)\]])/g, "$1");
}

export function cleanSkillItem(raw: string): string | null {
  let t = repairSplitWords(
    String(raw ?? "")
      .replace(/^[\s\-*\u2022\u00b7\u25aa\u25cf\u25cb\u25e6\u2013\u2014>]+/, "")
      .trim()
  );
  for (let pass = 0; pass < 2; pass++) t = t.replace(SKILL_LABEL_PREFIX, "").trim();
  if (!t) return null;
  // A word still hanging on its hyphen is the first half of something the join above could not see.
  if (/[A-Za-z]-$/.test(t)) return null;
  t = t.replace(/[\s.,;:!?\u2022\u00b7|\u2013\u2014]+$/, "").trim();
  if (!/[A-Za-z]/.test(t)) return null;
  if (SECTION_HEADING.test(t)) return null;
  // A heading that arrived without its colon is a heading, not a skill (row 61, 21 Dec).
  if (BARE_SKILL_HEADING.test(t)) return null;
  // Trailing debris: a continuation marker or a trailing "etc" is the block talking, not a skill name. Stripped after
  // the punctuation pass above so "React (contd.)" and "Python etc." both land on the bare word.
  t = t
    .replace(/\s*\((?:contd?\.?|continued)\)$/i, "")
    .replace(/\s*(?:\.{2,}|\u2026)$/, "")
    .replace(/\s+(?:etc|and more|and so on)\.?$/i, "")
    .replace(/[\s.,;:!?\u2022\u00b7|\u2013\u2014]+$/, "")
    .trim();
  if (!t) return null;
  // A stray space inside a word ("P ython", "m usic") is an extraction artifact, not a two-word skill. The repair is
  // anchored to the dictionary like every other join in this file: it fires only when the joined form is a term the
  // taxonomy knows, and it writes the taxonomy's own spelling back. Without that anchor the rule invented strings -
  // "R studio" became "Rstudio", "C sharp" became "Csharp", "I think" became "Ithink" - none of which is a skill, and
  // the damage was stored rather than repaired.
  //
  // Measured 21 Dec: the old form of this rule changed 0 of the 512 distinct stored items, which is exactly why it went
  // unnoticed. Stored data cannot show this class: a repair that works leaves no trace, and neither does the damage,
  // because the input never made it through intact. The exposure is at the input, so the anchor is the only thing that
  // makes the rule safe to keep.
  const leadCapital = t.match(/^([A-Z]) ([a-z]{2,})([\s\S]*)$/);
  if (leadCapital) {
    const canonical = SKILL_TERM_BY_KEY.get(skillKey(leadCapital[1] + leadCapital[2]));
    if (canonical) t = `${canonical}${leadCapital[3]}`;
  }
  // The second half of a split word: a short lowercase fragment in front of a capitalised word.
  const words = t.split(/\s+/);
  if (words.length >= 2 && /^[a-z]{1,4}$/.test(words[0]) && !MIXED_CASE_PREFIX.test(words[0]) && /^[A-Z]/.test(words[1])) {
    return null;
  }
  return t;
}

function sectionLines(lines: string[], heading: RegExp, maxLines = 30): string[] {
  const idx = lines.findIndex((l) => heading.test(l));
  if (idx < 0) return [];
  const out: string[] = [];
  for (let i = idx + 1; i < lines.length && out.length < maxLines; i++) {
    if (SECTION_HEADING.test(lines[i])) break;
    out.push(lines[i]);
  }
  return out;
}

/**
 * "Top Skills" (LinkedIn) and "Skills" sections: one per line or comma/pipe separated.
 *
 * Two repairs happen before the list is read (owner report 16 Dec): the lines are joined where a PDF broke a word,
 * and each item is cleaned of its label, bullets and stray punctuation by `cleanSkillItem`. A skills heading that
 * carries its list on the same line ("Skills: Java, Python") is read as well - until now that line matched no
 * heading, so a resume written that way had its whole skills list dropped.
 */
/**
 * Splits a skills line on its separators, but never inside brackets.
 *
 * Owner report 16 Dec, measured on the live profile: "SQL (PostgreSQL, MySQL)" arrived as two skills, "SQL (PostgreSQL"
 * and "MySQL)", because every comma was a separator - including the one inside the parentheses that names the two
 * databases. The bracket depth is the whole rule: at depth 0 a comma, pipe, bullet or semicolon starts a new item, and
 * inside brackets nothing does.
 */
export function splitSkillList(line: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let current = "";
  for (const ch of line) {
    if (ch === "(" || ch === "[" || ch === "{") depth++;
    else if ((ch === ")" || ch === "]" || ch === "}") && depth > 0) depth--;
    if (depth === 0 && (ch === "," || ch === "|" || ch === "\u2022" || ch === "\u00b7" || ch === ";")) {
      out.push(current);
      current = "";
      continue;
    }
    current += ch;
  }
  out.push(current);
  return out;
}

export function extractSectionSkills(lines: string[]): string[] {
  const joined = joinBrokenLines(lines);
  const inline = joined
    .map((l) => l.match(/^(?:technical |core |key |top )?skills\s*:\s*(.+)$/i))
    .filter((m): m is RegExpMatchArray => Boolean(m && m[1].trim()))
    .map((m) => m[1]);
  const raw = [
    // LinkedIn exports list at most 3 top skills; its side column has no heading after
    // them, so reading further would pull in the name and headline of the main column.
    ...sectionLines(joined, /^top skills\s*:?$/i, 3),
    ...sectionLines(joined, /^(skills|technical skills|key skills|core skills)\s*:?$/i, 15),
    ...inline,
  ];
  const usable = (parts: string[]): string[] => {
    const out: string[] = [];
    for (const part of parts) {
      const s = cleanSkillItem(cleanField(part, PROFILE_LIMITS.skillChars));
      if (s && s.length <= 40 && s.split(/\s+/).length <= 4 && !DATE_RANGE.test(s)) out.push(s);
    }
    return out;
  };
  const items: string[] = [];
  for (const line of raw) {
    const bracketed = usable(splitSkillList(line));
    if (bracketed.length > 0) {
      items.push(...bracketed);
      continue;
    }
    // An unclosed bracket leaves the depth above zero to the end of the line, so the depth-aware split
    // yields one over-long item and the filter drops it: a line like "Java (Spring Boot, Python, Go,
    // Rust, Docker" would lose all five skills, where it used to lose one and keep four. When nothing
    // survives, split the line the plain way - the short unclosed case ("SQL (PostgreSQL, MySQL") still
    // comes back whole, because there its single item survives.
    items.push(...usable(line.split(/[,|\u2022\u00b7;]/)));
  }
  return items;
}

/**
 * A value counts as a location only when it names a place: the first segment has to be a city the geo registry
 * knows, or the whole value has to be a single country. A title-cased comma pair is not evidence of a place, and the
 * shape test alone stored "SQL, MS Excel", "English, Hindi" and "Proveer Consulting, Virtual" as people's locations.
 * Those values feed location scoring, so a wrong one moves jobs in and out of a person's feed without anyone seeing
 * it. Null is the answer when no line names a place: a null location costs the person the location fit, a wrong one
 * costs them jobs they never see. (CM bug checklist row 34, 11 Dec 2026.)
 */
export function placeName(value: unknown): string | null {
  // The rule lives in one place now (row 34, 20 Dec): the Resume page's parser needs the same check, and it cannot
  // import this module without a cycle. Re-exported here so every existing caller keeps working.
  return sharedPlaceName(value);
}

/** Location ("City, Region[, Country]") near the top and the headline right above it. */
export function extractLocationAndHeadline(lines: string[]): { location: string | null; headline: string | null } {
  const found = findLocationLine(lines);
  if (!found) return { location: null, headline: null };
  const prev = found.index > 0 ? lines[found.index - 1] : "";
  const headline = prev && isHeadlineCandidate(prev) ? cleanField(prev, PROFILE_LIMITS.titleChars) : null;
  return { location: found.place, headline };
}

/**
 * The line above the location is a headline only when it names a role.
 *
 * Measured profile, 19 Dec 2026: preferredRoles came back as ["Bhubaneswar"] with no job titles. The header block
 * was a bare city line above the country line. The city was not in the registry, so the scan fell through to the
 * country, and the line above it - the city itself - was taken as the headline and split into a preferred role. A
 * place in someone's roles steers their whole feed to jobs they cannot take, so the candidate has to look like a role:
 *  - a place is never a headline, whatever the registry knows about it;
 *  - a one-word candidate has to carry a role word ("Manager", "Engineer"), because a bare title-cased word is far
 *    more often the next line of the address block than a job title. Multi-word candidates are unchanged.
 */
function isHeadlineCandidate(line: string): boolean {
  if (!looksLikeTitleLine(line)) return false;
  if (placeName(line)) return false;
  // A contact line sits in the same header block and passes every shape test above: "CONTACT NO: 0917 123 4567" is
  // five words, starts with a capital and ends in a digit. A label or a phone-length digit run is not a role.
  if (/^\s*(?:contact|phone|mobile|tel|telephone|email|e-mail|address|whatsapp)\b/i.test(line)) return false;
  if (/\d{6,}/.test(line)) return false;
  return line.trim().split(/\s+/).length >= 2 || ROLE_WORDS.test(line);
}

const DEGREE = /\b(bachelor|master|b\.?\s?tech|m\.?\s?tech|b\.?e\b|m\.?e\b|b\.?sc|m\.?sc|b\.?s\b|m\.?s\b|b\.?a\b|m\.?a\b|bca|mca|mba|bba|ph\.?d|doctorate|diploma|associate'?s? degree|high school|class xii|hsc|ssc)/i;
const INSTITUTION = /\b(university|institute|college|school|academy|iit|nit|iiit|iim)\b/i;

export function extractEducation(lines: string[]): OnboardingResumeEducation[] {
  // A CV heads this block "Education", "Educational Background", "Educational Qualifications" or "Academics" about
  // equally often; only the first was read, so a bio-data CV's whole education block was invisible.
  const section = sectionLines(lines, /^(?:education|educational background|educational qualifications|academic background|academics|qualifications)\s*:?$/i, 20);
  const out: OnboardingResumeEducation[] = [];
  for (let i = 0; i < section.length && out.length < PROFILE_LIMITS.education; i++) {
    const line = section[i];
    if (!DEGREE.test(line)) continue;
    const years = line.match(/\b(?:19|20)\d{2}\b/g) || [];
    const degree = cleanField(line.replace(/[·(]*\s*\(?\b(?:19|20)\d{2}\b.*$/, "").replace(/[·,\s-]+$/, ""), PROFILE_LIMITS.eduChars);
    const prev = i > 0 ? section[i - 1] : "";
    const next = i + 1 < section.length ? section[i + 1] : "";
    const institution = INSTITUTION.test(prev) && !DEGREE.test(prev) ? prev : INSTITUTION.test(next) && !DEGREE.test(next) ? next : "";
    if (degree) {
      out.push({
        degree,
        institution: cleanField(institution, PROFILE_LIMITS.eduChars),
        year: years.length > 0 ? years[years.length - 1] : "",
      });
    }
  }
  return out;
}

/** Splits a headline like "Senior Data Analyst at Acme | Ex-Beta" into role phrases. */
export function rolesFromHeadline(headline: string | null | undefined): string[] {
  if (!headline) return [];
  return headline
    .split(/\s*\|\s*|\s*·\s*|\s*•\s*/)
    .slice(0, 3)
    // "Senior Data Analyst at Acme" -> "Senior Data Analyst" (never keep the employer)
    .map((p) => p.split(/\s+(?:at|@)\s+|\s+-\s+|,/i)[0])
    .map((p) => cleanField(p, 80))
    .filter((p) => p.length >= 3 && p.length <= 60 && /[a-z]/i.test(p) && !/^(ex|former|open to)\b/i.test(p));
}

/**
 * The education list on its way into the database, cleaned the way the parse cleans it.
 *
 * The onboarding parse has run its education entries through this rule since the field was added: a placeholder
 * degree is not an entry, an institution that is a placeholder is no institution, the year is the four digits and
 * nothing else, and the list is capped. The two raw writers - the Resume page's save and /api/resume/profile -
 * stored whatever they were given, so the same reader could hold two shapes of the same fact depending on which
 * surface saved them (divergence cell, 20 Dec). The onboarding behaviour is the reference here, not an invention.
 */
export function cleanEducationEntry<T extends Record<string, any>>(entry: T): T {
  return {
    ...entry,
    degree: cleanField(entry.degree, PROFILE_LIMITS.eduChars),
    institution: PLACEHOLDER.test(String(entry.institution || "")) ? "" : cleanField(entry.institution, PROFILE_LIMITS.eduChars),
    year: (String(entry.year || "").match(/\b(?:19|20)\d{2}\b/) || [""])[0],
  } as T;
}

/**
 * The same rule as a reader: every entry cleaned, placeholder degrees dropped, capped - and the fields this rule does
 * not own (an entry's id, a field of study the reader typed) carried through untouched.
 *
 * Added 20 Dec for row 215's third pair. The ranker has always cleaned education through `finalize`, and since the
 * writers clean too, the reader was the last path showing "University / College" to a person as their school. Reading
 * is not a reason to keep a different rule; it is the reason to use this one, which is why the extra fields survive.
 */
export function educationForRead<T extends Record<string, any>>(input: unknown): T[] {
  const list = Array.isArray(input) ? input : [];
  return list
    .filter((e): e is T => Boolean(e) && typeof e === "object")
    .map((e) => cleanEducationEntry(e))
    .filter((e) => e.degree && !PLACEHOLDER.test(String(e.degree)))
    .slice(0, PROFILE_LIMITS.education);
}

export function educationForStorage(input: unknown): OnboardingResumeEducation[] {
  return educationForRead<Record<string, any>>(input).map((e) => ({
    degree: String(e.degree),
    institution: String(e.institution || ""),
    year: String(e.year || ""),
  }));
}

/**
 * The parse's roles, cleaned into the stored shape. An entry with neither a role nor an employer is not a job and is
 * dropped rather than stored as an empty row; everything else keeps the dates the parser read, because the years-of-
 * experience calculation and the /profile rows both read them.
 */
function experienceForStorage(input: unknown): OnboardingResumeExperience[] {
  if (!Array.isArray(input)) return [];
  const out: OnboardingResumeExperience[] = [];
  for (const raw of input) {
    if (!raw || typeof raw !== "object") continue;
    const e = raw as Record<string, unknown>;
    const role = cleanField(String(e.role || ""), PROFILE_LIMITS.titleChars);
    const company = cleanField(String(e.company || ""), PROFILE_LIMITS.titleChars);
    if (!role && !company) continue;
    const location = typeof e.location === "string" ? cleanField(e.location, PROFILE_LIMITS.locationChars) : "";
    const bullets = Array.isArray(e.bullets)
      ? e.bullets
          .map((b) => cleanField(String(b || ""), PROFILE_LIMITS.eduChars))
          .filter(Boolean)
          .slice(0, PROFILE_LIMITS.bulletsPerRole)
      : [];
    out.push({
      role,
      company,
      startDate: cleanField(String(e.startDate || ""), 40),
      endDate: cleanField(String(e.endDate || ""), 40),
      ...(location ? { location } : {}),
      bullets,
    });
    if (out.length >= PROFILE_LIMITS.experience) break;
  }
  // Newest first, established HERE and not at trim time: nothing upstream promises an order (the parser and the model
  // each emit document order, which for some resumes is oldest-first), and two things downstream depend on this one:
  // /profile lists the roles in this order, and trimToByteCap drops from the END, which it can only call "the oldest"
  // because this sort made it true. The tie-break is role then company, so the same input always yields the same order
  // and a re-parse of an unchanged resume cannot reshuffle a stored profile.
  out.sort((a, b) => {
    const ka = experienceStartKey(a);
    const kb = experienceStartKey(b);
    if (ka !== kb) return kb - ka;
    const byRole = (a.role || "").localeCompare(b.role || "");
    if (byRole !== 0) return byRole;
    const byCompany = (a.company || "").localeCompare(b.company || "");
    if (byCompany !== 0) return byCompany;
    // The key has to be TOTAL, or the order falls through to Array.sort's stability - which preserves the input order,
    // and the input order is the thing this sort exists to stop depending on. Two entries an AI emitted with the same
    // month, title and employer are narrow but possible, so the end date and the place finish the key.
    const ea = experienceMonthKey(a.endDate, Number.NEGATIVE_INFINITY);
    const eb = experienceMonthKey(b.endDate, Number.NEGATIVE_INFINITY);
    if (ea !== eb) return eb - ea;
    return (a.location || "").localeCompare(b.location || "");
  });
  return out;
}

/**
 * The sort key for one stored role: the month its start date names, or -Infinity when the date cannot be read, so an
 * undated role sorts last rather than claiming to be the newest.
 *
 * Deliberately NO fallback to the end date: a role whose start could not be read would then sort by its end and could
 * outrank a genuinely older role, which also protects it from the trim while the older real role is dropped. A broken
 * start means "we do not know how old this is", and unknown sorts last.
 */
function experienceStartKey(e: OnboardingResumeExperience): number {
  return experienceMonthKey(e.startDate, Number.NEGATIVE_INFINITY);
}

/** One stored date as a month index, or `fallback` when it cannot be read. */
function experienceMonthKey(date: string | undefined, fallback: number): number {
  const month = candidateMonthIndex(String(date || ""), new Date());
  return month !== null ? month : fallback;
}

/**
 * Keep the stored profile inside `maxJsonBytes`, dropping WHOLE units in order of what a reader and the scorer lose
 * least by losing.
 *
 * The cap used to trim skills only, which was sufficient while the profile had no experience: the other five fields
 * cannot reach 32,768 characters between them. Experience can - ten roles of eight bullets is up to 16,000 characters of
 * bullets alone before any escaping, and JSON escaping doubles a quote-heavy string - so the cap needed a second thing
 * to cut. The order is: bullets from the last role backwards, then whole roles from the oldest end, then skills.
 *
 * Never a truncated string: half a bullet reads as a sentence that stops mid-word, and a role with a chopped title is
 * worse than no role. A unit is either there in full or gone.
 */
function trimToByteCap(out: OnboardingResumeProfile, maxBytes: number): void {
  const size = () => JSON.stringify(out).length;
  const experience = out.experience ?? [];
  if (size() <= maxBytes) return;
  // 1. Bullets, newest role last. They are the longest strings and the least load-bearing: the role, the employer and
  // the dates are what /profile shows and what the years calculation reads.
  for (let i = experience.length - 1; i >= 0 && size() > maxBytes; i--) {
    while (experience[i].bullets.length > 0 && size() > maxBytes) experience[i].bullets.pop();
  }
  // 2. Whole roles from the end of the list, which the storage order above made the oldest end. At the production cap
  // this branch cannot fire: with every bullet gone the rest of the profile is about 21,400 against a cap of 32,768
  // (experience 10 x 620 x 2 + structure = about 8,800; skills 4,800; jobTitles 2,400; education 4,400; preferredRoles
  // 800; location 240). It is here because that sum depends on every cap holding - raise bullets from 8 to 20, or the
  // title cap from 120, and the loop can exhaust its bullets and still be over the cap, and the outcome has to be
  // defined rather than described in a comment. The cell exercises it with a small cap instead of a raised one.
  while (experience.length > 0 && size() > maxBytes) experience.pop();
  if (experience.length === 0) delete out.experience;
  // 3. Skills last, which is the only thing the cap used to cut.
  while (out.skills.length > 0 && size() > maxBytes) out.skills.pop();
}

/**
 * The byte cap, for a cell that has to reach the whole-role branch without raising a production cap.
 *
 * `trimToByteCap` itself is unexported and takes its cap as a required argument, so the only production call site is
 * finalize, which passes `PROFILE_LIMITS.maxJsonBytes`. This seam exists because the branch that drops whole roles
 * cannot fire at the production cap (the sum is in trimToByteCap) and a branch no cell reaches is a branch nobody has
 * run. Nothing in src calls it.
 */
export function trimProfileForTest(profile: OnboardingResumeProfile, maxBytes: number): void {
  trimToByteCap(profile, maxBytes);
}

function finalize(p: OnboardingResumeProfile): OnboardingResumeProfile {
  const out: OnboardingResumeProfile = {
    jobTitles: uniqueCaseless(p.jobTitles.map((t) => cleanField(t, PROFILE_LIMITS.titleChars)), PROFILE_LIMITS.jobTitles),
    // Every source lands here, so the repairs live here: a bracket the PDF wrapped is put back together before it
    // can be stored, not only when the row is read again (see normalizeSkillItems).
    skills: uniqueCaseless(normalizeSkillItems(p.skills).map((s) => cleanField(s, PROFILE_LIMITS.skillChars)), PROFILE_LIMITS.skills),
    yearsOfExperience:
      typeof p.yearsOfExperience === "number" && Number.isFinite(p.yearsOfExperience)
        ? Math.min(PROFILE_LIMITS.maxYears, Math.max(0, Math.round(p.yearsOfExperience * 10) / 10))
        : null,
    education: educationForStorage(p.education),
    location: placeName(p.location),
    preferredRoles: uniqueCaseless(p.preferredRoles.map((r) => cleanField(r, 80)), PROFILE_LIMITS.preferredRoles),
  };
  // Only when the parse actually carried roles: no key is the honest "nothing to store", and an empty array would make
  // a parse that found nothing look like a parse that was asked and answered.
  const experience = experienceForStorage(p.experience);
  if (experience.length > 0) out.experience = experience;
  trimToByteCap(out, PROFILE_LIMITS.maxJsonBytes);
  return out;
}

/**
 * candidate_profiles stores experience dates as "YYYY-MM" (the Resume page's own format), which parseMonthIndex
 * does not read: it takes "Jan 2020", "01/2020" or "2020" because that is what the AI extraction returns.
 */
function candidateMonthIndex(token: string, now: Date): number | null {
  const m = token.trim().match(/^((?:19|20)\d{2})-(\d{1,2})$/);
  if (m) {
    const month = Number(m[2]);
    if (month >= 1 && month <= 12) return Number(m[1]) * 12 + (month - 1);
    return null;
  }
  return parseMonthIndex(token, now);
}

/**
 * A row inside experience_json that is really a degree, not a job.
 *
 * The Resume page writes what the resume editor holds, and an education entry can land in experience_json: on a
 * measured account a "B.Tech" row with 2014-2018 dates sat beside the real jobs. Counting it as employment merged the
 * ranges into one run from 2014 and produced 12.6 years for a resume that says 8.4, and put "B.Tech" in the titles
 * that feed the level and field readings. Structural keys decide first (an education-only shape is decisive), then the
 * degree words, and the narrow set here deliberately excludes the two-letter forms ("MS", "BA") that real job titles
 * use - "MS Dynamics Developer" is a job.
 */
const EDUCATION_ENTRY = /\b(bachelor'?s?|master'?s?|b\.?\s?tech|m\.?\s?tech|b\.?e\b|m\.?e\b|b\.?sc|m\.?sc|bca|mca|mba|bba|ph\.?d|doctorate|diploma|high school|class xii|hsc|ssc)\b/i;

function isEducationEntry(e: Record<string, any>): boolean {
  if (e.degree || e.institution || e.school || e.university || e.fieldOfStudy) return true;
  return EDUCATION_ENTRY.test(String(e.role || e.title || ""));
}

/**
 * The same signals, mapped from a confirmed candidate_profiles row.
 *
 * The Resume page and onboarding Step 2 are two doors onto one resume, and until now only the onboarding door
 * reached ranking. This maps the other door onto the identical shape, so a resume uploaded on the Resume page
 * ranks the same way: skills as skills, the headline and each experience role as titles, years from the dates.
 * Pure. Returns an empty profile when the row carries nothing usable, which the caller reads as "no resume".
 */
export function profileFromCandidateRow(
  row: { skills?: unknown; headline?: unknown; location?: unknown; experience_json?: unknown; education_json?: unknown } | null | undefined,
  now: Date = new Date()
): OnboardingResumeProfile {
  if (!row || typeof row !== "object") return { ...EMPTY_RESUME_PROFILE };

  const skills = Array.isArray(row.skills) ? row.skills.filter((s): s is string => typeof s === "string") : [];
  const experience = Array.isArray(row.experience_json)
    ? row.experience_json
        .filter((e): e is Record<string, any> => Boolean(e) && typeof e === "object")
        .filter((e) => !isEducationEntry(e))
    : [];
  const titles = experience.map((e) => String(e.role || "")).filter((t) => t && !PLACEHOLDER.test(t));

  const ranges: Array<[number, number]> = [];
  for (const e of experience) {
    const start = candidateMonthIndex(String(e.startDate || ""), now);
    const end = candidateMonthIndex(String(e.endDate || "") || "present", now);
    if (start !== null && end !== null) ranges.push([start, end + 1]);
  }

  const education = Array.isArray(row.education_json)
    ? row.education_json
        .filter((e): e is Record<string, any> => Boolean(e) && typeof e === "object")
        .map((e) => ({ degree: String(e.degree || ""), institution: String(e.institution || ""), year: String(e.year || "") }))
    : [];

  const headline = row.headline ? String(row.headline) : null;

  return finalize({
    jobTitles: titles,
    skills,
    yearsOfExperience: yearsFromRanges(ranges),
    education,
    location: row.location ? String(row.location) : null,
    preferredRoles: [...rolesFromHeadline(headline), ...titles.slice(0, 2)],
    // The same entries the titles and the years above were read from, so a profile read back out of the row carries
    // what the row holds. finalize cleans them into the stored shape and omits the key when there are none.
    experience: experience as OnboardingResumeExperience[],
  });
}

/** True when the profile carries at least one signal ranking can use. */
export function hasProfileSignal(p: OnboardingResumeProfile | null | undefined): boolean {
  /* Education counts (19 Dec 2026). A bio-data CV carries a degree, a date of birth, languages and strengths and no
     employment history at all; without this it was "no resume signal", so a real resume was told it was not a resume.
     A degree is also what the field and level readings use, so a profile with one is a profile ranking can read. */
  return Boolean(
    p &&
      (p.jobTitles.length > 0 ||
        p.skills.length > 0 ||
        p.preferredRoles.length > 0 ||
        p.yearsOfExperience !== null ||
        p.education.length > 0)
  );
}

function toLines(text: string): string[] {
  return text
    .split(/\r?\n/)
    .map((l) => l.replace(/\s+/g, " ").trim())
    .filter(Boolean);
}

/**
 * The reader's own contact details, read from the same parse that produces the ranking profile.
 *
 * Kept out of OnboardingResumeProfile on purpose: that row is ranking-only and must stay contact-free
 * (see the file header). This is the one place the onboarding door can hand the email and phone to
 * candidate_profiles, which is where the Resume page door already stores them - main's decision, 21 Dec,
 * so the two doors stop producing different profiles from the same document. Nothing else is returned:
 * no name, no location, no raw text.
 */
export function extractResumeContact(text: string): { email: string; phone: string } {
  try {
    const parsed = parseResumeText(text || "");
    const email = String(parsed.profile?.email || "").trim();
    const phone = String(parsed.profile?.phone || "").trim();
    return { email, phone };
  } catch {
    return { email: "", phone: "" };
  }
}

/** Deterministic parse. Never throws; returns an empty profile on unreadable input. */
export function parseResumeProfileRules(text: string, now: Date = new Date()): OnboardingResumeProfile {
  // Joined before anything reads them, so the timeline and education see the same whole words the skills do.
  // Markdown structure goes first, for the same reason parseResumeText strips it: a .md resume's markers are
  // syntax, not content, and the timeline and skills must not read them as words.
  const lines = joinBrokenLines(toLines(stripMarkdownForParsing(text || "")));
  if (lines.length === 0) return { ...EMPTY_RESUME_PROFILE };

  let base: CandidateProfile | null = null;
  try {
    base = parseResumeText(text).profile;
  } catch {
    base = null;
  }

  const { titles, ranges } = extractTimeline(lines, now);
  const { location, headline } = extractLocationAndHeadline(lines);
  const education = extractEducation(lines);
  const skills = [...extractSectionSkills(lines), ...(base?.skills || [])];

  const preferredRoles = [...rolesFromHeadline(headline), ...titles.slice(0, 2)];

  return finalize({
    jobTitles: titles,
    skills,
    yearsOfExperience: yearsFromRanges(ranges),
    education:
      education.length > 0
        ? education
        : (base?.education || []).map((e) => ({ degree: e.degree, institution: e.institution, year: e.year })),
    location: location || base?.location || null,
    preferredRoles,
    // The same parse the skills above come from (base), not a second extraction: `parseResumeText` already produces
    // WorkExperienceItem[] and this path was throwing that half away. When the rules read no roles, the key stays absent.
    experience: base?.experience,
  });
}

/**
 * The two evidence sets, unioned: one entry per (role, company), with the model enriching a role both sides found.
 *
 * The key is case- and whitespace-insensitive, because the same job arrives as "Backend  Engineer" from one side and
 * "backend engineer" from the other. Where both sides have the role, the model's bullets and dates win where it has
 * them and the rules' fill where it does not - the rule is fuller evidence, not "prefer the model" and not "prefer the
 * rules". A role only one side found is kept as that side wrote it.
 *
 * Order is not decided here: finalize sorts the stored list newest first, and the trim depends on that order.
 */
function mergeExperience(
  rulesEntries: OnboardingResumeExperience[] | undefined,
  aiEntries: Array<Record<string, any>>
): OnboardingResumeExperience[] | undefined {
  const keyOf = (e: { role?: unknown; company?: unknown }) =>
    `${String(e.role || "").trim().toLowerCase().replace(/\s+/g, " ")}|${String(e.company || "").trim().toLowerCase().replace(/\s+/g, " ")}`;
  const merged = new Map<string, any>();
  for (const entry of rulesEntries ?? []) merged.set(keyOf(entry), entry);
  for (const entry of aiEntries) {
    if (!entry || typeof entry !== "object") continue;
    const key = keyOf(entry);
    const existing = merged.get(key);
    if (!existing) {
      merged.set(key, entry);
      continue;
    }
    merged.set(key, {
      ...existing,
      role: entry.role || existing.role,
      company: entry.company || existing.company,
      startDate: entry.startDate || existing.startDate,
      endDate: entry.endDate || existing.endDate,
      location: entry.location || existing.location,
      bullets: Array.isArray(entry.bullets) && entry.bullets.length > 0 ? entry.bullets : existing.bullets,
    });
  }
  const out = [...merged.values()];
  return out.length > 0 ? out : undefined;
}

/**
 * Merges the AI extraction (CandidateProfile shape from the resume_extraction operation)
 * over the rules result. AI wins where it has values; rules fill the gaps.
 */
export function mergeAiProfile(
  ai: Partial<CandidateProfile> | null | undefined,
  rules: OnboardingResumeProfile,
  now: Date = new Date()
): OnboardingResumeProfile {
  if (!ai || typeof ai !== "object") return rules;
  const exp = Array.isArray(ai.experience) ? ai.experience.filter((e) => e && typeof e === "object") : [];
  const aiTitles = exp.map((e) => String(e.role || "")).filter((t) => t && !PLACEHOLDER.test(t));
  const aiRanges: Array<[number, number]> = [];
  for (const e of exp) {
    const s = parseMonthIndex(String(e.startDate || ""), now);
    const en = parseMonthIndex(String(e.endDate || "") || "present", now);
    if (s !== null && en !== null) aiRanges.push([s, en + 1]);
  }
  const aiSkills = Array.isArray(ai.skills) ? ai.skills.map((s) => String(s || "")) : [];
  const aiEdu = Array.isArray(ai.education)
    ? ai.education
        .filter((e) => e && typeof e === "object")
        .map((e) => ({ degree: String(e.degree || ""), institution: String(e.institution || ""), year: String(e.year || "") }))
    : [];
  const aiYears = yearsFromRanges(aiRanges);
  // SPEC 26, years half (29 Dec 2026). Years came from the MODEL's entries alone whenever it returned any, so a resume
  // the rules read as 9.5 years became 2 because the model answered with one thin role - and years feed the scorer, so
  // that was every reader's match quality, silently. The figure is now the union of both sides' date ranges: the rules'
  // ranges from the roles the profile kept, the model's from its own entries.
  //
  // Union and not a merge policy: `yearsFromRanges` sorts and merges overlapping intervals before totalling, so an
  // overlap between a rules role and a model role counts once. The max against the two sides' own figures is the second
  // guard - the rules' number can come from the timeline rather than from entries the profile kept, and taking the fuller
  // of the three can only raise the reading to what the evidence supports, never lower it below either side.
  const rulesRanges: Array<[number, number]> = [];
  for (const e of rules.experience ?? []) {
    const s = parseMonthIndex(String(e.startDate || ""), now);
    const en = parseMonthIndex(String(e.endDate || "") || "present", now);
    if (s !== null && en !== null) rulesRanges.push([s, en + 1]);
  }
  const unionYears = yearsFromRanges([...aiRanges, ...rulesRanges]);
  // The union when it is computable, and the larger of the two sides' own figures ONLY when neither side yielded ranges.
  //
  // Not a max of all three: a max keeps whichever side overstated, so an inflated rules figure or a generous model answer
  // would survive the union instead of being corrected by it. The union is what the dates support; the sides' figures are
  // a fallback for the case where there are no dates at all to union.
  const sideFigures = [aiYears, rules.yearsOfExperience].filter((v): v is number => typeof v === "number" && Number.isFinite(v));
  const yearsFigure = unionYears ?? (sideFigures.length > 0 ? Math.max(...sideFigures) : null);

  return finalize({
    // SPEC 26, merge half (29 Dec 2026): the union of the two evidence sets, not a pick between them. Picking the
    // model's set when it answered dropped every role the rules found and the model did not; picking the rules' set
    // dropped roles only the model found. The union dedupes by role and company so one job is one entry on /profile,
    // and the model enriches a role both sides found rather than replacing it. Years are computed above from the union
    // of ranges and are NOT re-derived here.
    experience: mergeExperience(rules.experience, exp),
    jobTitles: [...aiTitles, ...rules.jobTitles],
    skills: [...aiSkills, ...rules.skills],
    yearsOfExperience: yearsFigure,
    education: aiEdu.length > 0 ? aiEdu : rules.education,
    // The model's place goes through the same check the rules use (row 34, 20 Dec). Without it a model answer
    // that names no place ("Python, SQL", read off a skills line) replaced the rules' real city and finalize then
    // nulled it, so a resume that DID name a place ended up with no location at all.
    location: placeName(ai.location) || rules.location,
    preferredRoles: [...rolesFromHeadline(ai.headline ? String(ai.headline) : null), ...rules.preferredRoles, ...aiTitles.slice(0, 2)],
  });
}

/**
 * A skills list on its way into the database, cleaned before it is written.
 *
 * The read-side cleaner repairs rows that are already stored, on the onboarding door. The ranker has a second door -
 * candidate_profiles, written by the Resume page and read through `profileFromCandidateRow`, which trims and dedupes
 * but does not clean - so a skills list written there is scored exactly as stored. Cleaning it here stops the row
 * carrying debris in the first place.
 *
 * This changes no existing row and therefore moves no score. Adding the cleaner to the read side of that door would
 * change scores for every row it touches, which is a score change and needs its own decision (see
 * docs/test-guards.md, "a change to what the scorer reads is a score change").
 *
 * Same cleaner as the parse and the stored-profile read: join a broken word or an unclosed bracket to the item it
 * continues into, then strip labels, bullets and stray punctuation, then drop case-insensitive duplicates. Nothing is
 * dropped for being short or unfamiliar - "C++", "Go", ".NET" and "Node.js" survive, and the tests pin that.
 */
export function skillsForStorage(input: unknown, max: number = PROFILE_LIMITS.skills): string[] {
  const raw = Array.isArray(input) ? input.filter((s): s is string => typeof s === "string") : [];
  // normalizeSkillItems, not the bare join (22 Dec 2026). The join only puts back together fragments that sit next to
  // each other and leave a bracket open; it leaves an orphan tail ("Lambda)" with its opener already lost) and a
  // top-level comma inside one item ("Python, SQL") exactly as they arrived. Those are the two shapes the stored rows
  // from 20 Dec still carry, beside a clean "AWS" - the same document, two stored shapes, depending on which path
  // wrote it. One cleaner for both sides of the database now: the parse path already used this one.
  const cleaned = normalizeSkillItems(raw)
    .map((s) => cleanSkillItem(cleanField(s, PROFILE_LIMITS.skillChars)))
    .filter((s): s is string => Boolean(s));
  return uniqueCaseless(cleaned, max);
}

/**
 * Validates and normalizes a stored profile read back from the database.
 *
 * The stored skills pass through the same `cleanSkillItem` the parse uses (owner, 16 Dec). Rows written before the
 * line-break fix hold the debris - "Sys-", "Languages: Java", "HTML5/CSS3." - and nothing re-parses a stored resume
 * on read, so without this every existing reader would keep being scored on it until they upload again. One cleaner,
 * two call sites: a second copy tuned for stored data is how the next fix lands in one place and not the other.
 *
 * This changes the number existing readers see, slightly, and that is a correction rather than a regression: the parts
 * of the list that were fragments were never evidence of a skill, and the parts that were real ("Java", "HTML5/CSS3")
 * start matching postings they should always have matched. Idempotent by construction - a stored list that is already
 * clean comes back identical, which the tests assert.
 */
export function normalizeStoredProfile(raw: unknown): OnboardingResumeProfile | null {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const arr = (v: unknown) => (Array.isArray(v) ? v.filter((x): x is string => typeof x === "string") : []);
  const years = typeof r.yearsOfExperience === "number" ? r.yearsOfExperience : null;
  const edu = Array.isArray(r.education)
    ? (r.education as unknown[])
        .filter((e): e is Record<string, unknown> => Boolean(e) && typeof e === "object")
        .map((e) => ({ degree: String(e.degree || ""), institution: String(e.institution || ""), year: String(e.year || "") }))
    : [];
  return finalize({
    jobTitles: arr(r.jobTitles),
    // The read side gets the same cleaner as the write side (22 Dec 2026): a row written before skillsForStorage used
    // it can still hold "AWS (ECS, S3" beside "Lambda)", and nothing re-parses a stored resume on read.
    skills: normalizeSkillItems(arr(r.skills))
      .map((s) => cleanSkillItem(s))
      .filter((s): s is string => Boolean(s)),
    yearsOfExperience: years,
    education: edu,
    location: typeof r.location === "string" ? r.location : null,
    preferredRoles: arr(r.preferredRoles),
  });
}
