/**
 * One definition of what the feed gives way, and in what order, when a filtered pool runs out.
 *
 * Owner, 13 Dec (his words on the screenshots): "ek engineering catagory ke jobs jab tak khatam nhi hota he tab tak
 * dikhate raho filters halki halki loose karte hue" - keep showing the category he picked until it is genuinely
 * exhausted, loosening the *other* filters one at a time. The ladder that shipped on 11 Dec did the opposite: its
 * first rung was the category itself, so an Engineering filter turned into Finance, Other and Sales rows after the
 * sixth card with nothing on the card saying why. That is worse than a shorter list, because the filter the reader
 * set is the one thing they can see.
 *
 * So the order below is the fix, and it is the only place the order is written down. /api/jobs/recommended builds its
 * rung list from `planRungs` today; /api/jobs/search is the next change and will import the same function, so the two
 * routes cannot drift once both are wired:
 *
 *   date posted, job type, level, location, work model, category, country
 *
 * The WORK MODEL is ON the ladder (owner, 24 Dec, via Claude and main). It was taken off on 13 Dec for a reason that
 * still governs its shape: a relaxed work model answers a "Remote" chip with on-site rows, which is answering a
 * question the reader did not ask. So the rung is not "drop the work-model filter" - it admits only the rows the strict
 * filter refused, which is why a reader who asked for remote never meets an on-site row inside the list they asked for,
 * and the row's own pill says what it is rather than a divider or a banner (the owner's no-label rule). Read this
 * paragraph and LADDER_RUNGS together: a rung whose query comes out identical to the strict one is not a rung, and that
 * is exactly what happened on /api/jobs/search while it cleared only half the clauses the strict filter applies.
 *
 * The CATEGORY is the second-to-last rung, not the first (owner, 13 Dec: it may be loosened as the last rung; settled
 * 14 Dec). A Design search answered with engineering rows from row seven, with nothing saying why, is what the 11 Dec
 * order did wrong; the fix is to move the rung to the end rather than remove it. So the reader's own category gives
 * way only after every softer filter has, and the feed only leaves the country after the category itself has.
 *
 * Salary is NOT on the ladder (owner, 13 Dec). It was the first rung, and relaxing it served jobs under a floor the
 * reader had set: a stated salary below the floor came back as if it were a match, which reads as a broken product and
 * contradicts the rule the privacy matrix already encodes - unknown salary is shown, known-and-below-floor is hidden.
 * A floor is a statement about the reader's own life, not a preference to widen. The floor stays hard on every rung;
 * a reader who wants to see below it asks for that explicitly (`belowFloor=1`), and those rows are marked the same way
 * a relaxed row is, so nothing widens silently.
 *
 * Why this order:
 * - DATE IS NOT A RUNG (main, 20 Dec 2026, and told to the owner). It was the first rung and it was the one relaxation a
 *   card cannot reveal: a page of 25 rows none of which was posted in the last 24 hours still looks like an answer to
 *   "last 24 hours", and nothing on a card says otherwise. Every other rung leaves the fact on the card - the job type,
 *   the place, the category - so a reader who looks can see the mismatch. A filter whose violation is invisible must not
 *   relax, so a date filter with nothing behind it returns a short page with an honest hasNextPage instead.
 * - Work model and job type are preferences the reader ticked, not the subject of the search.
 * - Level next: it narrows within the category rather than replacing it.
 * - Location is narrower than country, so it opens before country does.
 * - Category is the reader's own statement of what they want. It relaxes only after everything softer has, and only
 *   just before country, which the owner treats as the hard edge (worldwide/open remote only, never a restricted
 *   region or an on-site row).
 * - Country is last and never opens beyond worldwide/open remote (row 71 T7).
 *
 * Every rung that actually contributed a row is carried on that row (`tierProvenance`), summarised in the response
 * (`relaxed`) and sent as `x-cm-relaxed`, so a widened row can never appear as if it were a strict match.
 */
