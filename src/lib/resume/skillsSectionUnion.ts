/**
 * src/lib/resume/skillsSectionUnion.ts
 *
 * The Resume page reads a resume with `parseResumeText`, whose skills come from a whole-text vocabulary scan. That
 * scan only knows skills it has a word for, so a resume that lists them under a SKILLS heading loses the ones the
 * vocabulary does not carry. Measured on the owner's 19 Dec walk (the marketing DOCX that produced five skills): the
 * document's skills line reads "Brand strategy, paid social, SEO, content marketing, email, analytics, copywriting",
 * the page stored five, and paid social, email and analytics were dropped while the heading sat right above the list.
 *
 * The onboarding door already reads that section (`extractSectionSkills`). This puts the same reader in front of the
 * Resume page, so both doors see the skills the document actually lists. Nothing is removed: the scan's skills stay,
 * and the section's skills are added when the scan missed them.
 *
 * 22 Dec 2026: a live plain-text PDF (backend engineer, nine skills) reached the review form with an empty skills box.
 * The section reader needs the heading to survive as its own line, and in a PDF the heading is often a styled run that
 * the extractor folds into the line above - so the list is there, in the text, with nothing above it to name it. The
 * fallback below reads that line on its own evidence: a line that is mostly a list of short items, at least two of
 * which are skills this product already knows by name.
 */

import type { CandidateProfile } from "@/lib/resume/types";
import { extractSectionSkills } from "@/lib/onboarding/resumeProfile";
import { SKILLS_TAXONOMY } from "@/lib/resume/parser";

/** Case-insensitive key: "SEO" and "seo" are the same skill. */
const key = (skill: string) => skill.trim().toLowerCase();

const TAXONOMY_KEYS = new Set(SKILLS_TAXONOMY.map(key));
/** The heading word a list can carry on the same line ("SKILLS • Python • SQL ..."), never a skill itself. */
const HEADING_WORD = /^(?:technical |core |key |top )?skills?(?: set)?$|^(?:tools|technologies|competencies|expertise)$/i;
const DATE_RANGE = /\b(19|20)\d{2}\b\s*(?:-|–|to)\s*(?:\b(19|20)\d{2}\b|present|current)/i;

/**
 * A line that is a skills list whose heading did not survive extraction.
 *
 * Deliberately conservative, because a wrong line here writes wrong skills into the profile the score is built from:
 *  - at least three items, split the way resumes split them (comma, bullet, pipe, semicolon, slash, tab, double space);
 *  - every item short (<= 40 chars, <= 4 words) and not a date range;
 *  - and at least two items this product already recognises as skills. "Bengaluru, Karnataka, India" is three short
 *    items too, and that check is what keeps a place line out.
 */
export function skillsFromLooseLine(text: string): string[] {
  if (typeof text !== "string" || !text) return [];
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (line.length < 8 || line.length > 400) continue;
    const items = line
      .split(/[,|\u2022\u00b7;/\t]|\s{2,}/)
      .map((item) => item.replace(/^[\s\-–*]+|[\s.]+$/g, "").trim())
      .filter(Boolean);
    // A heading that shares the line is part of the line, not a skill in the list.
    if (items.length > 0 && !TAXONOMY_KEYS.has(key(items[0])) && HEADING_WORD.test(items[0])) items.shift();
    if (items.length < 3) continue;
    if (!items.every((item) => item.length <= 40 && item.split(/\s+/).length <= 4 && !DATE_RANGE.test(item))) continue;
    const known = items.filter((item) => TAXONOMY_KEYS.has(key(item))).length;
    if (known < 2) continue;
    return items;
  }
  return [];
}

/**
 * Returns the profile with the skills its own SKILLS section lists added to the ones the scan found.
 * A profile with no skills section in the text comes back unchanged, unless the document still carries a skills list
 * whose heading was lost - then that list is read on its own evidence (skillsFromLooseLine).
 */
export function unionSectionSkills(profile: CandidateProfile, text: string): CandidateProfile {
  if (!profile || typeof text !== "string" || !text) return profile;
  let section = extractSectionSkills(text.split(/\r?\n/));
  if (section.length === 0) section = skillsFromLooseLine(text);
  if (section.length === 0) return profile;
  const existing = Array.isArray(profile.skills) ? profile.skills : [];
  const seen = new Set(existing.map(key));
  const added: string[] = [];
  for (const skill of section) {
    const k = key(skill);
    if (!k || seen.has(k)) continue;
    seen.add(k);
    added.push(skill);
  }
  return added.length === 0 ? profile : { ...profile, skills: [...existing, ...added] };
}
