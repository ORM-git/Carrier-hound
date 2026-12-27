import { parseExperienceLevels } from "@/lib/jobs/experienceLevels";

/**
 * Level + Experience combinations that can never return a row, so the search route answers an empty page without
 * a database call (the same empty answer the query would give, found in 15 s on the slow path instead).
 *
 * The legacy `experience` param is a title filter (see the search route): the mid bucket (3-5 / mid) and the entry
 * bucket (1-3 / entry / junior / intern) both EXCLUDE titles with senior, sr., staff, principal or lead. The Level
 * facet "senior" requires a senior or sr. title and "lead" requires a staff, principal or lead title. So an
 * experience bucket of mid or entry with a Level selection made only of senior and/or lead has no possible match.
 * The bucket is decided in the same order as the route's branches. Every other combination returns false (unchanged).
 */
export type ExperienceBucket = "lead" | "mid" | "entry" | "senior" | null;

export function experienceBucket(experienceParam: string | null | undefined): ExperienceBucket {
  const raw = (experienceParam ?? "").trim().toLowerCase();
  if (!raw || raw === "all" || raw === "all experience") return null;
  if (raw.includes("8") || raw.includes("lead") || raw.includes("staff") || raw.includes("principal")) return "lead";
  if (raw.includes("3-5") || raw.includes("3 to 5") || raw.includes("mid")) return "mid";
  if (raw.includes("1-3") || raw.includes("1 to 3") || raw.includes("entry") || raw.includes("junior") || raw.includes("intern")) return "entry";
  if (raw.includes("5") || raw.includes("senior") || raw.includes("sr")) return "senior";
  return null;
}

export function isContradictoryLevelExperience(levelParam: string | null | undefined, experienceParam: string | null | undefined): boolean {
  const bucket = experienceBucket(experienceParam);
  if (bucket !== "mid" && bucket !== "entry") return false;
  const levels = parseExperienceLevels(levelParam);
  return levels.length > 0 && levels.every((l) => l === "senior" || l === "lead");
}

/**
 * A search term that names a level the Level facet excludes can never match a row, and the route used to answer it
 * with the rows that satisfied only the level half - "Senior Software Engineer" with level=entry returned 25
 * associate and junior engineers, so the ask was silently rewritten into a different question.
 *
 * The entry and intern clauses exclude senior, sr., staff, principal, lead and director titles, so a term naming one
 * of those cannot survive them. Mid is not in this list: since 12 Dec the mid level keeps senior and sr. titles, so
 * mid plus "Senior Software Engineer" is a legitimate ask and must keep returning rows.
 */
const SENIOR_LEVEL_TERM = /\b(senior|sr\.?|staff|principal|lead|director|head of|chief|vp|vice president)\b/i;

export function isContradictoryLevelSearch(
  levelParam: string | null | undefined,
  searchParam: string | null | undefined
): boolean {
  const term = (searchParam ?? "").trim();
  if (!term) return false;
  const levels = parseExperienceLevels(levelParam);
  if (levels.length === 0) return false;
  const earlyOnly = levels.every((l) => l === "intern" || l === "entry");
  return earlyOnly && SENIOR_LEVEL_TERM.test(term);
}

/**
 * A saved target role that names a level the Level facet excludes can never be returned: "Senior Software
 * Engineer" saved with Level = Entry Level asks for a job and then removes it. Same shape as
 * isContradictoryLevelSearch, different input - there the search box, here the account's saved roles.
 *
 * Which side is authoritative, decided: the saved role. The Level facet is a coarse bucket over title keywords
 * (entry and intern exclude senior, sr., staff, principal, lead and director titles), while a saved role is the
 * exact title the user typed about themselves. When the two disagree the exact statement outranks the bucket, so
 * the caller drops the level clause for that request instead of serving a feed whose own saved title cannot appear.
 *
 * Any saved role is enough, not all of them: one saved "Senior Software Engineer" is the user saying they want that
 * title, and a level bucket that silently deletes it is the defect. A user who wants entry level only removes the
 * senior role - the sheet shows it as a chip.
 */
export function isContradictoryLevelRoles(
  levelParam: string | null | undefined,
  roles: readonly (string | null | undefined)[] | null | undefined
): boolean {
  const levels = parseExperienceLevels(levelParam);
  if (levels.length === 0) return false;
  const earlyOnly = levels.every((l) => l === "intern" || l === "entry");
  if (!earlyOnly) return false;
  return (roles ?? []).some((r) => typeof r === "string" && r.trim() !== "" && SENIOR_LEVEL_TERM.test(r));
}

/**
 * The exception clause for a saved role that names a level the Level facet excludes.
 *
 * The fix is NOT to drop the level filter: measured, one saved "Senior Software Engineer" took an Entry feed from
 * 2 jobs to 50, all of them jobs the Entry filter exists to remove, while the page still said "Entry level". The
 * level keeps doing its job and the saved role is admitted as an exception, so the saved search returns the thing
 * it is named after and nothing else changes.
 *
 * Returns PostgREST `title.ilike` terms, one per saved role that names an excluded level. Every character that
 * could change the filter structure (`%`, `_`, `,`, `(`, `)`, `*`, quotes, backslashes) is removed, the same
 * sanitising buildRelevancePrefilter uses, so a saved role cannot widen or restructure the clause.
 */
export function levelExceptionTerms(
  levelParam: string | null | undefined,
  roles: readonly (string | null | undefined)[] | null | undefined
): string[] {
  if (!isContradictoryLevelRoles(levelParam, roles)) return [];
  const seen = new Set<string>();
  const out: string[] = [];
  for (const raw of roles ?? []) {
    if (typeof raw !== "string") continue;
    const role = raw.trim();
    if (!role || !SENIOR_LEVEL_TERM.test(role)) continue;
    const term = role.toLowerCase().replace(/[%_(),"'`;\\$*]/g, " ").replace(/\s+/g, " ").trim();
    if (term.length < 2 || seen.has(term)) continue;
    seen.add(term);
    out.push(term);
  }
  return out;
}

/**
 * The exception terms as a PostgREST OR-list, ready for `.or()`. Split out from the clause join so a caller can
 * read the exceptions as their own pool arm: OR'd into the level clause the term costs the level clause its index
 * plan (measured, 13 Dec: 5,689 ms against 1,445 ms for two merged arms over the same 1,000 rows), and an arm that
 * fails soft is worth more than a clause that is slow.
 */
export function levelExceptionClause(terms: readonly string[] | null | undefined): string | null {
  const exceptions = (terms ?? []).map((t) => `title.ilike.%${t}%`);
  return exceptions.length === 0 ? null : exceptions.join(",");
}

/** The level clause and its exception list as one OR-list: "level matches, OR the title is a saved role". */
export function combineLevelClause(baseClause: string | null, exceptionClause: string | null): string | null {
  if (!exceptionClause) return baseClause;
  return baseClause ? [baseClause, exceptionClause].join(",") : exceptionClause;
}

/**
 * The level OR-clause with the saved-role exceptions appended: "level matches, OR the title is a saved role that
 * the level excludes". Appending to the same `.or()` is what keeps it AND-ed with every other filter.
 */
export function levelOrClauseWithRoleExceptions(
  levelParam: string | null | undefined,
  roles: readonly (string | null | undefined)[] | null | undefined,
  baseClause: string | null
): string | null {
  return combineLevelClause(baseClause, levelExceptionClause(levelExceptionTerms(levelParam, roles)));
}
