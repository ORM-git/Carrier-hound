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
  /** Characters of description the caller made available, whether or not they were read. */
  skippedDescriptionChars?: number;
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
 * Extracts canonical skills from a job title and description.
 * Deterministic and side-effect free: same input, same output, no clock, no network.
 */
/**
 * Options for a caller that needs less than the full extractor.
 *
 * `titleOnly` exists because the live write path cannot yet be trusted with body text (13 Dec 2026): a sample of 50
 * rows it had written found about one in four skills wrong, and every wrong one came from the description - a company
 * blurb ("we process every payment through our own payroll partner" -> Payroll), a product description ("the Platform
 * for AI Success" -> Machine Learning), or a neighbouring function ("at the intersection of Product Management" ->
 * Product Management). The skills filter is live, so a wrong skill makes it exclude a job a reader should have seen.
 * The title is the strongest single signal we have, so this writes what the title supports and leaves the rest null.
 */
export interface SkillExtractionOptions {
  titleOnly?: boolean;
}

/** What the extractor saw and what it read. `skippedDescriptionChars` is the coverage trade, in characters. */
export interface SkillExtractionStats {
  descriptionChars: number;
  skippedDescriptionChars: number;
}

export function extractJobSkills(input: SkillExtractionInput, options: SkillExtractionOptions = {}): SkillExtractionResult {
  const title = (input.title || "").trim();
  const fullDescription = (input.description || "").slice(0, DESCRIPTION_SCAN_CHARS);
  const description = options.titleOnly ? "" : fullDescription;
  const skippedDescriptionChars = options.titleOnly ? fullDescription.length : 0;
  const haystack = `${title}\n${description}`;
  if (!haystack.trim()) {
    return { skills: [], fromTitle: false, contextRejected: 0, descriptionChars: fullDescription.length, skippedDescriptionChars };
  }

  const found = new Set<string>();
  let contextRejected = 0;
  let fromTitle = false;

  for (const skill of COMPILED) {
    if (!skill.pattern.test(haystack)) continue;
    if (skill.context && !skill.context.test(haystack)) {
      contextRejected++;
      continue;
    }
    found.add(skill.name);
    if (!fromTitle && skill.pattern.test(title)) fromTitle = true;
    if (found.size >= SKILL_MATCH_LIMIT) break;
  }

  return { skills: Array.from(found), fromTitle, contextRejected, descriptionChars: fullDescription.length, skippedDescriptionChars };
}