import type { Relaxation } from "@/lib/checklist/tierContinuation";

/** Softest first, the reader's own category second to last, country last. */
export const LADDER_RUNGS = [
  "job_type",
  // The Experience band, added 25 Dec 2026. It is a preference the reader ticked, like the job type, so it opens early -
  // but only for an EMPTY page: a band the corpus can answer must never be given away on a page that has rows, or the
  // filter would look like it did nothing. Most rows state no years at all (21 of the newest 25 measured live), so
  // without this rung a narrow band answers an empty page over a corpus of hundreds of thousands.
  "experience",
  "seniority",
  "place",
  // The work model is a rung again (owner, 24 Dec, via Claude and main): it was taken off the ladder on 13 Dec because
  // a relaxed work model answered a "Remote" chip with on-site rows and nothing said why. It returns after place and
  // before category, and it carries the rule that made it safe the second time: the rung's rows are the ones the
  // strict filter did NOT admit, so a reader who asked for remote never sees an on-site row inside the list they asked
  // for. No divider and no banner - the owner's standing no-label rule - the row's own pill says it.
  "work_model",
  "category",
  // A pick made from the job-function sheet is the reader's own statement of what they want, the same claim `category`
  // makes for the legacy `?category=` spelling - so it sits beside it, after every softer filter and just before the
  // feed leaves the country (25 Dec 2026). It is a rung of its own rather than the category rung wearing the pick's
  // value: the rung that gives way has to be the one the reader actually set, or the row's pill names a filter he never
  // used. The two are never planned together - `category` only from `?category=`, this one only from a pick.
  "job_function",
  "other_countries",
] as const;

export type LadderRung = (typeof LADDER_RUNGS)[number];

/** The rung's key in the tier-continuation contract, for the rungs that still exist. */
export const RUNG_RELAXATION: Record<LadderRung, Relaxation> = {
  job_type: "job_type",
  experience: "experience",
  seniority: "seniority",
  place: "place",
  work_model: "work_model",
  // The rung and the contract now use the same word (owner, 16 Dec, via main): the data must say what was actually
  // loosened, because that is what makes a relaxed row reversible. Old cursors carry "role"; the route maps it on read.
  category: "category",
  job_function: "job_function",
  other_countries: "other_countries",
};

/**
 * Vocabulary for relaxations that are NOT rungs (owner, 13 Dec: the work model stopped being one). Kept as its own map
 * rather than inside the rung maps, because a rung map keyed by LadderRung must contain exactly the rungs - adding a
 * key back to it is a compile error, which is the guard. A row can still carry `work_model` (the tail's own reason, or
 * a page cached before the change), and the card must still say what it means.
 */
export const NON_RUNG_RELAXATION: Record<string, Relaxation> = {
  // Empty since 24 Dec: the work model became a rung again (see LADDER_RUNGS). The map stays because a relaxation
  // that is not a rung still needs a home the day one appears again.
};

/** What the reader is told gave way. Plain nouns, because they sit on a card next to the category pill. */
/**
 * The reader's word for each rung, plus one entry for a rung that no longer exists.
 *
 * `date` left the ladder on 20 Dec: the tail now keeps the date window instead of clearing it, so no new response can
 * carry a `date` relaxation. The label stays anyway, because a label map is not the rung list - a stored or cached
 * response from before the change can still carry one, and without this entry `rungLabels` falls back to the raw token
 * and a card renders the literal word "date" to a reader. Typed as an extra key rather than a rung so the rung maps
 * stay exactly the rungs, the same rule NON_RUNG_LABEL follows.
 */
export const RUNG_LABEL: Record<LadderRung, string> & { date: string } = {
  date: "Date posted",
  job_type: "Job type",
  experience: "Experience",
  seniority: "Level",
  place: "Location",
  work_model: "Work model",
  category: "Category",
  job_function: "Job function",
  other_countries: "Country",
};

