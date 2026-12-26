import type { MatchBreakdown } from "./displayScore";

/** The switch for the equal-weight score. Inlined at build time, so the server and the browser cannot disagree. */
export const EQUAL_WEIGHT_SCORE = process.env.NEXT_PUBLIC_EQUAL_WEIGHT_SCORE_ENABLED === "true";

const PART_NOUN = { skills: "skills", experience: "experience", seniority: "level", industry: "field" } as const;

/** Why this job is a match, written from the parts the score is made of. Null when no part says anything. */
export function whyMatchSentence(b: MatchBreakdown): string | null {
  const groups: Record<"full" | "part" | "none" | "job" | "resume", string[]> = { full: [], part: [], none: [], job: [], resume: [] };
  for (const key of ["skills", "experience", "seniority", "industry"] as const) {
    const value = b[key];
    if (value === null) groups[b.unstated?.[key] === "resume" ? "resume" : "job"].push(PART_NOUN[key]);
    else if (value >= 100) groups.full.push(PART_NOUN[key]);
    else if (value > 0) groups.part.push(`${PART_NOUN[key]} (${value}%)`);
    else groups.none.push(PART_NOUN[key]);
  }
  const list = (names: string[]) => names.join(", ").replace(/, ([^,]*)$/, " and $1");
  const say = (names: string[], lead: string) => (names.length ? `${lead} ${list(names)}.` : "");
  return [
    say(groups.full, "You fully match its"),
    say(groups.part, "You partly match its"),
    say(groups.none, "You do not match its"),
    say(groups.job, "The job does not state its"),
    say(groups.resume, "Your resume does not state your"),
  ].filter(Boolean).join(" ") || null;
}
