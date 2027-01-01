#!/usr/bin/env node
/**
 * scripts/job-function-title-rules.mjs
 *
 * Three title rules that stop a single role word from deciding a job function. They operate on
 * `public.job_function_title_map` rows (title_key -> category, section) and are pure: the caller
 * passes the row it has and gets the pair the rule would leave. Nothing here reads or writes a
 * database: scripts/apply-job-function-subject-rules.ts does.
 *
 * No rule here blanks a category (1 Jan 2027, row 367). "Alone" titles name no function. Blanking them took the job out of
 * every filter, so they now stay where they are and `fired` says what they are, for the count.
 *
 * Why these three
 * ---------------
 * A 200-row hand read of stamped rows (18 Dec 2026 map, `rules:jobright-2026-12-18.v1`) found 27
 * plainly wrong pairs (13.5%). Three shapes accounted for most of them:
 *
 *   R1 "engineer alone"        A title whose only words are a role word, a seniority word and
 *                              "engineer" was stamped Software/Internet/AI ("engineer",
 *                              "senior engineer", "chief engineer"). The word names no function;
 *                              a hotel chief engineer and a staff software engineer land on the
 *                              same row. Counted, not moved.
 *
 *   R2 "director alone"        The same shape with "director" was stamped Human
 *                              Resource/Administrative/Legal by the pill "Human Resource
 *                              Manager/Director", which matches the word "director" on its own
 *                              ("managing director", "regional director", "deputy director").
 *                              Counted, not moved.
 *
 *   R3 "architect collision"   "Architect" is a Real Estate/Architecture word in this taxonomy
 *                              (REA.ARCH, 2,857 titles), so every software architect who did not
 *                              say "solution" or "software" was filed under Architecture:
 *                              "cloud architect", "data architect", "enterprise architect".
 *                              R3a: architect with no other word. Counted, not moved.
 *                              R3b: architect + a technology word and no building word, while the
 *                                   row sits in Real Estate/Architecture -> Software/Internet/AI,
 *                                   section null. Section is left null on purpose: the technology
 *                                   word says the category, not which Software section.
 *
 * What the rules deliberately do NOT do
 * -------------------------------------
 * They only fire on a shape that carries no function evidence. A title with a function word is out of their scope even
 * where the map has it wrong. `confidentMove` at the end of this file moves the two kinds of those it can prove:
 * technology architects, and directors whose title names one function.
 *
 * Order of application: R3b, R3a, R2, R1. R3 runs first because "architect" is also a shape word
 * in the other two rules' sense and a technology architect must not be counted by R1/R2.
 */

import { decideJobFunction, HR_WORDS, leadershipSectionFor, NON_FUNCTION_WORDS } from "./job-function-word-categories.mjs";

export const TITLE_RULE_VERSION = "title-rules-2027-01-01.v1";

/**
 * Words that say level, employment shape or filler, never a function. A title whose tokens are
 * all in this set (plus its role word) carries no function evidence.
 * Single letters are excluded except roman numerals: "director of m&a" must not read as shape.
 */
export const SHAPE_WORDS = new Set([
  "senior", "sr", "jr", "junior", "staff", "principal", "chief", "lead", "leader", "head",
  "vp", "vice", "president", "executive", "associate", "assistant", "deputy", "acting", "interim",
  "founding", "founder", "co", "graduate", "intern", "internship", "trainee", "apprentice",
  "entry", "level", "managing", "general", "group", "regional", "area", "divisional", "global",
  "national", "country", "remote", "hybrid", "onsite", "contract", "temporary", "temp", "part",
  "time", "full", "freelance", "per", "diem",
  "of", "the", "and", "for", "in", "at", "to", "with", "our", "new", "team",
  "i", "ii", "iii", "iv", "v", "1", "2", "3", "4", "5",
]);

/** Technology words. Any one of these makes "architect" a software title, not a building one. */
export const TECH_WORDS = [
  "cloud", "data", "software", "solution", "solutions", "enterprise", "network", "security",
  "system", "systems", "application", "applications", "integration", "platform", "api", "technical",
  "digital", "web", "database", "infrastructure", "devops", "microservices", "java", "python",
  "dotnet", ".net", "aws", "azure", "gcp", "sap", "salesforce", "oracle", "servicenow", "workday",
  "kubernetes", "ai", "ml", "llm", "machine", "learning", "it", "net",
];

