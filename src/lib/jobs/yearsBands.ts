/**
 * Experience band as a real predicate on the stated required years (jobs.min/max_experience_years), multi-select.
 * Flag EXPERIENCE_BANDS_ENABLED, ships ON through SHIP_ON_FLAGS (25 Dec 2026). Param `yearsBands`: comma list of tokens "0-1", "1-3", "3-5", "5-8", "8+".
 * Overlap rule is the existing one (requiredYears.ts): inclusive overlap, a job that states no years is KEPT.
 * Needs the service key and the experience columns (same prerequisites as yearsMin/yearsMax).
 */
import { buildYearsClauseOn, YEARS_STATED_COLUMNS, type RequiredYearsRange } from "@/lib/jobs/requiredYears";
import { isFlagEnabled } from "@/lib/flags/flags";

export const EXPERIENCE_BANDS_FLAG = "EXPERIENCE_BANDS_ENABLED";

/**
 * On unless the variable says otherwise (25 Dec 2026).
 *
 * It used to be `v === "true"`, and the variable was set nowhere - not in a wrangler file, not in an env file, not in
 * SHIP_ON_FLAGS - so the bands had never run for a real reader: the Experience control rendered, the client sent
 * `yearsBands`, and both routes ignored it. A switch that is off in every environment is not a rollout, it is dead
 * code, and the filter it guarded looked shipped while changing nothing.
 *
 * The old path is not lost: an explicit false value turns the bands off, which is what a real rollout switch would
 * look like if this ever needs one again. Only a named false value counts, so an unset variable and a typo in it both
 * leave the bands on rather than silently disabling a filter the reader can see.
 */
export const experienceBandsEnabled = (v: string | undefined | null): boolean =>
  // One source of truth: the registry's `off_by_explicit_false` rule, plus SHIP_ON_FLAGS for the unset case. The
  // earlier local list of false-y words was a second implementation of the same rule, and two implementations of one
  // rule is how a flag ends up on in one place and off in another.
  isFlagEnabled(EXPERIENCE_BANDS_FLAG, typeof v === "string" ? { [EXPERIENCE_BANDS_FLAG]: v } : {});
export const YEARS_BANDS_PARAM = "yearsBands";

export const YEARS_BANDS: Record<string, RequiredYearsRange> = {
  "0-1": { min: 0, max: 1 },
  "1-3": { min: 1, max: 3 },
  "3-5": { min: 3, max: 5 },
  "5-8": { min: 5, max: 8 },
  "8+": { min: 8, max: null },
};

/** The list split into the bands that exist and the tokens that do not, so a route can name what it refuses (row 393). */
export function splitYearsBands(raw: string | null | undefined): { accepted: string[]; rejected: string[] } {
  const accepted: string[] = [];
  const rejected: string[] = [];
  for (const p of (raw || "").split(",")) {
    const t = p.trim().replace(/\s/g, "");
    if (!t) continue;
    const list = Object.prototype.hasOwnProperty.call(YEARS_BANDS, t) ? accepted : rejected;
    if (!list.includes(t)) list.push(t);
  }
  return { accepted, rejected };
}

export function parseYearsBands(raw: string | null | undefined): string[] {
  return splitYearsBands(raw).accepted;
}

/**
 * The row must STATE years before any band can match it (24 Dec 2026).
 *
 * `buildRequiredYearsClause` is deliberately null-tolerant: for a saved years range a job that states nothing is kept,
 * because "no requirement stated" is not a requirement the reader failed. A BAND is a different question - "show me
 * jobs that ask for 3-5 years" - and a job that states no years has not been shown to ask for anything. The client
 * (`leanList.ts`, `statedYearsRange`) already answers this way, and the two layers must not disagree about the same
 * band: the server would keep a null-year row and the client would then drop it, so the same filter would behave
 * differently depending on which layer got there first.
 */
// The stated-years test, over the populated pair. See buildYearsClauseOn for the measurement: the older
// min/max_experience_years pair is NULL on every active row, so testing it here excluded the whole corpus.
const STATES_YEARS = "or(experience_years_min.not.is.null,experience_years_max.not.is.null)";

/**
 * The rows that state no years at all: both populated bounds NULL.
 *
 * Why this exists (25 Dec 2026, predicate `is_active and status='active'`): most active rows state no years - roughly a
 * quarter state either bound, and fewer of the newest 500 do - so a band that only asks for stated overlap answers a
 * thin or empty page, and an empty page with no rung named is indistinguishable from "there are no such jobs". The band
 * is a preference, so it gives way: stated matches first, the rows that state nothing BELOW them, carrying the rung that
 * says so.
 *
 * Read this as ordering and one definition, NOT as a row-count fix: what excludes unstated rows today is STATES_YEARS,
 * conjoined with the band. The clause below is the same fact stated once, for the rung that serves those rows on purpose.
 */
export const UNSTATED_YEARS_CLAUSE = "and(experience_years_min.is.null,experience_years_max.is.null)";

/** One band as an overlap clause over a row that states years. Null when the band restricts nothing. */
function bandClause(band: RequiredYearsRange): string | null {
  // Over the pair ingest FILLS. The old pair (min_experience_years / max_experience_years) is NULL on every active row
  // (checked 25 Dec 2026), so a band built on it matched nothing and the page came back empty with no rung to explain it.
  const clause = buildYearsClauseOn(band, YEARS_STATED_COLUMNS);
  return clause ? clause : null;
}

/**
 * `and(...)` expression: the row states years AND its stated range overlaps any selected band.
 *
 * Null when nothing is selected. Rows with no stated years do not match - see STATES_YEARS above, and the flag's
 * description in `flags.ts`, which says the same thing.
 */
export function yearsBandsOrExpression(bands: string[]): string | null {
  const clauses = bands.map((b) => bandClause(YEARS_BANDS[b])).filter((c): c is string => Boolean(c));
  if (!clauses.length) return null;
  return `and(${STATES_YEARS},or(${clauses.join(",")}))`;
}

/**
 * The expression for the rung that gives the band away: the stated matches AND the rows that state nothing, so a narrow
 * band cannot answer an empty page while unstated rows sit in the table. Null when no band is selected, which keeps the
 * rung from being planned for a request that never set one.
 */
export function yearsBandsWithUnstatedExpression(bands: string[]): string | null {
  const stated = yearsBandsOrExpression(bands);
  if (!stated) return null;
  return `${stated},${UNSTATED_YEARS_CLAUSE}`;
}

/**
 * The bands a reader's Experience control value asks for, so the client sends the same vocabulary the server reads.
 *
 * The control's values are the four the drawer and the bar have always shown; the bands are the server's own tokens.
 * "5+ Years" is two bands because it has no upper bound: 5-8 and 8+ together are "5 or more". A value that is not a
 * band ("All Experience") maps to nothing, so no parameter is sent and the flag has nothing to gate.
 */
export function bandsForExperienceValue(value: string | null | undefined): string[] {
  const v = (value || "").trim().toLowerCase();
  if (!v || v === "all" || v === "all experience") return [];
  if (v.startsWith("1-3")) return ["1-3"];
  if (v.startsWith("3-5")) return ["3-5"];
  if (v.startsWith("5+")) return ["5-8", "8+"];
  if (v.startsWith("8+")) return ["8+"];
  return [];
}
