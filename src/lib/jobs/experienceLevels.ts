/**
 * Experience Level filter: one shared definition for the server query and the client predicate.
 *
 * The Level facet is multi-select (comma-separated, e.g. "entry,senior") and is an OR inside the
 * facet; callers AND it with every other filter. Classification reuses the existing title heuristic
 * (same substrings and priority as `inferJobLevel` in src/lib/jobs/jobLevel.ts and the old server branches) plus
 * the existing `job_type = internship` field for "intern". No new title keywords are introduced.
 *
 * Priority (first match wins): intern (job_type = internship, or an intern/internship word in the title below every other
 * keyword) > director > lead > senior > entry > mid (none of the above).
 * Director / Executive is a whole-word title match on director, vp, vice president, head of, chief.
 * The server clauses encode the same priority, so a job is returned by the server exactly when the
 * client predicate accepts it. Clauses are built only from the constants below, never from input.
 */

export type CanonicalExperienceLevel = "intern" | "entry" | "mid" | "senior" | "lead" | "director";

export const CANONICAL_EXPERIENCE_LEVELS: readonly CanonicalExperienceLevel[] = [
  "intern",
  "entry",
  "mid",
  "senior",
  "lead",
  "director",
] as const;

export const EXPERIENCE_LEVEL_LABELS: Record<CanonicalExperienceLevel, string> = {
  intern: "Intern / New Grad",
  entry: "Entry Level",
  mid: "Mid Level",
  senior: "Senior Level",
  lead: "Staff / Principal / Lead",
  director: "Director / Executive",
};

// Existing title keywords (unchanged from the pre-multi-select server/client heuristic).
const LEAD_KEYWORDS = ["staff", "principal", "lead"] as const;
const SENIOR_KEYWORDS = ["senior", "sr."] as const;
const ENTRY_KEYWORDS = ["junior", "entry", "associate"] as const;
const INTERN_JOB_TYPE = "internship";
// Whole-word title phrases (same set the seniority backfill uses). Regex-matched, never substring-matched.
const DIRECTOR_PHRASES = ["director", "vp", "vice president", "head of", "chief"] as const;
// Explicit ASCII boundaries, identical in JS and Postgres. Not \\b / \\y: Postgres \\y is Unicode-aware
// (so "Édirector" would not match there) while JS \\b is ASCII-only. Both sides treat only [a-z0-9_] as word chars.
const WORD_CHARS = "a-z0-9_";
const DIRECTOR_RE = new RegExp(`(?<![${WORD_CHARS}])(?:${DIRECTOR_PHRASES.join("|")})(?![${WORD_CHARS}])`, "i");
/** Postgres/PostgREST (imatch, POSIX ARE) pattern equal to DIRECTOR_RE for one phrase. */
export const directorPgPattern = (phrase: string) => `(^|[^${WORD_CHARS}])${phrase}([^${WORD_CHARS}]|$)`;

/**
 * The intern TITLE arm (owner-approved, 25 Dec 2026).
 *
 * `job_type = internship` is the only thing that made a posting an intern before this, and 53% of the corpus stores
 * the literal `job` for "no type stated", so a posting titled "Marketing Intern" and stored `job` never appeared
 * under the Intern facet at all - it fell through to mid like any unlabelled title. Live proof on careermonke.com:
 * "[SO] Internship Translation Requirement Management Support (Japanese + English required)" carries job_type
 * `full-time` and was invisible to the Intern filter.
 *
 * Whole-word only: "Internal Audit", "International Sales" and "Internet Services" all begin with the letters and are
 * not internships. `internship` is tried before `intern` so the longer word is not cut short by the boundary test.
 */
const INTERN_TITLE_RE = new RegExp(`(?<![${WORD_CHARS}])(?:internship|intern)s?(?![${WORD_CHARS}])`, "i");
/** Postgres/PostgREST (imatch, POSIX ARE) pattern equal to INTERN_TITLE_RE. */
export const internTitlePgPattern = `(^|[^${WORD_CHARS}])(internship|intern)s?([^${WORD_CHARS}]|$)`;

/** True for a title that names an internship by its own words (whole word: "Internal" is not one). */
export function isInternTitle(title?: string | null): boolean {
  return INTERN_TITLE_RE.test(title || "");
}