/** Building / construction words. Any one of these keeps "architect" in Real Estate/Architecture. */
export const BUILDING_WORDS = [
  "architecte", "architectural", "architecture", "building", "buildings", "construction",
  "residential", "commercial", "urban", "landscape", "interior", "interiors", "bim", "revit",
  "cad", "autocad", "archicad", "sketchup", "rhino", "structural", "site", "naval", "marine",
  "drafting", "housing", "property", "real", "estate", "facade", "facilities",
];

const GENDER_MARKERS = /\b[mfdhw]\s*[/|]\s*[mfdhw](\s*[/|]\s*[mfdhw])?\b/g;

/** Lowercase tokens with the (m/w/d) style markers removed, so "chief engineer (m/w/d)" reads as two words. */
export function tokens(titleKey) {
  return String(titleKey ?? "")
    .toLowerCase()
    .replace(GENDER_MARKERS, " ")
    .split(/[^a-z0-9]+/)
    .filter(Boolean);
}

const hasTerm = (toks, term) => toks.some((t) => t === term || (term.includes(".") && t.endsWith(term)));

/** The role-word family for each rule. A title may use any of them; "architect / architecture" is one family. */
export const ROLE_FAMILY = {
  architect: new Set(["architect", "architects", "architecture"]),
  engineer: new Set(["engineer", "engineers"]),
  director: new Set(["director", "directors"]),
};
const allShape = (toks, family) => toks.every((t) => SHAPE_WORDS.has(t) || family.has(t));

/**
 * @param {{titleKey: string, category: string|null, section: string|null}} row current map row
 * @returns {{category: string|null, section: string|null, fired: string|null}}
 */
export function applyTitleRules(row) {
  const toks = tokens(row?.titleKey);
  const category = row?.category ?? null;
  const section = row?.section ?? null;
  const hasArchitect = toks.includes("architect") || toks.includes("architects") || toks.includes("architecture");
  // "engineering" is NOT a role word here: "head of engineering", "engineering lead" and
  // "director of engineering" name the engineering function and must keep their value.
  const hasEngineer = toks.includes("engineer") || toks.includes("engineers");
  const hasDirector = toks.includes("director") || toks.includes("directors");

  // R3b: a technology architect is not a building architect.
  if (hasArchitect && category === "Real Estate/Architecture") {
    const building = BUILDING_WORDS.some((w) => hasTerm(toks, w));
    const tech = TECH_WORDS.some((w) => hasTerm(toks, w));
    if (!building && tech) return { category: "Software/Internet/AI", section: null, fired: "architect-collision" };
  }

  // R3a: "architect" with nothing else says nothing about which kind of architect.
  if (hasArchitect && allShape(toks, ROLE_FAMILY.architect)) {
    return { category, section, fired: "architect-alone" };
  }

  // R2: "director" with nothing else names a level, not a function.
  if (hasDirector && allShape(toks, ROLE_FAMILY.director)) {
    return { category, section, fired: "director-alone" };
  }

  // R1: "engineer" with nothing else names a level, not a function.
  if (hasEngineer && allShape(toks, ROLE_FAMILY.engineer)) {
    return { category, section, fired: "engineer-alone" };
  }

  return { category, section, fired: null };
}

/** Which of the three shapes a title is when it names no function: "engineer", "director" or "architect". Else null. */
export function namesNoFunction(titleKey) {
  const fired = applyTitleRules({ titleKey, category: null, section: null }).fired;
  return fired?.endsWith("-alone") ? fired.slice(0, -"-alone".length) : null;
}

const SOFTWARE = "Software/Internet/AI";
const HR_ADMIN_LEGAL = "Human Resource/Administrative/Legal";
const REAL_ESTATE = "Real Estate/Architecture";

/**
 * The words that settle a director's category on their own. WORD_CATEGORY has more. The ones left out read two ways in a
 * real title: a security director may run guards, a center director a clinic or a school, a research director a lab or a
 * survey, "social" is social work as often as social media, and "business", "digital" or "technical" name no field.
 */
