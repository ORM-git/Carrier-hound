/**
 * Degraded-path guard for the Recommended feed (owner report 11 Dec, filter matrix).
 *
 * When the ranked pool misses its budget the route falls back to a cheap recent read so the page still renders.
 * That read carries only the category, so a degraded page could show rows that contradict the chips the reader
 * had set. Measured on production: country=US + jobType=full-time answered 200 with 8 rows and 8 of them were not
 * full-time; level=intern,entry + jobType=full-time answered 23 of 25 rows that matched neither. A page that
 * silently drops the filters is worse than an error page, because nothing tells the reader the rows are wrong.
 *
 * Rule: a row that cannot be shown to satisfy every active filter is dropped. If nothing survives, the caller
 * fails closed (its existing 503 + retry card) rather than serving rows that contradict the chips.
 *
 * Every predicate here is the client-side twin of the SQL the healthy path runs, so the two cannot drift into
 * different answers:
 *   job type / work model  -> jobFilters.matchesJobTypeFilter / matchesWorkModelFilter
 *   level                  -> experienceLevels.matchesExperienceLevelFilter
 *   date posted            -> feedConstraints.datePostedCutoff
 *   category               -> taxonomy.expandCategoryFilter + the whole-word title term list
 * Anything the mirrors cannot express is treated as unsatisfied (fail closed, never optimistic).
 */

import { matchesJobTypeFilter, matchesWorkModelFilter } from "./jobFilters";
import { matchesExperienceLevelFilter } from "./experienceLevels";
import { datePostedCutoff } from "@/lib/preferences/feedConstraints";
import { expandCategoryFilter } from "@/lib/taxonomy";
import { CATEGORY_TITLE_FALLBACK_TERMS } from "./categoryTitleFallback";

/** The explicit filter-bar choices as one strict set (shape of the route's `strictFilters`). */
export interface StrictFeedFilters {
  category?: string | null;
  remoteOnly?: boolean;
  countryCode?: string | null;
  location?: string | null;
  jobType?: string | null;
  level?: string | null;
  experience?: string | null;
  workModel?: string | null;
  date?: string | null;
  salaryMin?: string | number | null;
}

/** The columns the cheap recent read selects, as they come back from PostgREST. */
export interface CheapFeedRow {
  title?: string | null;
  category?: string | null;
  country?: string | null;
  country_code?: string | null;
  job_type?: string | null;
  remote?: boolean | null;
  remote_scope?: string | null;
  location?: string | null;
  posted_at?: string | null;
  salary_min?: number | string | null;
}

/** The remote-anywhere sentinel the country filter ORs in (see countries.COUNTRY_REMOTE_ANYWHERE_CODE). */
const REMOTE_ANYWHERE_CODE = "XX";

const isSet = (v?: string | number | null) => v !== null && v !== undefined && String(v).trim() !== "" && String(v).trim().toLowerCase() !== "all";

