#!/usr/bin/env node
/**
 * scripts/job-function-title-rules.mjs
 *
 * Three title rules that stop a single role word from deciding a job function. They operate on
 * `public.job_function_title_map` rows (title_key -> category, section) and are pure: the caller
 * passes the row it has and gets the pair the rule would leave. Nothing here reads or writes a
 * database.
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
 *                              same row. New value: null category, null section.
 *
 *   R2 "director alone"        The same shape with "director" was stamped Human
 *                              Resource/Administrative/Legal by the pill "Human Resource
 *                              Manager/Director", which matches the word "director" on its own
 *                              ("managing director", "regional director", "deputy director").
 *                              New value: null category, null section.
 *
 *   R3 "architect collision"   "Architect" is a Real Estate/Architecture word in this taxonomy
 *                              (REA.ARCH, 2,857 titles), so every software architect who did not
 *                              say "solution" or "software" was filed under Architecture:
 *                              "cloud architect", "data architect", "enterprise architect".
 *                              R3a: architect with no other word -> null, null.
 *                              R3b: architect + a technology word and no building word, while the
 *                                   row sits in Real Estate/Architecture -> Software/Internet/AI,
 *                                   section null. Section is left null on purpose: the technology
 *                                   word says the category, not which Software section.
 *
 * What the rules deliberately do NOT do
 * -------------------------------------
 * They only fire on a shape that carries no function evidence. A title with a function word
 * ("director of sales", "field engineer", "cloud architect") is out of scope even where the map
 * has it wrong; those are the pill-precedence and catch-all defects, measured separately. Nulling
 * a title that names a function would trade a wrong value for a lost right one, which is not the
 * fix this pass is for.
 *
 * Order of application: R3b, R3a, R2, R1. R3 runs first because "architect" is also a shape word
 * in the other two rules' sense and a technology architect must not be nulled by R1/R2.
 */

export const TITLE_RULE_VERSION = "title-rules-2026-12-23.v1";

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
    return { category: null, section: null, fired: "architect-alone" };
  }

  // R2: "director" with nothing else names a level, not a function.
  if (hasDirector && allShape(toks, ROLE_FAMILY.director)) {
    return { category: null, section: null, fired: "director-alone" };
  }

  // R1: "engineer" with nothing else names a level, not a function.
  if (hasEngineer && allShape(toks, ROLE_FAMILY.engineer)) {
    return { category: null, section: null, fired: "engineer-alone" };
  }

  return { category, section, fired: null };
}