/** The label for a relaxation that is not a rung any more. Same rule as NON_RUNG_RELAXATION above. */
export const NON_RUNG_LABEL: Record<string, string> = {
  work_model: "Work model",
  // Filters that no rung gives way on. Only a fallback read drops them, and that read names them.
  required_years: "Required years",
  search: "Search words",
  source_type: "Source type",
  company: "Company",
  included_companies: "Included companies",
  excluded_companies: "Excluded companies",
  excluded_titles: "Excluded title words",
  industry: "Industry",
  job_exclusions: "Job exclusions",
  // Not a rung and not a filter: the marker every widened row carries on a fallback page. It rides in the same
  // `relaxed.rungs` / `relaxed.labels` list as the filters, so without a label a surface that renders that list prints
  // the internal name - measured on the served build, `["Level","Work model","slow_search"]`. "Slow search" is the fact
  // the degraded notice already states in its own words, so this adds no vocabulary, only a label for a key that had
  // none.
  slow_search: "Slow search",
};

/** The filter that never relaxes on its own, and the word used when the reader lifts it themselves. */
export const SALARY_FLOOR_RELAXATION = "salary" as const;
export const SALARY_FLOOR_LABEL = "Salary";
export const BELOW_FLOOR_PARAM = "belowFloor";
/** True only for an explicit, reader-chosen widening past a salary floor: `belowFloor=1`. */
export function belowFloorRequested(value: string | null | undefined): boolean {
  const v = (value || "").trim().toLowerCase();
  return v === "1" || v === "true" || v === "yes";
}

/** The card pill for a row that only appears because a filter gave way. Same size and weight as the other pills. */
export const RELAXED_PILL = "Broader match";

/**
 * The marking for a row served by a fallback read rather than by the reader's own query.
 *
 * Owner, 14 Dec: a degraded answer that carries rows used to render as if it were the normal list - the flag was only
 * set when the fallback came back empty, so the page could not tell. The decision is that the reader is never told the
 * word "degraded" and never shown a banner: the rows themselves say it, with the pill every other widened row already
 * carries. This is the relaxation name for that, and it is not a ladder rung: it means the query was cheaper than the one
 * asked for, NOT that a filter gave way.
 *
 * That distinction is load-bearing (25 Dec 2026). The fallback rebuilds its own query, so a filter it does not carry is
 * silently gone - the years band was one, and a `0-1` request served `6+` rows marked only `slow_search`, which claims no
 * filter gave way. So a filter this path cannot carry is named as the rung it is, and a filter it can carry is carried.
 * This name is only honest about the read being cheaper.
 */
export const DEGRADED_RELAXATION = "slow_search";

/**
 * Relaxation names put back into the ladder's own order, whatever order they arrive in.
 *
 * A page is served in score order (owner, 13 Dec: every row shows its number and the page is ordered by it), so the
 * order the rows happen to arrive in says nothing about which filter gave way first. A summary built from the rows -
 * the `relaxed` block, the x-cm-relaxed header - must therefore be sorted by the ladder before it is shown, or it can
 * claim the country opened before the category did. Reasons that are not rungs keep a fixed place after them.
 */
const RELAXATION_ORDER: readonly string[] = [
  ...LADDER_RUNGS.map((rung) => RUNG_RELAXATION[rung] as string),
  SALARY_FLOOR_RELAXATION,
  "work_model",
  DEGRADED_RELAXATION,
];

export function orderRelaxations<T extends string>(relaxations: readonly T[]): T[] {
  const rank = (r: string) => {
    const i = RELAXATION_ORDER.indexOf(r);
    return i === -1 ? RELAXATION_ORDER.length : i;
  };
  return [...relaxations].sort((a, b) => rank(a) - rank(b));
}

/**
 * The rungs in ladder order, restricted to the filters this request actually set. A rung is never listed for a
 * filter the reader did not apply, so the order is a subset of LADDER_RUNGS and can never relax something absent.
 */
