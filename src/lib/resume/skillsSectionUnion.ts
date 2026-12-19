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
 */

import type { CandidateProfile } from "@/lib/resume/types";
import { extractSectionSkills } from "@/lib/onboarding/resumeProfile";

/** Case-insensitive key: "SEO" and "seo" are the same skill. */
const key = (skill: string) => skill.trim().toLowerCase();

/**
 * Returns the profile with the skills its own SKILLS section lists added to the ones the scan found.
 * A profile with no skills section in the text comes back unchanged.
 */
export function unionSectionSkills(profile: CandidateProfile, text: string): CandidateProfile {
  if (!profile || typeof text !== "string" || !text) return profile;
  const section = extractSectionSkills(text.split(/\r?\n/));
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
