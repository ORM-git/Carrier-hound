#!/usr/bin/env node
/**
 * scripts/test-job-function-title-rules.mjs
 *
 * Fixtures for the three title rules in job-function-title-rules.mjs. Every case is a title the
 * production map actually carries (18 Dec 2026 build) plus the pair it currently holds; the
 * expected pair is what the rule must leave. Run: node scripts/test-job-function-title-rules.mjs
 *
 * The "does not fire" cases matter as much as the fires: they are the titles where a function word
 * is present and a null would lose a right answer.
 */
import { applyTitleRules, TITLE_RULE_VERSION } from "./job-function-title-rules.mjs";

const SW = "Software/Internet/AI";
const REA = "Real Estate/Architecture";
const HR = "Human Resource/Administrative/Legal";

/** [titleKey, current category, current section, expected category, expected section, expected fired] */
const CASES = [
  // ---- R1 engineer alone: fires -------------------------------------------------------------
  ["engineer", SW, null, null, null, "engineer-alone"],
  ["engineers", SW, null, null, null, "engineer-alone"],
  ["senior engineer", SW, null, null, null, "engineer-alone"],
  ["principal engineer", SW, null, null, null, "engineer-alone"],
  ["staff engineer", SW, null, null, null, "engineer-alone"],
  ["chief engineer", SW, null, null, null, "engineer-alone"],
  ["chief engineer (m/w/d)", SW, null, null, null, "engineer-alone"],
  ["assistant chief engineer", SW, null, null, null, "engineer-alone"],
  ["engineer ii", SW, null, null, null, "engineer-alone"],
  ["engineer iii/iv", SW, null, null, null, "engineer-alone"],
  ["entry-level engineer", SW, null, null, null, "engineer-alone"],
  ["graduate engineer trainee", SW, null, null, null, "engineer-alone"],
  ["founding engineer", SW, "Backend Engineering", null, null, "engineer-alone"],
  ["engineer / sr. engineer", SW, null, null, null, "engineer-alone"],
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
  ["managing director", HR, "Human Resource", null, null, "director-alone"],
  ["associate director", HR, "Human Resource", null, null, "director-alone"],
  ["assistant director", HR, "Human Resource", null, null, "director-alone"],
  ["executive director", HR, "Human Resource", null, null, "director-alone"],
  ["regional director", HR, "Human Resource", null, null, "director-alone"],
  ["area director", HR, "Human Resource", null, null, "director-alone"],
  ["deputy director", HR, "Human Resource", null, null, "director-alone"],
  ["country director", HR, "Human Resource", null, null, "director-alone"],
  ["associate managing director i", HR, "Human Resource", null, null, "director-alone"],
  ["full-time associate director", HR, "Human Resource", null, null, "director-alone"],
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
  ["architect", REA, "Architecture", null, null, "architect-alone"],
  ["senior architect", REA, "Architecture", null, null, "architect-alone"],
  ["chief architect", REA, "Architecture", null, null, "architect-alone"],
  ["principal architect", REA, "Architecture", null, null, "architect-alone"],
  ["junior architect", REA, "Architecture", null, null, "architect-alone"],
  ["assistant architect", REA, "Architecture", null, null, "architect-alone"],
  ["principal architect- architecture", REA, "Architecture", null, null, "architect-alone"],
  ["vice president of architecture", REA, "Architecture", null, null, "architect-alone"],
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