export function planRungs(active: Partial<Record<LadderRung, boolean>>): LadderRung[] {
  return LADDER_RUNGS.filter((rung) => active[rung] === true);
}

/** Reader-facing names for the rungs a row carries, in ladder order. Unknown keys pass through unchanged. */
export function rungLabels(relaxations: readonly string[] | null | undefined): string[] {
  if (!relaxations || relaxations.length === 0) return [];
  const byRelaxation = new Map<string, string>(
    LADDER_RUNGS.map((rung) => [RUNG_RELAXATION[rung] as string, RUNG_LABEL[rung]]),
  );
  // Not a rung, but it is a reason a row can carry: the reader asked to see below their salary floor. The label is
  // the same word the ladder would have used, so the card reads the same either way.
  byRelaxation.set("salary", SALARY_FLOOR_LABEL);
  // Also not a rung any more (20 Dec), and still a reason a cached row can carry: see the RUNG_LABEL comment.
  byRelaxation.set("date", RUNG_LABEL.date);
  // Also not a rung: the work model stopped being one on 13 Dec, but a row can still carry `work_model` (the tail's
  // own reason, a page cached before the change). The reader should read "Work model", not the contract's internal
  // key. That label lives in NON_RUNG_LABEL so the rung maps stay exactly the rungs.
  for (const [name, label] of Object.entries(NON_RUNG_LABEL)) byRelaxation.set(name, label);
  return relaxations.map((r) => byRelaxation.get(r) ?? r);
}

/**
 * How many rungs one request may walk when the strict page comes up short.
 *
 * The ladder is five rungs (job type, seniority, place, category, country) and each rung is one bounded PostgREST
 * round trip inside the search route's LADDER_BUDGET_MS. Three is where the measured short page fills: the rungBudget
 * fixture sits at 17 of 25 rows after one rung, and the second, broader rung fills it. A request that needs a fourth
 * has already walked past the reader's own filters twice, and the honest answer there is the relaxed labelling plus the
 * tail. It lives here rather than in the route because a route.ts may only export its handlers and its config, and a
 * stray export fails the Next route-type check ("does not match the required types of a Next.js Route").
 */
export const MAX_RUNGS_PER_PAGE = 3;

/**
 * The rungs that answer WHAT the work is, as opposed to WHERE it is.
 *
 * The split exists to choose the divider's words, not to cap the walk. Main, 23 Dec 2026, from a live read: a reader
 * filtering Hospitality, Intern, Part-time, remote and past 24 hours was served a full-time SENIOR data manager under a
 * divider reading "More jobs outside Hospitality". The category had given way and so had the level and the job type -
 * three answers to three questions the reader had asked, replaced by three it had not - and the row could not say so,
 * because cumulative clearing had already spent all three on one read.
 *
 * WHY NOTHING ENFORCES A PER-PAGE CAP (main, 23 Dec 2026, withdrawing the rule that would have). With one rung per row
 * and the rung named on the row, a page may carry several of these rungs and no row can be "outside part-time" and
 * "outside hospitality" and "at other levels" at once. A reader who scrolls past page one meets page two relaxed on a
 * different dimension, each row saying what it gave up. A per-page cap would buy nothing the row's own label does not
 * already say, and it would cost pagination complexity: a page boundary per rung, and a continuation page that
 * re-serves rows because a rung reached mid-walk reads from its own top (measured on this tree before the cap was
 * withdrawn - page two came back with the strict row page one had already served).
 *
 * The vocabulary stays because the divider's words are chosen with it: what the work is, and where it is.
 */
export const LADDER_WHAT_RUNGS: readonly LadderRung[] = ["job_type", "seniority", "category"];

/** True for a rung in the "what" group above: what the work is, rather than where it is. */
export function isWhatRung(rung: LadderRung): boolean {
  return LADDER_WHAT_RUNGS.includes(rung);
}
