/**
 * Rows 24 and 15: classify a job by what the job IS (its title), never by what the employer sells.
 * Deterministic. Codes are CANONICAL_CATEGORIES slugs only (src/lib/taxonomy.ts); no external dataset.
 *
 * - normalizedTitle: normalizeTitle() from titleOccupation.ts (#919), unchanged.
 * - Role qualifiers are removed before matching: "head of / vp of / director of / lead of" prefixes and
 *   intern/internship/trainee/apprentice tokens. They say level, not occupation.
 * - Administrative and assistant roles and "Chief of Staff" (owner decision for #1146, 4 Dec) map to the one
 *   occupation-only slug "administrative", which is NOT a CANONICAL_CATEGORIES slug: it never reaches category pills,
 *   the taxonomy or the globe, only the flagged occupation outputs. Only titles that clearly say the role map;
 *   "Assistant Manager", "Research Assistant", "Assistant Professor" and the like do not.
 * - Phrases are matched as whole words. Generic engineering nouns (engineer, developer, software) decide only when
 *   no specific role phrase is present. Otherwise the phrase with the most words wins; equal word counts that map
 *   to different slugs are ambiguous: null, both kept as evidence. Nothing is picked by list order.
 * - employerIndustry is passed through as given and is never an input to the occupation.
 * shortcut: a hand-kept phrase table; widen it only with fixtures showing the title shape.
 */
import { CANONICAL_CATEGORIES } from "@/lib/taxonomy";
import { normalizeTitle } from "@/lib/jobs/titleOccupation";

export const OCCUPATION_CLASSIFIER_VERSION = "occupation-v2";
export const OCCUPATION_FLAG = "OCCUPATION_CLASSIFIER_ENABLED";

// [phrase, slug]. Multi-word role nouns first so they beat their parts ("sales engineer" over "engineer").
const PHRASES: ReadonlyArray<readonly [string, string]> = [
  ["customer success engineer", "customer-support"], ["customer success manager", "customer-support"], ["customer success", "customer-support"],
  ["customer support", "customer-support"], ["support engineer", "customer-support"], ["technical support", "customer-support"],
  ["sales engineer", "sales"], ["solutions engineer", "sales"], ["presales", "sales"], ["pre sales", "sales"],
  ["account executive", "sales"], ["account manager", "sales"], ["business development", "sales"], ["sales", "sales"], ["partnerships", "sales"],
  ["machine learning", "ai-ml"], ["ml engineer", "ai-ml"], ["ai engineer", "ai-ml"], ["applied scientist", "ai-ml"], ["research scientist", "ai-ml"], ["nlp", "ai-ml"],
  ["data scientist", "data-analytics"], ["data engineer", "data-analytics"], ["data analyst", "data-analytics"], ["analytics engineer", "data-analytics"],
  ["business intelligence", "data-analytics"], ["analytics", "data-analytics"],
  ["site reliability", "devops"], ["platform engineer", "devops"], ["devops", "devops"], ["sre", "devops"], ["cloud", "devops"], ["infrastructure", "devops"],
  ["security engineer", "cyber-security"], ["security analyst", "cyber-security"], ["appsec", "cyber-security"], ["infosec", "cyber-security"],
  ["ios", "mobile-dev"], ["android", "mobile-dev"], ["mobile", "mobile-dev"], ["flutter", "mobile-dev"],
  ["quality assurance", "qa-testing"], ["test engineer", "qa-testing"], ["sdet", "qa-testing"], ["qa", "qa-testing"],
  ["product manager", "product"], ["product owner", "product"], ["product management", "product"],
  // 13 Dec: the delivery family, which the classifier sends to program-management and these maps must follow.
  ["program manager", "program-management"], ["project manager", "program-management"], ["technical program", "program-management"],
  ["tpm", "program-management"], ["scrum master", "program-management"], ["delivery manager", "program-management"],
  ["pmo", "program-management"], ["project coordinator", "program-management"], ["project lead", "program-management"],
  ["product designer", "design"], ["ux", "design"], ["ui", "design"], ["designer", "design"],
  ["product marketing", "marketing"], ["growth", "marketing"], ["seo", "marketing"], ["marketing", "marketing"],
  ["accountant", "finance"], ["accounting", "finance"], ["controller", "finance"], ["payroll", "finance"], ["finance", "finance"], ["financial analyst", "finance"],
  ["recruiter", "hr"], ["talent acquisition", "hr"], ["people operations", "hr"], ["human resources", "hr"], ["hr", "hr"],
  ["operations", "operations"], ["bizops", "operations"],
  ["counsel", "legal"], ["lawyer", "legal"], ["paralegal", "legal"], ["legal", "legal"], ["compliance", "legal"],
  ["nurse", "healthcare"], ["physician", "healthcare"], ["clinical", "healthcare"], ["pharmacist", "healthcare"],
  ["technical writer", "writing"], ["copywriter", "writing"], ["content writer", "writing"], ["editor", "writing"],
  ["software", "software"], ["developer", "software"], ["engineer", "software"], ["engineering", "software"], ["programmer", "software"],
  ["frontend", "software"], ["front end", "software"], ["backend", "software"], ["back end", "software"], ["full stack", "software"], ["fullstack", "software"],
];

