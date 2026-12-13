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
  excludeCompanySections: true,
  dropHedges: true,
  dropEligibility: true,
  preferRequirements: true,
};

/** A term inside one of these is optional, not required. Measured on 500 live rows: the single largest false-positive class. */
const HEDGE_RE =
  /\b(?:is a plus|are a plus|a plus|nice[\s-]to[\s-]have|good to have|preferred|preferably|bonus points|is a bonus|advantageous|an advantage|familiarity with|exposure to)\b/i;

/** Conditions of employment. "security clearance" is the worst one: it makes every cleared defence job a Security skill. */
const ELIGIBILITY_RE =
  /\b(?:security clearance|clearance required|active clearance|must be eligible|eligible to obtain|authori[sz]ed to work|work authori[sz]ation|right to work|background check|drug (?:test|screen)|export control|itar)\b/i;

type SectionKind = "company" | "requirements" | "responsibilities" | "benefits";

const HEADINGS: Array<{ kind: SectionKind; re: RegExp }> = [
  {
    kind: "company",
    re: /^(?:about\s+(?:us|the\s+company|our\s+company|the\s+team|our\s+team)|\babout\b(?:\s+[\w&.,'\- ]{2,40})?|who\s+we\s+are|our\s+(?:company|mission|story|values)|company\s+(?:overview|description|profile)|the\s+company)\s*:?\s*$/i,
  },
  {
    kind: "requirements",
    re: /^(?:requirements?|qualifications?|preferred\s+qualifications|basic\s+qualifications|minimum\s+qualifications|desired\s+qualifications|what\s+you(?:'|’)?ll\s+need|what\s+we(?:'|’)?re\s+looking\s+for|what\s+you\s+bring|must[\s-]haves?|skills?(?:\s*(?:and|&)\s*experience)?|experience\s+required|who\s+you\s+are)\s*:?\s*$/i,
  },
  {
    kind: "responsibilities",
    re: /^(?:responsibilities|key\s+responsibilities|what\s+you(?:'|’)?ll\s+do|what\s+you\s+will\s+do|the\s+role|your\s+role|role\s+description|job\s+description|duties|key\s+duties|day[\s-]to[\s-]day)\s*:?\s*$/i,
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
  const sentences = text.split(/(?<=[.!?;])\s+/);
  const kept: string[] = [];
  let dropped = 0;
  for (const s of sentences) {
    if (re.test(s)) { dropped++; continue; }
    kept.push(s);
  }
  return { text: kept.join(" "), dropped };
}

export interface SkillExtractionInput {
  title?: string | null;
  description?: string | null;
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
  const title = (input.title || "").trim();
  const description = (input.description || "").slice(0, DESCRIPTION_SCAN_CHARS);
  if (!title && !description.trim()) {
    return {
      skills: [], fromTitle: false, contextRejected: 0, descriptionChars: 0,
      sources: [], hedgeDropped: 0, eligibilityDropped: 0, excludedSectionChars: 0,
    };
  }

  const sections = segmentDescription(description);
  const groups: Array<{ source: SkillSource; text: string }> = [];
  let hedgeDropped = 0;
  let eligibilityDropped = 0;
  let excludedSectionChars = 0;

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
    if (text.trim()) groups.push({ source, text });
  };

  if (title) groups.push({ source: "title", text: title });
  for (const section of sections) {
    if (opts.excludeCompanySections && (section.kind === "company" || section.kind === "benefits")) {
      excludedSectionChars += section.text.length;
      continue;
    }
    push(section.kind === "requirements" ? "requirements" : section.kind === "responsibilities" ? "responsibilities" : "other", section.text);
  }

  const haystack = groups.map((g) => g.text).join("\n");
  if (!haystack.trim()) {
    return {
      skills: [], fromTitle: false, contextRejected: 0, descriptionChars: description.length,
      sources: [], hedgeDropped, eligibilityDropped, excludedSectionChars,
    };
  }

  const PRIORITY: Record<SkillSource, number> = opts.preferRequirements
    ? { title: 0, requirements: 1, responsibilities: 2, other: 3 }
    : { title: 0, requirements: 1, responsibilities: 1, other: 1 };

  const hits: Array<{ name: string; source: SkillSource; priority: number; order: number }> = [];
  let contextRejected = 0;

  COMPILED.forEach((skill, order) => {
    if (!skill.pattern.test(haystack)) return;
    if (skill.context && !skill.context.test(haystack)) { contextRejected++; return; }
    const source = groups.find((g) => skill.pattern.test(g.text))?.source ?? "other";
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
  };
}