// URL/query tokens accepted for each level (ids, UI labels and legacy single-level values).
const LEVEL_ALIASES: Record<string, CanonicalExperienceLevel> = {
  intern: "intern",
  internship: "intern",
  "intern / new grad": "intern",
  "new grad": "intern",
  entry: "entry",
  "entry level": "entry",
  "entry-level": "entry",
  junior: "entry",
  mid: "mid",
  "mid level": "mid",
  "mid-level": "mid",
  senior: "senior",
  "senior level": "senior",
  lead: "lead",
  staff: "lead",
  "staff / lead": "lead",
  "staff / principal / lead": "lead",
  director: "director",
  executive: "director",
  exec: "director",
  "director / executive": "director",
  "director/executive": "director",
  // The labels the product shows. The settings select saves the canonical value, so these are belt and braces: any future
  // surface that stores what it displays must not become a silent zero in the experience block (13 Dec: a label the UI
  // can save and the scorer cannot parse scores 0 on every job).
  "internship / student": "intern",
  "entry-level (0 - 2 years)": "entry",
  "mid-level (2 - 5 years)": "mid",
  "senior (5 - 8 years)": "senior",
  "lead / staff (8+ years)": "lead",
  "mid-senior": "mid",
  "mid senior": "mid",
};

// shortcut: input bounded to 200 chars / 20 tokens; 6 levels exist, so anything longer is junk.
const MAX_RAW_LENGTH = 200;
const MAX_TOKENS = 20;

/**
 * Normalizes a raw level value (string or string[]) to deduplicated canonical levels in canonical
 * order. Unknown, injected or unsupported values (e.g. "director") are dropped; "all" means none.
 */
export function parseExperienceLevels(raw?: string | string[] | null): CanonicalExperienceLevel[] {
  if (!raw) return [];
  const joined = (Array.isArray(raw) ? raw.filter((s) => typeof s === "string").join(",") : String(raw)).slice(
    0,
    MAX_RAW_LENGTH
  );
  const matched = new Set<CanonicalExperienceLevel>();
  for (const token of joined.split(",").slice(0, MAX_TOKENS)) {
    const canonical = LEVEL_ALIASES[token.trim().toLowerCase()];
    if (canonical) matched.add(canonical);
  }
  return CANONICAL_EXPERIENCE_LEVELS.filter((lvl) => matched.has(lvl));
}

export function formatExperienceLevels(levels: readonly CanonicalExperienceLevel[]): string {
  return levels.join(",");
}

/** True when the selection restricts results (1-5 levels). Empty, "all" or all 6 levels = no filter. */
export function isExperienceLevelFilterActive(raw?: string | string[] | null): boolean {
  const n = parseExperienceLevels(raw).length;
  return n > 0 && n < CANONICAL_EXPERIENCE_LEVELS.length;
}

/**
 * The Level filter the feed applies. An explicit browse selection (any value that names at least one level,
 * including all six = "any level") overrides the saved one; it is never intersected with it. Unset, "all" or
 * an unknown token falls back to the saved selection, but ONLY when saved constraints are enforced (owner
 * gate) and the feed is the personalized one. With the gate off the saved level stays ranking-only.
 * Returns the raw value to filter by, or undefined for no filter from this source.
 */
export function resolveEffectiveLevel(
  explicit: string | string[] | null | undefined,
  saved: string | string[] | null | undefined,
  opts: { enforced: boolean; personalized: boolean }
): string | string[] | undefined {
  const hasExplicit = parseExperienceLevels(explicit).length > 0;
  if (hasExplicit) return explicit ?? undefined;
  if (opts.enforced && opts.personalized && isExperienceLevelFilterActive(saved)) return saved ?? undefined;
  return undefined;
}

const hasAny = (text: string, words: readonly string[]) => words.some((w) => text.includes(w));

/** True for a Director / Executive title (whole-word director, vp, vice president, head of, chief). */
export function isDirectorTitle(title?: string | null): boolean {
  return DIRECTOR_RE.test(title || "");
}

/** Classifies one job with the shared heuristic (same result the server clauses produce). */
export function classifyJobExperienceLevel(title?: string | null, jobType?: string | null): CanonicalExperienceLevel {
  if ((jobType || "").trim().toLowerCase() === INTERN_JOB_TYPE) return "intern";
  if (isDirectorTitle(title)) return "director";
  const t = (title || "").toLowerCase();
  if (hasAny(t, LEAD_KEYWORDS)) return "lead";
  if (hasAny(t, SENIOR_KEYWORDS)) return "senior";
  if (hasAny(t, ENTRY_KEYWORDS)) return "entry";
  // The intern title arm sits BELOW every existing keyword on purpose: it may only move a title that would otherwise
  // fall to mid, so no title changes tier for the better. "Director of Internship Programs" stays a director and
  // "Senior Intern" stays senior, exactly as they classified before this arm existed.
  if (isInternTitle(title)) return "intern";
  return "mid";
}