/** True when at least one strict filter is active, i.e. the cheap read has something to honour. */
export function hasAnyStrictFilter(filters: StrictFeedFilters): boolean {
  return (
    isSet(filters.category) ||
    Boolean(filters.remoteOnly) ||
    isSet(filters.countryCode) ||
    isSet(filters.location) ||
    isSet(filters.jobType) ||
    isSet(filters.level) ||
    isSet(filters.experience) ||
    isSet(filters.workModel) ||
    isSet(filters.date) ||
    isSet(filters.salaryMin)
  );
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/** Whole-word title match, the twin of PostgREST `title.imatch.\\y<term>\\y`. */
function titleHasWholeWord(title: string, term: string): boolean {
  const t = term.trim().toLowerCase();
  if (!t) return false;
  return new RegExp(`\\b${escapeRe(t)}\\b`, "i").test(title);
}

function categoryMatches(row: CheapFeedRow, raw: string): boolean {
  const slug = String(raw).toLowerCase().trim();
  const rowCategory = (row.category || "").toLowerCase().trim();
  const title = row.title || "";

  // Exact category values this slug stands for (the same expansion the cheap read itself uses).
  const values = expandCategoryFilter([slug]).map((c) => String(c).toLowerCase());
  if (rowCategory && values.includes(rowCategory)) return true;

  // Slugs that lean on a whole-word title term list until the category backfill runs.
  const terms = CATEGORY_TITLE_FALLBACK_TERMS[slug];
  if (terms) return terms.some((term) => titleHasWholeWord(title, term));

  // A slug we cannot verify (a synthetic chip such as "trending", or an unknown value) is not a pass.
  return false;
}

/**
 * The Years-of-Experience chip is a title-keyword heuristic (see applySearchFilters). Mirrored conservatively:
 * when a title does not carry the words the SQL requires, the row is dropped rather than assumed to match.
 */
function experienceMatches(row: CheapFeedRow, raw: string): boolean {
  const exp = String(raw).toLowerCase().trim();
  if (!exp || exp === "all" || exp === "all experience") return true;
  const t = (row.title || "").toLowerCase();
  const has = (...words: string[]) => words.some((w) => t.includes(w));
  const seniorish = has("senior", "sr.", "sr ", "staff", "principal", "lead", "director", "head");
  const juniorish = has("junior", "jr", "entry", "associate", "intern", "graduate", "trainee");
  if (exp.includes("8") || exp.includes("lead") || exp.includes("staff") || exp.includes("principal")) {
    return has("staff", "principal", "lead");
  }
  if (exp.includes("3-5") || exp.includes("3 to 5") || exp.includes("mid")) return !seniorish && !juniorish;
  if (exp.includes("1-3") || exp.includes("1 to 3") || exp.includes("entry") || exp.includes("junior")) {
    return juniorish && !has("senior", "sr.", "staff", "principal", "lead");
  }
  if (exp.includes("5") || exp.includes("senior") || exp.includes("sr")) return has("senior", "sr.");
  return false; // an unrecognised chip value is not a pass
}

/**
 * Does this cheap-read row satisfy every active strict filter? `now` is injectable so the date window is
 * deterministic in tests.
 */
export function cheapRowMatchesStrictFilters(row: CheapFeedRow, filters: StrictFeedFilters, now: number = Date.now()): boolean {
  if (isSet(filters.category) && !categoryMatches(row, String(filters.category))) return false;

  if (filters.remoteOnly && row.remote !== true) return false;

  if (isSet(filters.countryCode)) {
    const code = String(filters.countryCode).toUpperCase().trim();
    const rowCode = (row.country_code || "").toUpperCase().trim();
    // The SQL ORs in the remote-anywhere sentinel, so a worldwide-remote row is in scope for any country.
    if (rowCode !== code && rowCode !== REMOTE_ANYWHERE_CODE) return false;
  }

  if (isSet(filters.location)) {
    const loc = String(filters.location).toLowerCase().trim();
    if (!(row.location || "").toLowerCase().includes(loc)) return false;
  }

  if (isSet(filters.jobType) && !matchesJobTypeFilter(row.job_type, String(filters.jobType))) return false;

  if (isSet(filters.level) && !matchesExperienceLevelFilter({ title: row.title, job_type: row.job_type }, String(filters.level))) {
    return false;
  }

  if (isSet(filters.experience) && !experienceMatches(row, String(filters.experience))) return false;

  if (isSet(filters.workModel) && !matchesWorkModelFilter({ remote: row.remote, location: row.location, remoteScope: row.remote_scope }, String(filters.workModel))) {
    return false;
  }

  if (isSet(filters.date)) {
    const cutoff = datePostedCutoff(String(filters.date), now);
    if (cutoff) {
      const posted = row.posted_at ? Date.parse(row.posted_at) : Number.NaN;
      // A NULL posted_at never passes an active window (same rule as the SQL).
      if (!Number.isFinite(posted) || posted < Date.parse(cutoff)) return false;
    }
  }

  if (isSet(filters.salaryMin)) {
    const min = Number(filters.salaryMin);
    if (Number.isFinite(min) && min > 0) {
      const rowMin = row.salary_min === null || row.salary_min === undefined ? Number.NaN : Number(row.salary_min);
      // SQL: salary_min is not null AND salary_min >= min.
      if (!Number.isFinite(rowMin) || rowMin < min) return false;
    }
  }

  return true;
}

/** Keeps only the rows that survive every active strict filter. */
export function filterCheapRows<T extends CheapFeedRow>(rows: readonly T[], filters: StrictFeedFilters, now: number = Date.now()): T[] {
  if (!hasAnyStrictFilter(filters)) return [...rows];
  return rows.filter((row) => cheapRowMatchesStrictFilters(row, filters, now));
}
