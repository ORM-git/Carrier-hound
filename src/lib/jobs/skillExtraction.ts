/**
 * src/lib/jobs/skillExtraction.ts
 *
 * Deterministic skill extraction from a job's title and description, matched against the SAME
 * SKILLS_TAXONOMY the resume parser uses (src/lib/resume/parser.ts). That shared list is the point:
 * job-side and resume-side skill names agree by construction, so a job's "Node.js" and a resume's
 * "Node.js" are one string. A second list here would silently break the match with no error.
 *
 * No model, no network: a curated dictionary over text, so it can run across the whole feed.
 *
 * Matching rules, learned from four substring defects fixed in PR #1743 (hr from "$55/hr", qa from
 * "Qatar", data from "Metadata", design from "Designated Hitter"):
 *  - every term matches as a whole word with explicit boundaries that also reject adjacent +#. tokens,
 *  - terms whose whole word is still ordinary English in job ads (Go, Rust, Swift, Spark, Excel, Shell,
 *    Sketch, Security, Onboarding, Forecasting) additionally require a technical context phrase,
 *  - nothing is inferred: a term that cannot be confirmed is left out and counted in `unmatched`.
 */

import { SKILLS_TAXONOMY } from "@/lib/resume/parser";

/** Upper bound on skills per job row; the score reads a bounded list. */
export const SKILL_MATCH_LIMIT = 25;
/** Descriptions are long; the tail of a 30k-character description is boilerplate. */
export const DESCRIPTION_SCAN_CHARS = 8000;

/**
 * Terms whose whole word is still ambiguous in job text, with the context that makes them a skill.
 * A term missing from this map is matched on its whole word alone.
 */
const CONTEXT_REQUIRED: Record<string, RegExp> = {
  Go: /\b(?:golang|(?:in|with|using|of)\s+go\b|go\s+(?:language|programming|developer|engineer|services?|runtime))\b/i,
  Rust: /\brust\b[^.]{0,60}\b(?:programming|language|developer|engineer|systems?|codebase)\b|\b(?:programming|developer|engineer)\b[^.]{0,40}\brust\b/i,
  Swift: /\bswift(?:ui)?\b[^.]{0,60}\b(?:ios|programming|language|developer|engineer|app)\b|\b(?:ios|apple)\b[^.]{0,40}\bswift\b/i,
  Spark: /\b(?:apache\s+spark|spark\s+(?:jobs?|sql|streaming|clusters?|framework|engine|dataframes?))\b/i,
  Excel: /\b(?:microsoft\s+excel|ms\s+excel|excel\s+(?:spreadsheets?|models?|formulas?|pivot|vba|macros?|reports?|workbooks?)|advanced\s+excel|excel\s+and\b)/i,
  Shell: /\bshell\s+(?:scripting|scripts?|commands?)\b|\b(?:bash|zsh|powershell)\b/i,
  Sketch: /\bsketch\s+(?:design|files?|app|prototypes?)\b|\b(?:figma|adobe xd)\b[^.]{0,40}\bsketch\b/i,
  Security: /\b(?:security\s+(?:engineer|analyst|architect|operations|controls?|practices?|clearance)|cyber\s?security|information\s+security|app(?:lication)?\s+security)\b/i,
  Onboarding: /\b(?:customer|client|user|employee|new\s+hire)\s+onboarding\b/i,
  Forecasting: /\b(?:demand|sales|financial|revenue|supply)\s+forecasting\b|\bforecasting\s+(?:models?|methods?|tools?)\b/i,
  Agile: /\b(?:agile\s+(?:methodology|methodologies|development|environment|ceremonies|framework)|scrum|kanban)\b/i,
  Bootstrap: /\bbootstrap\s*(?:[0-9]|css|framework|grid|components?)\b/i,
  Redux: /\bredux\b[^.]{0,40}\b(?:react|store|state|toolkit)\b|\b(?:react|state management)\b[^.]{0,40}\bredux\b/i,
  Svelte: /\bsvelte(?:kit)?\b/i,
  Express: /\bexpress(?:\.js|js)?\b[^.]{0,40}\b(?:node|server|framework|api|routes?)\b|\bnode(?:\.js)?\b[^.]{0,40}\bexpress\b/i,
  Flask: /\bflask\b[^.]{0,40}\b(?:python|app|api|framework)\b|\bpython\b[^.]{0,40}\bflask\b/i,
  Prisma: /\bprisma\b[^.]{0,40}\b(?:orm|database|schema|client)\b/i,
  Helm: /\bhelm\s+(?:charts?|templates?|releases?)\b|\bkubernetes\b[^.]{0,40}\bhelm\b/i,
  Ansible: /\bansible\b/i,
  Selenium: /\bselenium\b/i,
};