/** Words that name engineering as a discipline and no occupation. "engineer" alone is not a job. */
const GENERIC_ENGINEERING_NOUNS = new Set(["engineer", "engineering", "developer", "programmer"]);

/**
 * Engineering domains that are not software. A title carrying one of these is not filed as software.
 *
 * Split in two (29 Dec 2026) because three of the words are also ordinary software-title words, and the single list
 * declined real software jobs: "Power BI Developer" and "Power Platform Developer" (power), "Process Automation
 * Developer" (process) and "Quality Automation Engineer" (quality) all stopped being filed as software, so they dropped
 * out of the software filter. The word was not wrong, its reach was.
 *
 * The unambiguous half keeps its whole-title reach: a title that says hardware, mechanical or civil is not software
 * wherever the word sits ("Mechanical Design Engineer" declines on the word alone).
 *
 * The ambiguous half reaches only immediately before the engineering noun - "Quality Engineer", "Process Engineer",
 * "Power Engineer" - so "Quality Automation Engineer" and "Power BI Developer" keep software while the genuine
 * non-software use of the same word still declines. Adjacency is what separates them: the ambiguity is in the word,
 * and a word that is also a software word only decides when it is the thing being named.
 */
const NON_SOFTWARE_ENGINEERING_DOMAIN =
  /\b(hardware|mechanical|civil|structural|electrical|electronic|manufacturing|industrial|chemical|aerospace|automotive|maintenance|water|wastewater|environmental|materials|welding|machining|tooling|packaging|hvac|energy|facilities)\b/i;

/** The domains whose words are also ordinary software-title words: these decide only directly before the noun. */
const AMBIGUOUS_ENGINEERING_DOMAIN =
  /\b(?:quality|process|power)\s+(?:engineer|engineering|developer|programmer)\b/i;

const QUALIFIER_PREFIX = /^(?:head|vp|vice president|director|lead|chief) of /;
const LEVEL_TOKENS = new Set(["intern", "internship", "trainee", "apprentice"]);
/** Occupation-only slugs (not in CANONICAL_CATEGORIES). Emitted only through the flagged outputs below. */
export const OCCUPATION_ONLY_SLUGS = ["administrative"] as const;
// Checked before the "chief of" qualifier is stripped, so "Chief of Staff" is not read as "staff".
const ADMINISTRATIVE = /\b(?:chief of staff|executive assistant|personal assistant|administrative assistant|admin assistant|administrative coordinator|administrative officer|office administrator)\b|^(?:executive |personal |administrative )?assistant to\b|^ea to\b/;

export interface OccupationResult {
  version: string;
  rawTitle: string | null;
  normalizedTitle: string | null;
  occupationCode: string | null;
  /** The phrases that decided it (or competed), as matched in the normalized title. */
  evidence: { phrase: string; slug: string }[];
  reason: string | null;
  /** As given by the caller (e.g. the company's category). Never read when choosing occupationCode. */
  employerIndustry: string | null;
}

