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
 *   date posted, job type, level, location, country
 *
 * Two filters were removed from the ladder outright (owner, 13 Dec, second report on the same screenshot): the
 * CATEGORY the reader picked and the WORK MODEL they ticked. A relaxed category answered a Design search with
 * engineering jobs wearing a "Broader match" tag and a match score, and a relaxed work model answers a "Remote" chip
 * with on-site rows. Both are statements the reader made on the screen in front of them, and widening past either is
 * answering a question they did not ask. Fewer honest rows beats more rows that are not what was asked for.
 *
 * Salary is NOT on the ladder (owner, 13 Dec). It was the first rung, and relaxing it served jobs under a floor the
 * reader had set: a stated salary below the floor came back as if it were a match, which reads as a broken product and
 * contradicts the rule the privacy matrix already encodes - unknown salary is shown, known-and-below-floor is hidden.
 * A floor is a statement about the reader's own life, not a preference to widen. The floor stays hard on every rung;
 * a reader who wants to see below it asks for that explicitly (`belowFloor=1`), and those rows are marked the same way
 * a relaxed row is, so nothing widens silently.
 *
 * Why this order:
 * - Date is a refinement of the same intent, and dropping it still answers the question the reader asked ("these
 *   jobs, around now").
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
  "date",
  "job_type",
  "seniority",
  "place",
  "other_countries",
] as const;

export type LadderRung = (typeof LADDER_RUNGS)[number];

/** The rung's key in the tier-continuation contract, for the rungs that still exist. */
export const RUNG_RELAXATION: Record<LadderRung, Relaxation> = {
  date: "date",
  job_type: "job_type",
  seniority: "seniority",
  place: "place",
  other_countries: "other_countries",
};

/**
 * Vocabulary for relaxations that are NOT rungs any more (owner, 13 Dec: the category and the work model stopped
 * being rungs). Kept as their own map rather than inside the rung maps, because a rung map keyed by LadderRung must
 * contain exactly the rungs - adding a key back to it is a compile error, which is the guard. A row can still carry
 * `role` (the tail's own reason, or a page cached before the change), and the card must still say what it means.
 */
export const NON_RUNG_RELAXATION: Record<string, Relaxation> = {
  work_model: "work_model",
  category: "role",
};

/** What the reader is told gave way. Plain nouns, because they sit on a card next to the category pill. */
export const RUNG_LABEL: Record<LadderRung, string> = {
  date: "Date posted",
  job_type: "Job type",
  seniority: "Level",
  place: "Location",
  other_countries: "Country",
};

/** The label for a relaxation that is not a rung any more. Same rule as NON_RUNG_RELAXATION above. */
export const NON_RUNG_LABEL: Record<string, string> = {
  work_model: "Work model",
  category: "Category",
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
 * carries. This is the relaxation name for that, and it is not a ladder rung - no filter gave way, the query itself was
 * cheaper than the one asked for.
 */
export const DEGRADED_RELAXATION = "slow_search";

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
  // Also not rungs any more: the category and the work model stopped being rungs on 13 Dec, but a row can still
  // carry `role` (the tail's own reason, a page cached before the change) or `work_model` (a stale page). The
  // reader should read "Category", not the contract's internal key. These labels live in NON_RUNG_LABEL so the rung
  // maps stay exactly the rungs.
  byRelaxation.set("role", NON_RUNG_LABEL.category);
  byRelaxation.set("work_model", NON_RUNG_LABEL.work_model);
  return relaxations.map((r) => byRelaxation.get(r) ?? r);
}

/** "A", "A and B", "A, B and C" - a list that ends where it should. */
function joinLabels(labels: string[]): string {
  if (labels.length <= 1) return labels[0] ?? "";
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

/** The sentence a card or a list header shows for one row's relaxations. */
export function relaxedReason(relaxations: readonly string[] | null | undefined): string | null {
  // A row from a degraded read says that, in the same pill: the list was widened by a slow query, not by a filter the
  // reader set, and the sentence has to be true about which of the two happened.
  if (relaxations?.includes(DEGRADED_RELAXATION)) {
    return "Shown because search was slow, so this list is wider than your filters";
  }
  const labels = rungLabels(relaxations);
  if (labels.length === 0) return null;
  // The one widening the reader chose rather than one we made for them, and it says exactly that.
  if (relaxations!.length === 1 && relaxations![0] === SALARY_FLOOR_RELAXATION) {
    return "Shown because you asked to see jobs below your salary floor";
  }
  return `Shown because your ${joinLabels(labels)} ${labels.length > 1 ? "filters were" : "filter was"} relaxed`;
}
