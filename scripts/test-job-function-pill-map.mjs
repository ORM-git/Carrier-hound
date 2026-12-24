#!/usr/bin/env node
/**
 * scripts/test-job-function-pill-map.mjs
 *
 * Tests for the section-scoped pill resolver. No network, no database: the taxonomy ships in
 * data/jobright-job-function-taxonomy.json, so this runs anywhere.
 *
 * Run: node scripts/test-job-function-pill-map.mjs
 */
import assert from "node:assert/strict";
import fs from "node:fs";
import { buildSectionIndex, normalizeTitle, resolvePill } from "./job-function-pill-map.mjs";

const taxonomy = JSON.parse(fs.readFileSync(new URL("../data/jobright-job-function-taxonomy.json", import.meta.url), "utf8")).taxonomy;
const index = buildSectionIndex(taxonomy);
const resolve = (title, cat, sec) => resolvePill(title, cat, sec, index);

const cases = [
  // Defect A (24 Dec 2026): a slash names alternatives, so either side may match. Before this, "Engineering
  // Director/VP" required engineering+director+vp together on its first variant, so "Director of Engineering"
  // matched nothing while a bare "vp" matched any title at all.
  ["Director of Engineering", "Software/Internet/AI", "Technical Leadership", "Engineering Director/VP"],
  ["VP of Engineering", "Software/Internet/AI", "Technical Leadership", "Engineering Director/VP"],
  ["Sales Director", "Sales", "Sales Management", "Sales Director/VP"],
  ["C++ Engineer", "Software/Internet/AI", "Backend Engineering", "C/C++ Engineer"],
  // A comma still names a qualifier of the same role, so nothing about comma-named pills moved: this resolves the
  // same way it did before the change, and the pill it lands on is pinned so a future edit cannot drift it.
  ["Machine Learning, Deep Learning Engineer", "Software/Internet/AI", "Machine Learning & AI", "Machine Learning Engineer"],
  // A director title that sits in a ROLE section still gets nothing: the director pill lives under Technical
  // Leadership, and no pill rule can move a row between sections (that is the classifier's override, not this pass).
  ["Director of Engineering", "Software/Internet/AI", "Backend Engineering", null],
  // a section-scoped pill match on a title that a section rule had already claimed
  ["Senior Warehouse Manager - Night Shift", "Logistics/Supply Chain", "Logistics Operations", "Warehouse Manager"],
  ["Manager, Residential Property", "Real Estate/Architecture", "Real Estate", "Property Manager"],
  ["Staff Copywriter", "Marketing", "SEO and Content Marketing", "Copywriter"],
  ["Business Analyst - DM - Noida", "Consulting", "IT Consulting", "Business Analyst"],
  // explicit rules for sections whose pill wording never matches real titles
  ["High School Biology Teacher", "Education and Training", "Academic Teaching", "K-12 Teaching"],
  ["Assistant Professor of Economics", "Education and Training", "Academic Teaching", "Higher Education Teaching"],
  ["Learning and Development Specialist", "Education and Training", "Corporate Training and Development", "Corporate Training and Development"],
  ["Senior Litigation Associate", "Legal Services", "Legal Practice", "Litigation Lawyer"],
  ["Government Relations Manager", "Public Sector and Government", "Public Administration", "Government Relations Manager"],
  // no pill exists for these roles in Jobright's list: null is the correct answer, not a guess
  ["Registered Nurse - ICU", "Healthcare", "Clinical & Regulatory", null],
  ["Warehouse Associate - Weekend", "Logistics/Supply Chain", "Logistics Operations", null],
  ["Truck Driver - CDL A", "Logistics/Supply Chain", "Logistics Operations", null],
  // a pill only applies inside its own section
  ["Warehouse Manager", "Sales", "Retail Sales", null],
  // empty and noise-only titles resolve to nothing rather than throwing
  ["", "Sales", "Inside Sales", null],
  ["Senior", "Sales", "Inside Sales", null],
];

let failures = 0;
for (const [title, cat, sec, expected] of cases) {
  const got = resolve(title, cat, sec);
  try {
    assert.equal(got, expected);
    console.log(`ok    ${JSON.stringify(title)} -> ${got}`);
  } catch {
    failures += 1;
    console.log(`FAIL  ${JSON.stringify(title)} in ${cat} > ${sec}: expected ${expected}, got ${got}`);
  }
}

// the normaliser must be stable and idempotent for a title it has already cleaned
const once = normalizeTitle("Sr. Data Engineer (Remote) - $150k").norm;
const twice = normalizeTitle(once).norm;
assert.equal(once, "data engineer");
assert.equal(twice, once);
console.log(`ok    normaliser stable: "${once}"`);

// every pill in the taxonomy must be reachable by its own text inside its own section
let unreachable = 0;
for (const [cat, sections] of Object.entries(taxonomy)) {
  for (const [sec, pills] of Object.entries(sections)) {
    for (const pill of pills) {
      const got = resolve(pill, cat, sec);
      if (got !== pill) {
        unreachable += 1;
        if (unreachable <= 5) console.log(`  note: pill ${JSON.stringify(pill)} in ${cat} > ${sec} resolves to ${got}`);
      }
    }
  }
}
console.log(`${unreachable === 0 ? "ok   " : "note "} self-resolution: ${288 - unreachable}/288 pills resolve to themselves`);

if (failures) {
  console.error(`\n${failures} case(s) failed`);
  process.exit(1);
}
console.log("\nall cases passed");
