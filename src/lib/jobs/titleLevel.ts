/**
 * The level words a job title states, matched as whole words.
 *
 * Substring matching read "Misleading Claims Analyst" as a lead and "Internal Auditor" as an intern. Whole words fix
 * those, but some whole words still are not a level: a Staff Nurse is not a staff-level nurse, and Lead Generation is
 * a kind of sales. Those are listed here by the phrase that gives them away, so "Lead Staff Nurse" is still a lead.
 *
 * Used by the stored level (seniorityExperience.ts) and the card and detail label (jobLevel.ts). The Level filter in
 * experienceLevels.ts still matches substrings in SQL; it is on the feed read path and changes separately.
 */
export type TitleLevelWord = "lead" | "senior" | "entry" | "intern";

/** "Staff" in front of these names an ordinary employee of the place, not the level above senior. */
const STAFF_ROLES =
  "(?:registered\\s+)?nurses?|nursing|rn|lpn|lvn|accountants?|auditors?|attorneys?|physicians?|pharmacists?|" +
  "(?:physical\\s+|occupational\\s+)?therapists?|assistants?|writers?|members?";

const word = (pattern: string) => new RegExp(`(?<![a-z0-9_])(?:${pattern})(?![a-z0-9_])`, "i");

const LEVEL_WORDS: ReadonlyArray<{ level: TitleLevelWord; re: RegExp }> = [
  {
    level: "lead",
    re: word(`staff(?![\\s-]+(?:${STAFF_ROLES})(?![a-z0-9_]))|principal|lead(?![\\s-]+gen(?:eration)?(?![a-z0-9_]))|leader`),
  },
  { level: "senior", re: word("senior(?![\\s-]+(?:living|housing|citizens?)(?![a-z0-9_]))|sr") },
  { level: "entry", re: word("junior|jr|(?<!data[\\s-])entry|associate") },
  { level: "intern", re: word("interns?|internships?") },
];

/** The highest level the title states (lead, then senior, entry, intern), or null when it states none. */
export function titleLevelWord(title?: string | null): TitleLevelWord | null {
  return LEVEL_WORDS.find(({ re }) => re.test(title || ""))?.level ?? null;
}
