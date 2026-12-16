/**
 * Exact-match key for a skill name, defined so JavaScript and Postgres produce the same bytes:
 *   1. every run of ASCII whitespace (space, \t, \n, \r, \f, \v) becomes one space
 *   2. leading and trailing spaces are removed
 *   3. ASCII letters A-Z are lowercased
 * Nothing else changes. Non-ASCII characters (accents, NBSP, other scripts) are kept byte for byte and compared
 * case-sensitively, so no locale, ICU or Unicode-version difference can make the two sides disagree.
 * No length cut here (saved lists are already capped by normalizeTextList when stored).
 *
 * Postgres equivalent (IMMUTABLE, no locale dependence):
 *   translate(btrim(regexp_replace(s, E'[ \t\n\r\f\v]+', ' ', 'g'), ' '),
 *             'ABCDEFGHIJKLMNOPQRSTUVWXYZ', 'abcdefghijklmnopqrstuvwxyz')
 * Both are tested against __tests__/fixtures/skill-key-cases.json.
 */
export function skillKey(value: unknown): string {
  if (typeof value !== "string") return "";
  return value
    .replace(/[ \t\n\r\f\v]+/g, " ")
    .replace(/^ +| +$/g, "")
    .replace(/[A-Z]/g, (c) => String.fromCharCode(c.charCodeAt(0) + 32));
}

/** True when the job lists any of the excluded skills (exact key match). An empty job list never matches (unknown is kept). */
export function jobHasAnySkill(jobSkills: unknown, wanted: readonly string[]): boolean {
  if (!Array.isArray(jobSkills) || !wanted.length) return false;
  const set = new Set(wanted.map(skillKey).filter(Boolean));
  return jobSkills.some((s) => set.has(skillKey(s)));
}

/**
 * The value half of a skill a resume wrote with a category label in front of it: "Frameworks & Libraries: React" is a
 * skill called React, and "Tooling & DevOps: Git/GitHub" is Git/GitHub.
 *
 * Owner report 16 Dec, measured: a resume can carry its skills under headings ("Languages: Java", "Frameworks &
 * Libraries: React", "Tooling & DevOps: Git/GitHub"), and the parser keeps the line as written because the label is
 * the reader's own organisation. Matching then compared the whole string, so React in the resume never matched React
 * in a posting - the label made it a different skill. Measured on the live account: two rows of forty gained when the
 * label stopped counting, nothing lost.
 *
 * Only MATCHING reads this. The field classifier keeps reading the stored string, because on a resume with no job
 * titles that label is the only thing putting it in a field - stripping it there zeroed the industry part on all
 * forty rows. That is why this is a value part and not a rewrite of what is stored.
 *
 * A colon inside a skills list is a label; a label is short (five words at most) and is tried twice so a stacked label
 * ("Technical Skills: Languages: Java") still reduces to the value. Anything longer is left alone rather than guessed
 * at.
 */
const SKILL_LABEL_PREFIX = /^([A-Za-z][A-Za-z0-9 &/+.#-]{0,40}):\s*(.+)$/;

export function skillValuePart(value: unknown): string {
  if (typeof value !== "string") return "";
  let v = value.trim();
  for (let pass = 0; pass < 2; pass++) {
    const m = v.match(SKILL_LABEL_PREFIX);
    if (!m || m[1].split(/\s+/).length > 5) break;
    v = m[2].trim();
  }
  return v;
}

export const MAX_SKILLS = 50;
export const MAX_SKILL_LENGTH = 100;

/**
 * Saved skill list. Uses the SAME key as matching, so what is stored, de-duplicated and compared is one thing:
 * entries are cleaned with the ASCII-whitespace rule (spelling of the first occurrence kept), duplicates are decided
 * by skillKey (so "React" and " react " are one, but "Réact"/"React" and NBSP variants stay distinct, exactly as
 * they will match), each entry is cut at 100 characters without splitting a surrogate pair, and the list at 50.
 */
export function normalizeSkillList(values: unknown): string[] {
  const out: string[] = [];
  const seen = new Set<string>();
  for (const raw of Array.isArray(values) ? values : []) {
    if (typeof raw !== "string") continue;
    let v = raw.replace(/[ \t\n\r\f\v]+/g, " ").replace(/^ +| +$/g, "");
    if (v.length > MAX_SKILL_LENGTH) {
      v = v.slice(0, MAX_SKILL_LENGTH);
      const last = v.charCodeAt(v.length - 1);
      if (last >= 0xd800 && last <= 0xdbff) v = v.slice(0, -1); // never leave half a surrogate pair
      v = v.replace(/ +$/g, "");
    }
    const key = skillKey(v);
    if (!key || seen.has(key)) continue;
    seen.add(key);
    out.push(v);
    if (out.length >= MAX_SKILLS) break;
  }
  return out;
}