/** Client-side predicate: does this job pass the Level facet? (OR across selected levels.) */
export function matchesExperienceLevelFilter(
  job: {
    title?: string | null;
    type?: string | null;
    job_type?: string | null;
    /** The row as the pool reads it. */
    seniority_level?: string | null;
    /** The row as the API hands it to the client. Either spelling is accepted so the two sides cannot drift. */
    seniorityLevel?: string | null;
  },
  rawLevel?: string | string[] | null
): boolean {
  if (!isExperienceLevelFilterActive(rawLevel)) return true;
  const selected = parseExperienceLevels(rawLevel);
  // The column arm, mirroring `levelColumnArm` in the server clauses (26 Dec 2026): the same OR, applied to the same
  // five levels, so a row the column puts in a level is served by the drawer for that level exactly when the server
  // clause serves it. `mid` never answers from the column - see canonicalLevelOfColumn - because the server's mid
  // clause decides by title exclusions.
  const columnLevel = canonicalLevelOfColumn(job.seniority_level ?? job.seniorityLevel);
  if (columnLevel && selected.includes(columnLevel)) return true;
  const tier = classifyJobExperienceLevel(job.title, job.job_type ?? job.type);
  if (selected.includes(tier)) return true;
  // Owner, 12 Dec: senior roles are visible at the mid level. The server's mid clause no longer excludes senior
  // and sr., so the client mirror has to accept a senior title under "mid" too - otherwise the two disagree and
  // the corpus stops partitioning the way the facet says it does.
  // ...but only the ones the server clause keeps: a senior title that also carries an entry word ("Senior
  // Associate") is still excluded, because associate/junior/entry stay in the mid exclusion list. An intern title
  // is excluded too (25 Dec 2026): the server's mid clause drops it for the intern title arm, and "Senior Intern"
  // must not be served under mid by one side and withheld by the other.
  return tier === "senior" && selected.includes("mid") && !hasAny((job.title || "").toLowerCase(), ENTRY_KEYWORDS) && !isInternTitle(job.title);
}

// --- Server clauses (PostgREST logic-tree syntax), built only from the constants above ---------
const anyTitle = (words: readonly string[]) => `or(${words.map((w) => `title.ilike.%${w}%`).join(",")})`;
const noTitle = (words: readonly string[]) => words.map((w) => `title.not.ilike.%${w}%`).join(",");
// NULL job_type is "not internship" (a bare neq would drop NULL rows).
const NOT_INTERN = `or(job_type.is.null,job_type.neq.${INTERN_JOB_TYPE})`;
// Whole-word director match, one condition per phrase (PostgREST imatch, explicit ASCII boundaries).
// The value is double-quoted because the pattern holds parentheses and a pipe.
const directorConds = DIRECTOR_PHRASES.map((w) => `title.imatch."${directorPgPattern(w)}"`);
const anyDirector = `or(${directorConds.join(",")})`;
const noDirector = DIRECTOR_PHRASES.map((w) => `title.not.imatch."${directorPgPattern(w)}"`).join(",");

// Positive whole-word intern title, for the arm below.
const anyInternTitle = `title.imatch."${internTitlePgPattern}"`;
const noInternTitle = `title.not.imatch."${internTitlePgPattern}"`;

/**
 * The column arm (26 Dec 2026). `seniority` is 65.9% `unknown` in production, but `seniority_level` carries
 * `senior`, `lead`, `director`, `entry` and `intern` with no `unknown` among them - so a row whose TITLE names no
 * keyword, but whose column says what it is, was invisible to this facet. The arm is OR-ed in beside the title
 * clause rather than replacing it: every row the title arm serves today is still served, and the ranking already
 * agrees with the title. A row can therefore appear under two levels when the column and the title disagree; that is
 * the honest reading of two sources saying different things, and the client mirror applies the same OR so the drawer
 * and the feed cannot disagree.
 */
const levelColumnArm = (level: CanonicalExperienceLevel): string => `seniority_level.eq.${level}`;