export const DIRECTOR_WORDS = {
  Sales: ["sales", "account", "partnership", "partnerships", "retail", "store", "franchise", "wholesale", "client", "commercial"],
  [SOFTWARE]: ["software", "data", "engineering", "technology", "it", "ai", "ml", "cyber", "cybersecurity", "analytics", "cloud"],
  Healthcare: ["medical", "clinical", "health", "healthcare", "patient", "pharmacy", "pharmaceutical", "nursing", "biomedical"],
  Finance: ["finance", "financial", "treasury", "investment", "investments", "credit", "banking", "insurance", "actuarial", "lending"],
  Accounting: ["tax", "audit", "accounting"],
  "Legal Services": ["legal", "counsel", "compliance", "litigation", "patent", "contracts", "risk"],
  Marketing: ["marketing", "brand", "communications", "seo", "advertising", "media"],
  Product: ["product"],
  "Creative & Design": ["design", "creative", "ux", "ui"],
  Consulting: ["strategy", "consulting"],
  "Education and Training": ["education", "academic", "school", "curriculum", "student", "campus", "childcare", "preschool"],
  "Public Sector and Government": ["government", "policy"],
  "Energy/Environmental": ["energy", "environmental", "sustainability"],
  "Customer Service": ["customer"],
  "Electrical Engineering": ["electrical"],
  [REAL_ESTATE]: ["construction", "property"],
  "Production/Manufacturing": ["manufacturing", "quality", "maintenance", "mechanical"],
};
const CATEGORY_OF = new Map(Object.entries(DIRECTOR_WORDS).flatMap(([category, words]) => words.map((word) => [word, category])));

/** Somebody else's director: the job is the assistant's, and the category they are in is right. */
const SUPPORTS_A_DIRECTOR = /(assistant to|executive assistant|personal assistant|administrative assistant|secretary|receptionist|coordinator|chief of staff|\b(pa|ea) to\b)/;
/** Phrases whose words point the wrong way. */
const MISLEADING = /(data cent(er|re)|health (and|&) safety|\behs\b|\bhse\b|revenue cycle|environmental services|nutrition|food|dining)/;

function directorMove(tk) {
  if (!/\bdirectors?\b/.test(tk) || HR_WORDS.test(tk) || SUPPORTS_A_DIRECTOR.test(tk) || MISLEADING.test(tk)) return null;
  const named = new Set(tokens(tk).filter((t) => !NON_FUNCTION_WORDS.has(t) && CATEGORY_OF.has(t)).map((t) => CATEGORY_OF.get(t)));
  // "Engineering" says what kind of work, not which field: beside "manufacturing" or "electrical" it does not disagree.
  if (named.size > 1 && /\bengineering\b/.test(tk) && !tokens(tk).some((t) => t !== "engineering" && CATEGORY_OF.get(t) === SOFTWARE)) named.delete(SOFTWARE);
  if (named.size !== 1) return null;
  const [category] = named;
  // Two judgements, made apart: every function word in the title says this category, and so does the rule set.
  if (category === HR_ADMIN_LEGAL || decideJobFunction(tk, HR_ADMIN_LEGAL).category !== category) return null;
  return { category, section: leadershipSectionFor(tk, category)?.section ?? null, rule: "shape:director" };
}

/** "Data" in "data center" is a building, and "learning" alone is a school. */
const WEAK_TECH_WORDS = new Set(["technical", "system", "systems", "learning"]);
/** A building firm has technical architects and healthcare systems too, so these words count only right before "architect". */
const WEAK_BUT_ADJACENT = /\b(technical|systems?|machine learning) architects?\b/;
const technologyWord = (toks, tk) => !MISLEADING.test(tk) && (TECH_WORDS.some((w) => !WEAK_TECH_WORDS.has(w) && hasTerm(toks, w)) || WEAK_BUT_ADJACENT.test(tk));

/**
 * The move a title earns with certainty, or null to leave the job where it is (row 367).
 *
 * Only two of the three measured shapes can move: an architect of technology filed under buildings, and a director filed
 * under HR whose title names one other function. The third, "engineer" alone, names nothing and has nowhere to go.
 * It never returns an empty category.
 *
 * @returns {{category: string, section: string|null, rule: string}|null}
 */
export function confidentMove(titleKey, category) {
  const tk = String(titleKey ?? "").toLowerCase().trim();
  if (category === HR_ADMIN_LEGAL) return directorMove(tk);
  if (category === REAL_ESTATE && applyTitleRules({ titleKey: tk, category, section: null }).fired === "architect-collision" && technologyWord(tokens(tk), tk)) {
    return { category: SOFTWARE, section: null, rule: "shape:technology-architect" };
  }
  return null;
}
