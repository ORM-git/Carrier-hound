import { doesSkillMatch, normalizeSkillToTokens } from "./scoring";

/**
 * Requirement tick-cross list (owner, 13 Dec): each requirement in the posting, ticked when the candidate's resume
 * covers the skills that requirement names and crossed when it does not, so the match score has visible reasons
 * rather than one opaque percentage.
 *
 * A requirement is judged only on skills the POSTING itself declares. Free text like "5+ years of leadership" names
 * nothing we can check, so it comes back "unknown" and renders as a neutral bullet - never as a cross. A fabricated
 * cross would read as "you match none of this", which is the same lie as a fabricated score.
 */
export type RequirementVerdict = "match" | "gap" | "unknown";

export type RequirementCheck = {
  text: string;
  verdict: RequirementVerdict;
  /** The posting's skills this requirement names and the candidate has. */
  matched: string[];
  /** The posting's skills this requirement names and the candidate does not have. */
  missing: string[];
};

function escapeForRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * The posting's own skills that a requirement line names. A skill has to stand as its own token, so "React" is not
 * found inside "Reactive" and "Go" is not found inside "Google".
 */
export function skillsNamedIn(text: string, jobSkills: readonly string[]): string[] {
  const haystack = String(text ?? "");
  if (!haystack) return [];
  const found: string[] = [];
  for (const raw of jobSkills ?? []) {
    const skill = String(raw ?? "").trim();
    if (!skill) continue;
    const pattern = new RegExp(`(^|[^a-z0-9+#.])${escapeForRegExp(skill)}([^a-z0-9+#.]|$)`, "i");
    if (pattern.test(haystack)) found.push(skill);
  }
  return found;
}

/**
 * One entry per requirement, in the posting's own order. `match` only when every skill the requirement names is on
 * the candidate's resume; `gap` when none is; `unknown` when the requirement names no skill the posting declared, so
 * there is nothing honest to check.
 */
export function buildRequirementChecklist(
  requirements: readonly string[],
  jobSkills: readonly string[],
  candidateSkills: readonly string[]
): RequirementCheck[] {
  const mine = (candidateSkills ?? [])
    .map((s) => String(s ?? "").trim())
    .filter(Boolean)
    .map((original) => normalizeSkillToTokens(original));
  return (requirements ?? []).map((raw) => {
    const text = String(raw ?? "").trim();
    const named = skillsNamedIn(text, jobSkills);
    if (named.length === 0) return { text, verdict: "unknown" as const, matched: [], missing: [] };
    const matched: string[] = [];
    const missing: string[] = [];
    for (const skill of named) {
      // doesSkillMatch takes the posting's requirement first and the candidate's tokenised skills second.
      const has = doesSkillMatch(skill, mine).matched;
      if (has) matched.push(skill);
      else missing.push(skill);
    }
    return {
      text,
      verdict: missing.length === 0 ? ("match" as const) : ("gap" as const),
      matched,
      missing,
    };
  });
}