export function classifyOccupation(input: { title?: string | null; employerIndustry?: string | null }): OccupationResult {
  const rawTitle = typeof input?.title === "string" ? input.title : null;
  const employerIndustry = typeof input?.employerIndustry === "string" && input.employerIndustry.trim() ? input.employerIndustry : null;
  const { normalized } = normalizeTitle(rawTitle ?? "");
  const out = (occupationCode: string | null, evidence: OccupationResult["evidence"], reason: string | null): OccupationResult =>
    ({ version: OCCUPATION_CLASSIFIER_VERSION, rawTitle, normalizedTitle: normalized, occupationCode, evidence, reason, employerIndustry });
  if (!normalized) return out(null, [], "no title");
  const admin = ADMINISTRATIVE.exec(normalized);
  // The principal's area ("assistant to the CFO") is not the occupation: the administrative role decides.
  if (admin) return out("administrative", [{ phrase: admin[0], slug: "administrative" }], null);

  const words = ` ${normalized.replace(QUALIFIER_PREFIX, "").replace(/[-/&,]+/g, " ").split(/\s+/).filter((w) => !LEVEL_TOKENS.has(w)).join(" ")} `;
  const all = PHRASES.filter(([p]) => words.includes(` ${p} `));
  // 29 Dec 2026: when the title names a NON-SOFTWARE engineering domain, a generic engineering noun no longer
  // decides. Measured on two 200-row samples of live rows: "Senior Hardware Engineer", "Sr. Manufacturing Engineer",
  // "Senior Water/Wastewater Engineer" and "Principal Data Center Design Engineer" were all filed as software on the
  // strength of the word "engineer" alone. The domain word is what makes them not software, so it is required here:
  // a bare "Engineer", "Head of Engineering" and "VP, Engineering" keep software, which the 40-title fixture pins
  // and which is right - an engineering leader at a healthcare company is still an engineering leader.
  if (all.length > 0 && all.every(([p]) => GENERIC_ENGINEERING_NOUNS.has(p))
      && (NON_SOFTWARE_ENGINEERING_DOMAIN.test(normalized) || AMBIGUOUS_ENGINEERING_DOMAIN.test(normalized))) {
    return out(null, all.map(([phrase, slug]) => ({ phrase, slug })),
      "a generic engineering noun plus a non-software engineering domain: the discipline decides, not software");
  }
  // Generic engineering nouns ("engineer", "developer") only decide when no specific role phrase is present.
  const specific = all.filter(([, s]) => s !== "software");
  const hits = specific.length ? specific : all;
  if (!hits.length) return out(null, [], "no occupation phrase from the taxonomy table in the title");
  const size = (p: string) => p.split(" ").length;
  const most = Math.max(...hits.map(([p]) => size(p)));
  const top = hits.filter(([p]) => size(p) === most);
  const evidence = top.map(([phrase, slug]) => ({ phrase, slug }));
  const slugs = Array.from(new Set(top.map(([, s]) => s)));
  if (slugs.length > 1) return out(null, evidence, `ambiguous: ${slugs.join(" vs ")}`);
  return out(slugs[0], evidence, null);
}

/** Every code this module can emit; a test proves each is a CANONICAL_CATEGORIES slug. */
export const OCCUPATION_CODES = Array.from(new Set([...PHRASES.map(([, s]) => s), ...OCCUPATION_ONLY_SLUGS]));
export const isTaxonomySlug = (s: string) => CANONICAL_CATEGORIES.some((c) => c.slug === s);
export const isOccupationSlug = (s: string) => isTaxonomySlug(s) || (OCCUPATION_ONLY_SLUGS as readonly string[]).includes(s);

const on = (flagValue: string | undefined | null) => flagValue === "true";

/**
 * Ingestion output behind the flag. OFF: {} (the row is unchanged). ON: four columns from the title only.
 * Written only when the owner applied 20261204f and the ingest probe found the columns.
 */
export function occupationIngestColumns(job: { title?: string | null }, flagValue: string | undefined | null): Record<string, unknown> {
  if (!on(flagValue)) return {};
  const r = classifyOccupation({ title: job?.title ?? null });
  return { normalized_title: r.normalizedTitle, occupation_code: r.occupationCode, occupation_reason: r.reason, occupation_evidence: r.evidence };
}

export interface OccupationWire { code: string | null; reason: string | null; normalizedTitle: string | null; evidence: { phrase: string; slug: string }[] }

/**
 * Search API behind the flag. OFF: `{ jobs }` with the same array (response byte-identical).
 * ON: each job gains `occupation` (from its title only) and the response gains `occupationFacets`: counts on this
 * page per code, with unclassified jobs under "unclassified" (never folded into a code).
 */
export function occupationSearchFields<J extends { title?: string | null }>(jobs: J[], flagValue: string | undefined | null):
  { jobs: J[] } | { jobs: Array<J & { occupation: OccupationWire }>; occupationFacets: Record<string, number> } {
  if (!on(flagValue)) return { jobs };
  const occupationFacets: Record<string, number> = {};
  const out = jobs.map((j) => {
    const r = classifyOccupation({ title: j?.title ?? null });
    const key = r.occupationCode ?? "unclassified";
    occupationFacets[key] = (occupationFacets[key] ?? 0) + 1;
    return { ...j, occupation: { code: r.occupationCode, reason: r.reason, normalizedTitle: r.normalizedTitle, evidence: r.evidence } };
  });
  return { jobs: out, occupationFacets };
}
