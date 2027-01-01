#!/usr/bin/env node
/**
 * scripts/test-job-function-title-rules.mjs
 *
 * Fixtures for the three title rules in job-function-title-rules.mjs. Every case is a title the
 * production map actually carries (18 Dec 2026 build) plus the pair it currently holds; the
 * expected pair is what the rule must leave. An "alone" title keeps its pair: it is counted (1 Jan 2027). Run: node scripts/test-job-function-title-rules.mjs
 *
 * The "does not fire" cases matter as much as the fires: they are the titles where a function word
 * is present and a null would lose a right answer.
 */
import { readFileSync } from "node:fs";
import { applyTitleRules, confidentMove, DIRECTOR_WORDS, namesNoFunction, TITLE_RULE_VERSION } from "./job-function-title-rules.mjs";

const SW = "Software/Internet/AI";
const REA = "Real Estate/Architecture";
const HR = "Human Resource/Administrative/Legal";

/** [titleKey, current category, current section, expected category, expected section, expected fired] */
const CASES = [
  // ---- R1 engineer alone: fires -------------------------------------------------------------
  ["engineer", SW, null, SW, null, "engineer-alone"],
  ["engineers", SW, null, SW, null, "engineer-alone"],
  ["senior engineer", SW, null, SW, null, "engineer-alone"],
  ["principal engineer", SW, null, SW, null, "engineer-alone"],
  ["staff engineer", SW, null, SW, null, "engineer-alone"],
  ["chief engineer", SW, null, SW, null, "engineer-alone"],
  ["chief engineer (m/w/d)", SW, null, SW, null, "engineer-alone"],
  ["assistant chief engineer", SW, null, SW, null, "engineer-alone"],
  ["engineer ii", SW, null, SW, null, "engineer-alone"],
  ["engineer iii/iv", SW, null, SW, null, "engineer-alone"],
  ["entry-level engineer", SW, null, SW, null, "engineer-alone"],
  ["graduate engineer trainee", SW, null, SW, null, "engineer-alone"],
  ["founding engineer", SW, "Backend Engineering", SW, "Backend Engineering", "engineer-alone"],
  ["engineer / sr. engineer", SW, null, SW, null, "engineer-alone"],
  // ---- R1 does not fire: a function word is present -----------------------------------------
  ["software engineer", SW, "Backend Engineering", SW, "Backend Engineering", null],
  ["senior software engineer", SW, "Backend Engineering", SW, "Backend Engineering", null],
  ["sales engineer", SW, "Technical Sales", SW, "Technical Sales", null],
  ["cloud engineer", SW, "System Reliability & Security", SW, "System Reliability & Security", null],
  ["data engineer", SW, "Data & Analytics", SW, "Data & Analytics", null],
  ["mechanical engineer", "Production/Manufacturing", "Mechanical Design & Manufacturing", "Production/Manufacturing", "Mechanical Design & Manufacturing", null],
  ["project engineer", REA, "Construction", REA, "Construction", null],
  ["field engineer", SW, null, SW, null, null],
  ["forward deployed engineer", SW, null, SW, null, null],
  ["product engineer", SW, "Backend Engineering", SW, "Backend Engineering", null],
  ["engineering manager", SW, null, SW, null, null],
  ["head of engineering", SW, "Technical Leadership", SW, "Technical Leadership", null],
  ["engineering lead", SW, "Technical Leadership", SW, "Technical Leadership", null],
  ["director of engineering", HR, "Human Resource", HR, "Human Resource", null],
  ["site reliability engineer", SW, "System Reliability & Security", SW, "System Reliability & Security", null],
  ["devsecops engineer", SW, null, SW, null, null],
  ["ai/ml engineer", SW, "Machine Learning & AI", SW, "Machine Learning & AI", null],

  // ---- R2 director alone: fires -------------------------------------------------------------
  ["director", null, null, null, null, "director-alone"],
  ["senior director", null, null, null, null, "director-alone"],
  ["managing director", HR, "Human Resource", HR, "Human Resource", "director-alone"],
  ["associate director", HR, "Human Resource", HR, "Human Resource", "director-alone"],
  ["assistant director", HR, "Human Resource", HR, "Human Resource", "director-alone"],
  ["executive director", HR, "Human Resource", HR, "Human Resource", "director-alone"],
  ["regional director", HR, "Human Resource", HR, "Human Resource", "director-alone"],
  ["area director", HR, "Human Resource", HR, "Human Resource", "director-alone"],
  ["deputy director", HR, "Human Resource", HR, "Human Resource", "director-alone"],
  ["country director", HR, "Human Resource", HR, "Human Resource", "director-alone"],
  ["associate managing director i", HR, "Human Resource", HR, "Human Resource", "director-alone"],
  ["full-time associate director", HR, "Human Resource", HR, "Human Resource", "director-alone"],
  // ---- R2 does not fire: a function word is present -----------------------------------------
  ["director of sales", HR, "Human Resource", HR, "Human Resource", null],
  ["account director", HR, "Human Resource", HR, "Human Resource", null],
  ["director of engineering", HR, "Human Resource", HR, "Human Resource", null],
  ["director of finance", HR, "Human Resource", HR, "Human Resource", null],
  ["medical director", HR, "Human Resource", HR, "Human Resource", null],
  ["store director", HR, "Human Resource", HR, "Human Resource", null],
  ["program director", HR, "Human Resource", HR, "Human Resource", null],
  ["hr director", HR, "Human Resource", HR, "Human Resource", null],
  ["director of m&a", HR, "Human Resource", HR, "Human Resource", null],

  // ---- R3b architect collision: fires ------------------------------------------------------
  ["cloud architect", REA, "Architecture", SW, null, "architect-collision"],
  ["data architect", REA, "Architecture", SW, null, "architect-collision"],
  ["enterprise architect", REA, "Architecture", SW, null, "architect-collision"],
  ["security architect", REA, "Architecture", SW, null, "architect-collision"],
  ["technical architect", REA, "Architecture", SW, null, "architect-collision"],
  ["ai architect", REA, "Architecture", SW, null, "architect-collision"],
  ["integration architect", REA, "Architecture", SW, null, "architect-collision"],
  ["sap s/4hana hr mini master (hrmm) system architect", REA, "Architecture", SW, null, "architect-collision"],
  // ---- R3b does not fire: building word, or already Software -------------------------------
  ["landscape architect", REA, "Architecture", REA, "Architecture", null],
  ["naval architect", REA, "Architecture", REA, "Architecture", null],
  ["residential architect", REA, "Architecture", REA, "Architecture", null],
  ["commercial architect", REA, "Architecture", REA, "Architecture", null],
  ["project architect", REA, "Architecture", REA, "Architecture", null],
  ["solution architect", SW, "Technical Sales", SW, "Technical Sales", null],

  // ---- R3a architect alone: fires ----------------------------------------------------------
  ["architect", REA, "Architecture", REA, "Architecture", "architect-alone"],
  ["senior architect", REA, "Architecture", REA, "Architecture", "architect-alone"],
  ["chief architect", REA, "Architecture", REA, "Architecture", "architect-alone"],
  ["principal architect", REA, "Architecture", REA, "Architecture", "architect-alone"],
  ["junior architect", REA, "Architecture", REA, "Architecture", "architect-alone"],
  ["assistant architect", REA, "Architecture", REA, "Architecture", "architect-alone"],
  ["principal architect- architecture", REA, "Architecture", REA, "Architecture", "architect-alone"],
  ["vice president of architecture", REA, "Architecture", REA, "Architecture", "architect-alone"],
];