/** Characters that must not touch a term, so "Node.js" is not found inside "Node.jsx" or "C++" inside "C+++". */
const LEFT_GUARD = "(?<![a-z0-9+#.])";
const RIGHT_GUARD = "(?![a-z0-9+#])";

function escapeTerm(term: string): string {
  return term.toLowerCase().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

interface CompiledSkill {
  /** Canonical name exactly as it appears in SKILLS_TAXONOMY. */
  name: string;
  pattern: RegExp;
  context?: RegExp;
}

/** Built once at module load; the taxonomy is static. */
const COMPILED: CompiledSkill[] = SKILLS_TAXONOMY.map((name) => {
  const escaped = escapeTerm(name).replace(/\s+/g, "\\s+");
  const pattern = new RegExp(`${LEFT_GUARD}${escaped}${RIGHT_GUARD}`, "i");
  const context = CONTEXT_REQUIRED[name];
  return context ? { name, pattern, context } : { name, pattern };
});

export interface SkillExtractionInput {
  title?: string | null;
  description?: string | null;
  /** The employer's name. A taxonomy term that is also the employer's own name is the company, not a skill. */
  company?: string | null;
}

export interface SkillExtractionResult {
  /** Canonical taxonomy names, deduped, capped at SKILL_MATCH_LIMIT. */
  skills: string[];
  /** True when at least one skill came from the title (a title hit is stronger evidence). */
  fromTitle: boolean;
  /** How many taxonomy terms had a whole-word hit rejected by the context guard. */
  contextRejected: number;
  /** Characters of description actually scanned. */
  descriptionChars: number;
}


/**
 * Where a match came from. The four sources are not equally strong evidence: a term in the requirements block
 * is a requirement, the same term in a responsibilities list is what the person will do, and the same term in the
 * company blurb is what the company is - which is why the blurb is not read at all.
 */
export type SkillSource = "title" | "requirements" | "responsibilities" | "other";

export interface SkillExtractionOptions {
  /** Read the title and nothing else. Used by the live write path until the body classifier is fixed. */
  titleOnly?: boolean;
  /** Do not read company-blurb or benefits sections at all. */
  excludeCompanySections?: boolean;
  /** Drop sentences that present a term as optional ("is a plus", "nice to have", "preferred", "familiarity with"). */
  dropHedges?: boolean;
  /** Drop sentences that are conditions of employment rather than skills ("security clearance", "authorized to work"). */
  dropEligibility?: boolean;
  /** When the cap is reached, keep requirements matches over responsibilities matches. */
  preferRequirements?: boolean;
}

/** Production defaults. The measurement harness toggles these one at a time to attribute a change to a fix. */
export const SKILL_EXTRACTION_OPTIONS: Required<SkillExtractionOptions> = {
  // OFF: the default reads the title and the body. The title-only mode belongs to the live write path, and a default
  // of true here would silently starve every caller that forgot to pass options - the backfill included.
  titleOnly: false,
  excludeCompanySections: true,
  // OFF deliberately. The skills array feeds an exclusion filter: a reader who excludes Python does not want a job
  // that offers Python as "a plus" either, so dropping the term would make the filter under-exclude - the failure a
  // reader notices as "the filter does not work". A hedge is a confidence signal for ranking, not a reason to lose
  // the term.
  dropHedges: false,
  dropEligibility: true,
  preferRequirements: true,
};

/** A term inside one of these is optional, not required. Measured on 500 live rows: the single largest false-positive class. */
const HEDGE_RE =
  /\b(?:is a plus|are a plus|a plus|nice[\s-]to[\s-]have|good to have|preferred|preferably|bonus points|is a bonus|advantageous|an advantage|familiarity with|exposure to)\b/i;

/** Conditions of employment. "security clearance" is the worst one: it makes every cleared defence job a Security skill. */
const ELIGIBILITY_RE =
  /\b(?:security clearance|clearance required|active clearance|must be eligible|eligible to obtain|authori[sz]ed to work|work authori[sz]ation|right to work|background check|drug (?:test|screen)|export control|itar)\b/i;

/** Recruiter and agency boilerplate: it describes the hiring process or the agency's payroll, not the job. */
const BOILERPLATE_RE =
  /\b(?:(?:is|are)(?:\s+currently)?\s+recruiting|our recruiting team|recruiting team will|recruiting@|reports to:?\s*recruiting|twice weekly payroll|faster pay|application process|submit your application|keep (?:it|your resume) on file)\b/i;

/**
 * Company praise and customer lists: the names in "industry leaders like Unilever, Uber, Anthropic, Snowflake and
 * Siemens use X" are other companies, and a taxonomy term among them is that company, not a skill of the candidate.
 * One blurb of this shape poisoned two rows in the sample, which is why it is a pattern rather than a gazetteer.
 */
const COMPANY_PRAISE_RE =
  // "our customers" and "leading companies" are deliberately absent: "make sure our customers succeed" is a duty,
  // and dropping that sentence took a real Salesforce requirement with it in the sample.
  /\b(?:industry leaders? like|trusted by|used by (?:\w+ ){0,3}(?:teams|companies|brands|customers)|customers include|purpose-built for|is the platform for|chosen by)\b/i;

/** Funding and valuation sentences describe the company's balance sheet. */
const FUNDING_RE = /\b(?:raised\s+\$|series\s+[a-e]\b|valuation\b|total funding|backed by)\b/i;

/** Removes tags, attribute text and the entities that survive them, so markup cannot be read as a skill. */
export function stripMarkup(text: string): string {
  return text
    .replace(/<script[\s\S]*?<\/script>/gi, " ")
    .replace(/<style[\s\S]*?<\/style>/gi, " ")
    .replace(/<[^>]*>/g, " ")
    .replace(/&(?:nbsp|amp|lt|gt|quot|apos|#39|#x27|mdash|ndash|rsquo|lsquo|ldquo|rdquo|hellip|bull);/gi, " ")
    .replace(/&#\d+;/g, " ")
    .replace(/&[a-z]{2,8};/gi, " ")
    // Collapse runs of spaces and blank lines but KEEP line breaks: the section splitter reads headings per line,
    // and flattening the whole description onto one line would silently disable it.
    .replace(/[ \t]+/g, " ")
    .replace(/ *\n */g, "\n")
    .replace(/\n{3,}/g, "\n\n");
}

/** A sentence that says the term is absent cannot be evidence that it is present. */
const NEGATION_RE = /(?:\bno\b|\bnot\b|\bnever\b|\bwithout\b|n't\b|\bexcluding\b|\bexcept\b)/i;

function sentenceStart(text: string, index: number): number {
  for (let i = index - 1; i >= 0; i--) {
    const ch = text[i];
    if (ch === "." || ch === "!" || ch === "?" || ch === "\n" || ch === ";") return i + 1;
  }
  return 0;
}

function isNegatedAt(text: string, index: number): boolean {
  return NEGATION_RE.test(text.slice(sentenceStart(text, index), index));
}

/**
 * Cues that introduce a NEIGHBOURING function rather than a requirement (13 Dec 2026).
 *
 * Live row: "Product Application Scientist, EMEA" yielded `Product Management` from "Working at the intersection of
 * Product Management, R&D, Commercial, and Field Support, you will serve as the regional scientist". That sentence
 * names the functions the role sits beside. A wrong skill is worse than a missing one: the live skills filter will
 * exclude a job that should have been kept.
 */
const NEIGHBOUR_CUE_RE =
  /(?:works?\s+(?:closely\s+)?with|working\s+(?:closely\s+)?with|partner(?:s|ing)?\s+with|collaborat\w*\s+with|alongside|reports?\s+to|in\s+the\s+[a-z]+\s+team|at\s+the\s+intersection\s+of|interface\s+with|coordinate\s+with|liais\w*\s+with)\b/i;

const NEIGHBOUR_WINDOW_CHARS = 60;

/** A clause boundary between the cue and the term means the term is no longer the cue's object. */
const CLAUSE_BREAK_RE = /[,.;:]|\band\b|\bor\b|\bbut\b|\bwith\b/i;

/**
 * True when the mention is the object of a collaboration cue in the same sentence.
 *
 * "Working at the intersection of Product Management, R&D, ..." - Product Management is the cue's object.
 * "You will partner with the sales team and use Python daily" - Python is past a clause break, so it is a requirement
 * and not a neighbour. Without that boundary the rule over-blocks, and a guard that over-blocks is as harmful as one
 * that under-blocks.
 */
export function isNeighbourMention(text: string, index: number): boolean {
  const before = text.slice(sentenceStart(text, index), index);
  const m = NEIGHBOUR_CUE_RE.exec(before);
  if (!m) return false;
  const gap = before.slice(m.index + m[0].length);
  if (gap.length > NEIGHBOUR_WINDOW_CHARS) return false;
  return !CLAUSE_BREAK_RE.test(gap);
}

/**
 * Function words that are a skill only when the TITLE says the role is that function (13 Dec 2026).
 *
 * Measured on 100 fresh rows: every remaining wrong skill that was not the employer's own name was one of these
 * appearing in body text about something else - `Recruiting` on a Founding Operator ad, `Auditing` on a restaurant
 * manager ad, `Payroll` on a behaviour technician ad, `Business Development` on a legal-services leadership role,
 * `Valuation` on a demand-generation ad. A title that names the function is evidence; body text mentioning it is not.
 */
const GENERIC_FUNCTION_TERMS: ReadonlySet<string> = new Set(
  ["payroll", "recruiting", "auditing", "business development", "valuation", "talent acquisition"],
);

const TITLE_STOPWORDS = new Set([
  "the", "and", "for", "with", "senior", "junior", "lead", "staff", "principal", "head", "manager", "director",
  "engineer", "developer", "specialist", "scientist", "consultant", "analyst", "associate", "intern", "remote",
  "full", "time", "part", "our", "your", "new", "all", "genders", "f", "m", "d",
]);

/**
 * Abbreviations the description itself defines for the job title (13 Dec 2026).
 *
 * Live rows: "The Services Engagement Manager (SEM) is responsible for ..." made every one of those postings carry
 * `SEM` - search engine marketing - as a required skill. The parentheses define the title, not a technology. Only an
 * abbreviation attached to a phrase that shares two or more words with the title counts, so "Amazon Web Services
 * (AWS)" in a body is untouched.
 */
export function titleAbbreviations(title: string, text: string): Set<string> {
  const titleWords = new Set(
    title
      .toLowerCase()
      .split(/[^a-z0-9+#]+/)
      .filter((w) => w.length >= 3 && !TITLE_STOPWORDS.has(w)),
  );
  const out = new Set<string>();
  if (titleWords.size === 0) return out;
  const re = /((?:[A-Z][A-Za-z0-9&.+-]*\s+){1,5})\(([A-Za-z][A-Za-z0-9&./+-]{1,9})\)/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(text)) !== null) {
    const phraseWords = m[1]
      .toLowerCase()
      .split(/[^a-z0-9+#]+/)
      .filter((w) => w.length >= 3);
    if (phraseWords.filter((w) => titleWords.has(w)).length >= 2) out.add(m[2].toLowerCase());
  }
  return out;
}

type SectionKind = "company" | "requirements" | "responsibilities" | "benefits";

const HEADINGS: Array<{ kind: SectionKind; re: RegExp }> = [
  {
    kind: "company",
    // "About the role" and "About you" are the job and the candidate, not the company. Measured on 150 fresh rows
    // (13 Dec 2026): those two headings alone cost four of eight recall misses, because everything after them was
    // excluded as a company blurb. The catch-all keeps "About <employer>" and refuses role- and candidate-shaped text.
    re: /^(?:about\s+(?:us|the\s+company|our\s+company|the\s+team|our\s+team)|about\s+(?!the\s+(?:role|job|position|opportunity|company)|this\s+(?:role|job|position|opportunity)|you\b|your\b|our\s+(?:team|people))[\w&.,'\- ]{2,40}|who\s+we\s+are|our\s+(?:company|mission|story|values)|company\s+(?:overview|description|profile)|the\s+company)\s*:?\s*$/i,
  },
  {
    kind: "requirements",
    re: /^(?:requirements?|qualifications?|preferred\s+qualifications|basic\s+qualifications|minimum\s+qualifications|desired\s+qualifications|what\s+you(?:'|’)?ll\s+need|what\s+we(?:'|’)?re\s+looking\s+for|what\s+you\s+bring|must[\s-]haves?|skills?(?:\s*(?:and|&)\s*experience)?|experience\s+required|who\s+you\s+are|about\s+you(?:rself)?)\s*:?\s*$/i,
  },
  {
    kind: "responsibilities",
    re: /^(?:responsibilities|key\s+responsibilities|what\s+you(?:'|’)?ll\s+do|what\s+you\s+will\s+do|the\s+role|your\s+role|role\s+description|job\s+description|duties|key\s+duties|day[\s-]to[\s-]day|about\s+(?:the|this)\s+(?:role|job|position|opportunity))\s*:?\s*$/i,
  },
  {
    kind: "benefits",
    re: /^(?:benefits|perks|what\s+we\s+offer|we\s+offer|compensation(?:\s*(?:and|&)\s*benefits)?|why\s+join(?:\s+us)?)\s*:?\s*$/i,
  },
];

/** One section of a description, with the kind its heading declared (or "other" when it had none). */
export interface DescriptionSection {
  kind: SectionKind | "other";
  text: string;
}

/**
 * Splits a description into headed sections. A line is a heading only when it is short and is nothing but a known
 * heading phrase - "About us", "Requirements:", "What you'll do" - so a sentence that happens to start with
 * "Requirements" is not treated as one. Text before the first heading is "other".
 */
export function segmentDescription(description: string): DescriptionSection[] {
  const lines = description.split(/\r?\n/);
  const sections: DescriptionSection[] = [];
  let current: DescriptionSection = { kind: "other", text: "" };
  for (const line of lines) {
    const trimmed = line.trim();
    const isHeading = trimmed.length > 0 && trimmed.length <= 80 && HEADINGS.find((h) => h.re.test(trimmed));
    if (isHeading) {
      if (current.text.trim()) sections.push(current);
      current = { kind: isHeading.kind, text: "" };
      continue;
    }
    current.text += line + "\n";
  }
  if (current.text.trim()) sections.push(current);
  return sections;
}

/** Drops whole sentences a predicate matches. Sentence granularity keeps the rest of a paragraph usable. */
function dropSentences(text: string, re: RegExp): { text: string; dropped: number } {
  // Split on line breaks and bullets as well as punctuation: a bullet list has no full stops, so splitting only on
  // sentence punctuation makes one match drop a whole block of unrelated requirements.
  const sentences = text.split(/(?<=[.!?;])\s+|\n+|\s*[\u2022\u25aa\u2023]\s*|\s+-\s+/);
  const kept: string[] = [];
  let dropped = 0;
  for (const s of sentences) {
    if (re.test(s)) { dropped++; continue; }
    kept.push(s);
  }
  // Join with a line break, not a space: sentenceStart() stops at a newline, so a negation in one surviving sentence
  // cannot leak forward into the next one and reject a real match.
  return { text: kept.join("\n"), dropped };
}

export interface SkillExtractionInput {
  title?: string | null;
  description?: string | null;
  /** The employer's name. A taxonomy term that is also the employer's own name is the company, not a skill. */
  company?: string | null;
}

export interface SkillExtractionResult {
  /** Canonical taxonomy names, deduped, capped at SKILL_MATCH_LIMIT. */
  skills: string[];
  /** True when at least one skill came from the title (a title hit is stronger evidence). */
  fromTitle: boolean;
  /** How many taxonomy terms had a whole-word hit rejected by the context guard. */
  contextRejected: number;
  /** Characters of description actually scanned. */
  descriptionChars: number;
  /** Where each returned skill was first found. Same order as `skills`. */
  sources: SkillSource[];
  /** Sentences removed because they presented a term as optional. */
  hedgeDropped: number;
  /** Sentences removed because they were conditions of employment. */
  eligibilityDropped: number;
  /** Characters of company-blurb and benefits text that were never read. */
  excludedSectionChars: number;
  /** Matches rejected because the sentence said the term was absent. */
  negated: number;
  /** Matches rejected because the term is the employer's own name. */
  selfNamed: number;
  /** Matches rejected because the description defined them as an abbreviation of the job title ("(SEM)"). */
  titleAbbrevRejected: number;
  /** Matches rejected because a collaboration cue introduced them as a neighbouring function. */
  neighbourRejected: number;
  /** Function words rejected because the title did not name that function. */
  genericRejected: number;
  /** Characters of body text not read because the caller asked for title-only. */
  bodyIgnoredNoSignal: number;
  /** Sentences dropped as recruiter/agency boilerplate, funding news and company praise. */
  boilerplateDropped: number;
  fundingDropped: number;
  companyPraiseDropped: number;
}

/**
 * Extracts canonical skills from a job title and description.
 * Deterministic and side-effect free: same input, same output, no clock, no network.
 *
 * The text is read as sections, and not every section is evidence about the candidate. A company blurb says what
 * the company is ("a fast-growing cybersecurity startup"), a benefits block says what it pays for, and a clearance
 * line says what it will check - none of them is a skill the person needs. Those are skipped, and inside the
 * sections that remain, sentences that present a term as optional are dropped before matching.
 */
export function extractJobSkills(
  input: SkillExtractionInput,
  options: SkillExtractionOptions = SKILL_EXTRACTION_OPTIONS,
): SkillExtractionResult {
  const opts = { ...SKILL_EXTRACTION_OPTIONS, ...options };
  // Title-only mode (13 Dec 2026): the live write path reads the title and nothing else while the body classifier is
  // being fixed. Every wrong skill in the 50-row sample came from body text - a blurb, a product description, or a
  // neighbouring function - and a wrong skill makes the live filter exclude a job a reader should have seen.
  let bodyIgnoredNoSignal = 0;
  const title = (input.title || "").trim();
  const description = (input.description || "").slice(0, DESCRIPTION_SCAN_CHARS);
  if (!title && !description.trim()) {
    return {
      skills: [], fromTitle: false, contextRejected: 0, descriptionChars: 0,
      sources: [], hedgeDropped: 0, eligibilityDropped: 0, excludedSectionChars: 0, negated: 0, selfNamed: 0,
      bodyIgnoredNoSignal, titleAbbrevRejected: 0, neighbourRejected: 0, genericRejected: 0,
      boilerplateDropped: 0, fundingDropped: 0, companyPraiseDropped: 0,
    };
  }

  // Markup first: a class attribute is not a skill, and 53 of 93 live rows in the sample carried raw HTML.
  let sections = segmentDescription(stripMarkup(description));
  if (opts.titleOnly) {
    bodyIgnoredNoSignal = sections.reduce((n, sec) => n + sec.text.length, 0);
    sections = [];
  }
  const groups: Array<{ source: SkillSource; text: string }> = [];
  let hedgeDropped = 0;
  let eligibilityDropped = 0;
  let excludedSectionChars = 0;
  let boilerplateDropped = 0;
  let fundingDropped = 0;
  let companyPraiseDropped = 0;

  const push = (source: SkillSource, raw: string) => {
    if (!raw.trim()) return;
    let text = raw;
    if (opts.dropEligibility) {
      const r = dropSentences(text, ELIGIBILITY_RE);
      text = r.text; eligibilityDropped += r.dropped;
    }
    if (opts.dropHedges) {
      const r = dropSentences(text, HEDGE_RE);
      text = r.text; hedgeDropped += r.dropped;
    }
    // Recruiter/agency and funding boilerplate: neither describes the job the reader would be doing.
    const boiler = dropSentences(text, BOILERPLATE_RE);
    text = boiler.text; boilerplateDropped += boiler.dropped;
    const funding = dropSentences(text, FUNDING_RE);
    text = funding.text; fundingDropped += funding.dropped;
    const praise = dropSentences(text, COMPANY_PRAISE_RE);
    text = praise.text; companyPraiseDropped += praise.dropped;
    if (text.trim()) groups.push({ source, text });
  };

  if (title) groups.push({ source: "title", text: title });
  // A posting that is all company section has nothing left to read if every section is excluded, and a single
  // unrecognised heading ("About Bright Vision Technologies") is enough to make that happen. Exclusion is a filter
  // on a posting, not a way to empty it: when every section would be excluded, read them all.
  const hasReadableSection = sections.some((s) => s.kind !== "company" && s.kind !== "benefits");
  const excludeAll = opts.excludeCompanySections && hasReadableSection;
  for (const section of sections) {
    if (excludeAll && (section.kind === "company" || section.kind === "benefits")) {
      excludedSectionChars += section.text.length;
      continue;
    }
    push(section.kind === "requirements" ? "requirements" : section.kind === "responsibilities" ? "responsibilities" : "other", section.text);
  }

  const haystack = groups.map((g) => g.text).join("\n");
  if (!haystack.trim()) {
    return {
      skills: [], fromTitle: false, contextRejected: 0, descriptionChars: description.length,
      sources: [], hedgeDropped, eligibilityDropped, excludedSectionChars: excludedSectionChars + bodyIgnoredNoSignal, negated: 0, selfNamed: 0,
      bodyIgnoredNoSignal, titleAbbrevRejected: 0, neighbourRejected: 0, genericRejected: 0,
    };
  }

  const PRIORITY: Record<SkillSource, number> = opts.preferRequirements
    ? { title: 0, requirements: 1, responsibilities: 2, other: 3 }
    : { title: 0, requirements: 1, responsibilities: 1, other: 1 };

  const hits: Array<{ name: string; source: SkillSource; priority: number; order: number }> = [];
  let contextRejected = 0;
  let negated = 0;
  let selfNamed = 0;
  let titleAbbrevRejected = 0;
  let neighbourRejected = 0;
  let genericRejected = 0;

  const companyTokens = new Set(
    String(input.company || "").toLowerCase().split(/[^a-z0-9.+#]+/).filter((t) => t.length > 2),
  );
  const titleAbbrevs = titleAbbreviations(title, haystack);

  COMPILED.forEach((skill, order) => {
    if (!skill.pattern.test(haystack)) return;
    if (skill.context && !skill.context.test(haystack)) { contextRejected++; return; }
    // "Figma is growing our team" is the company. A term equal to the employer's own name is never the skill.
    if (companyTokens.has(skill.name.toLowerCase())) { selfNamed++; return; }
    // The description defining the job title's own abbreviation is not a technology.
    if (titleAbbrevs.has(skill.name.toLowerCase())) { titleAbbrevRejected++; return; }
    const group = groups.find((g) => skill.pattern.test(g.text));
    const source = group?.source ?? "other";
    if (group) {
      const m = skill.pattern.exec(group.text);
      if (m && isNegatedAt(group.text, m.index)) { negated++; return; }
      if (m && isNeighbourMention(group.text, m.index)) { neighbourRejected++; return; }
      // A function word is evidence only where the title names the function.
      if (source !== "title" && GENERIC_FUNCTION_TERMS.has(skill.name.toLowerCase())) { genericRejected++; return; }
    }
    hits.push({ name: skill.name, source, priority: PRIORITY[source], order });
  });

  hits.sort((a, b) => (a.priority - b.priority) || (a.order - b.order));
  const kept = hits.slice(0, SKILL_MATCH_LIMIT);

  return {
    skills: kept.map((h) => h.name),
    fromTitle: kept.some((h) => h.source === "title"),
    contextRejected,
    descriptionChars: description.length,
    sources: kept.map((h) => h.source),
    hedgeDropped,
    eligibilityDropped,
    excludedSectionChars,
    negated,
    selfNamed,
    titleAbbrevRejected,
    neighbourRejected,
    genericRejected,
    bodyIgnoredNoSignal,
    boilerplateDropped,
    fundingDropped,
    companyPraiseDropped,
  };
}