const LEVEL_CLAUSES: Record<CanonicalExperienceLevel, string> = {
  // The intern facet is the stored type OR a title that names an internship, with the same priority the client
  // predicate applies: a title that also carries a director, lead, senior or entry word belongs to that level, not
  // here ("Director of Internship Programs", "Senior Intern"). Without that guard the two sides disagree.
  intern: `or(job_type.eq.${INTERN_JOB_TYPE},and(${anyInternTitle},${noDirector},${noTitle(LEAD_KEYWORDS)},${noTitle(SENIOR_KEYWORDS)},${noTitle(ENTRY_KEYWORDS)}),${levelColumnArm("intern")})`,
  director: `or(and(${NOT_INTERN},${anyDirector}),${levelColumnArm("director")})`,
  lead: `or(and(${NOT_INTERN},${noDirector},${anyTitle(LEAD_KEYWORDS)}),${levelColumnArm("lead")})`,
  senior: `or(and(${NOT_INTERN},${noDirector},${noTitle(LEAD_KEYWORDS)},${anyTitle(SENIOR_KEYWORDS)}),${levelColumnArm("senior")})`,
  entry: `or(and(${NOT_INTERN},${noDirector},${noTitle(LEAD_KEYWORDS)},${noTitle(SENIOR_KEYWORDS)},${anyTitle(ENTRY_KEYWORDS)}),${levelColumnArm("entry")})`,
  // Owner, 12 Dec: senior roles are visible at the mid level. Senior and sr. come out of the exclusion list; the
  // rest stay, so a mid reader still does not get director, VP, head of, chief, staff, principal, lead, junior,
  // entry or associate titles. This also resolves the contradiction where a saved title like "Senior Software
  // Engineer" was a job the page asked for and then removed.
  // The intern title arm also takes those rows out of mid, which is where they used to land: one job, one tier, so
  // the server returns exactly what the client predicate accepts. No other clause needs the exclusion - a title that
  // carries a higher keyword is already that higher level on both sides.
  mid: `and(${NOT_INTERN},${noInternTitle},${noDirector},${noTitle(LEAD_KEYWORDS)},${noTitle(ENTRY_KEYWORDS)})`,
};

/** The canonical level a `seniority_level` value names, or null when the column states nothing usable. */
export function canonicalLevelOfColumn(raw?: string | null): CanonicalExperienceLevel | null {
  const v = (raw || "").trim().toLowerCase();
  if (!v || v === "unknown") return null;
  // `mid` is the one level the column must not decide (26 Dec 2026). The server's mid clause is a set of title
  // EXCLUSIONS - not internship, no intern/director/lead/entry title - so it decides by title, and it carries no column
  // arm. Answering "mid" here would make the client accept a row the server drops: title "Director of Sales" with
  // seniority_level "mid" passes a column-first client and is excluded by the server. Returning null falls through to
  // the title classification, which is what the server does. The other five levels carry the arm on both sides.
  if (v === "mid") return null;
  return (CANONICAL_EXPERIENCE_LEVELS as readonly string[]).includes(v) ? (v as CanonicalExperienceLevel) : null;
}

/** The single PostgREST `or` expression for a selection, or null when the facet does not filter. */
export function buildExperienceLevelOrClause(rawLevel?: string | string[] | null): string | null {
  if (!isExperienceLevelFilterActive(rawLevel)) return null;
  const clauses = parseExperienceLevels(rawLevel).map((lvl) => LEVEL_CLAUSES[lvl]);
  if (clauses.length === 0) return null;
  // One level is already a complete expression: since the column arm (26 Dec 2026) every level clause is an `or(...)`
  // of its title arms and `seniority_level.eq.<level>`. Two or more are a comma list and need the wrapper. Wrapping a
  // single one again is how `or(or(...))` reached the hottest read in the app - two nested ORs the planner pays for on
  // every level-filtered page, for no change in meaning.
  return clauses.length > 1 ? `or(${clauses.join(",")})` : clauses[0];
}

/** Applies the Level facet to a Supabase query builder (one `.or()`, AND-ed with other filters). */
export function applyExperienceLevelQuery<T extends { or: (expr: string) => T }>(
  query: T,
  rawLevel?: string | string[] | null
): T {
  const clause = buildExperienceLevelOrClause(rawLevel);
  return clause ? query.or(clause) : query;
}

// --- Early-career (intern / new grad / fresher / junior) classifier -------------------------------
// One word list shared by recommendation ranking and the explicit Experience filter, so an "intern"
// seeker and an "entry" filter agree on what counts. Whole-word match: "Internal Audit" is not an intern role.
const EARLY_CAREER_WORDS = ["intern", "internship", "graduate", "grad", "fresher", "junior", "entry", "associate"] as const;
const EARLY_CAREER_RE = new RegExp(`\\b(${EARLY_CAREER_WORDS.join("|")})\\b`, "i");

export function isEarlyCareerJob(title?: string | null, jobType?: string | null): boolean {
  return (jobType || "").trim().toLowerCase() === INTERN_JOB_TYPE || EARLY_CAREER_RE.test(title || "");
}

/** PostgREST `or` expression equivalent to isEarlyCareerJob. */
export const EARLY_CAREER_OR_CLAUSE = [
  ...EARLY_CAREER_WORDS.map((w) => `title.imatch.\\y${w}\\y`),
  `job_type.eq.${INTERN_JOB_TYPE}`,
].join(",");