let failed = 0;
for (const [titleKey, cat, sec, expCat, expSec, expFired] of CASES) {
  const got = applyTitleRules({ titleKey, category: cat, section: sec });
  const ok = got.category === expCat && got.section === expSec && got.fired === expFired;
  if (!ok) {
    failed += 1;
    console.error(
      `FAIL ${JSON.stringify(titleKey)}\n  current: ${cat} / ${sec}\n  want:    ${expCat} / ${expSec} fired=${expFired}\n  got:     ${got.category} / ${got.section} fired=${got.fired}`,
    );
  }
}

console.log(`${TITLE_RULE_VERSION}: ${CASES.length - failed}/${CASES.length} fixtures pass`);
if (failed) process.exit(1);

// ---- confidentMove (row 367): what may move, and what must not ---------------------------------------------------

/** [title, category it is in, category and section it must move to, or null when it must stay] */
const MOVES = [
  ["cloud architect", REA, [SW, null]],
  ["senior data architect (m/w/d)", REA, [SW, null]],
  ["machine learning architect", REA, [SW, null]],
  ["director of sales", HR, ["Sales", "Sales Management"]],
  ["director, account management", HR, ["Sales", "Sales Management"]],
  ["director of engineering", HR, [SW, "Technical Leadership"]],
  ["director of nursing", HR, ["Healthcare", null]],
  ["medical director", HR, ["Healthcare", null]],
  ["finance director", HR, ["Finance", null]],
  ["tax director", HR, ["Accounting", null]],
  ["creative director", HR, ["Creative & Design", "Art/3D/Animation"]],
  ["director of manufacturing engineering", HR, ["Production/Manufacturing", null]],
  ["director of electrical engineering", HR, ["Electrical Engineering", null]],
  ["director of quality", HR, ["Production/Manufacturing", null]],
  // names nothing: stays, whatever it is in
  ["engineer", SW, null], ["senior engineer", SW, null], ["chief engineer", SW, null],
  ["managing director", HR, null], ["regional director", HR, null], ["architect", REA, null], ["senior architect", REA, null],
  // really HR, administration, or the assistant of a director
  ["hr director", HR, null], ["director of people & culture", HR, null], ["director of talent acquisition", HR, null],
  ["executive assistant to the sales director", HR, null], ["secretary to finance director", HR, null],
  // two functions in one title
  ["director of product marketing", HR, null], ["director, medical sales", HR, null], ["director of design and construction", HR, null],
  // a word that reads two ways
  ["director of security", HR, null], ["center director", HR, null], ["director of social services", HR, null],
  ["director of public relations", HR, null], ["technical director", HR, null], ["director, business operations", HR, null],
  ["director of research", HR, null], ["director of operations", HR, null], ["nursery director", HR, null],
  ["director of health & safety", HR, null], ["director of data center construction", HR, null], ["director of revenue cycle", HR, null],
  ["director of environmental services", HR, null], ["director of school nutrition", HR, null],
  // the rule set sends these to a category the filter does not have, or to the wrong one
  ["director of food & beverage", HR, null], ["director of supply chain", HR, null],
  // buildings
  ["project architect - data centers", REA, null], ["architect, learning environments", REA, null], ["landscape architect", REA, null],
  ["project architect - technical", REA, null], ["architect ii - healthcare systems", REA, null], ["senior technical architect", REA, [SW, null]], ["systems architect", REA, [SW, null]],
  // never outside the category the shape was measured in
  ["director of sales", "Sales", null], ["director of sales", null, null], ["cloud architect", SW, null], ["cloud architect", null, null],
];
for (const [title, was, want] of MOVES) {
  const got = confidentMove(title, was);
  if (JSON.stringify(got && [got.category, got.section]) !== JSON.stringify(want)) {
    failed += 1;
    console.error(`FAIL move ${JSON.stringify(title)} in ${was}: want ${JSON.stringify(want)}, got ${JSON.stringify(got)}`);
  }
}

// A move can only land in a category and a section the filter sheet has.
const tree = JSON.parse(readFileSync(new URL("../data/jobright-job-function-taxonomy.json", import.meta.url), "utf8")).taxonomy;
for (const category of Object.keys(DIRECTOR_WORDS)) if (!tree[category]) { failed += 1; console.error(`FAIL ${category} is not in the filter sheet`); }
for (const [title, was, want] of MOVES) if (want?.[1] && !tree[want[0]][want[1]]) { failed += 1; console.error(`FAIL ${title}: no section ${want[1]}`); }

for (const [title, want] of [["chief engineer", "engineer"], ["associate director", "director"], ["principal architect", "architect"], ["sales engineer", null], ["director of sales", null], ["nurse", null]]) {
  if (namesNoFunction(title) !== want) { failed += 1; console.error(`FAIL namesNoFunction ${title}: got ${namesNoFunction(title)}`); }
}
console.log(`confidentMove: ${MOVES.length} titles checked, ${MOVES.filter((m) => m[2]).length} of them move`);
if (failed) process.exit(1);
