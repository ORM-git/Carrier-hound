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
 *   salary, date posted, work model, job type, level, location, CATEGORY, country
 *
 * Why this order:
 * - Salary and date are refinements of the same intent, and dropping either still answers the question the reader
 *   asked ("these jobs, near this pay, around now").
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
  "salary",
  "date",
  "work_model",
  "job_type",
  "seniority",
  "place",
  "category",
  "other_countries",
] as const;

export type LadderRung = (typeof LADDER_RUNGS)[number];

/** The rung's key in the tier-continuation contract. The contract calls the category rung "role". */
export const RUNG_RELAXATION: Record<LadderRung, Relaxation> = {
  salary: "salary",
  date: "date",
  work_model: "work_model",
  job_type: "job_type",
  seniority: "seniority",
  place: "place",
  category: "role",
  other_countries: "other_countries",
};

/** What the reader is told gave way. Plain nouns, because they sit on a card next to the category pill. */
export const RUNG_LABEL: Record<LadderRung, string> = {
  salary: "Salary",
  date: "Date posted",
  work_model: "Work model",
  job_type: "Job type",
  seniority: "Level",
  place: "Location",
  category: "Category",
  other_countries: "Country",
};

/** The card pill for a row that only appears because a filter gave way. Same size and weight as the other pills. */
export const RELAXED_PILL = "Broader match";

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
  return relaxations.map((r) => byRelaxation.get(r) ?? r);
}

/** "A", "A and B", "A, B and C" - a list that ends where it should. */
function joinLabels(labels: string[]): string {
  if (labels.length <= 1) return labels[0] ?? "";
  return `${labels.slice(0, -1).join(", ")} and ${labels[labels.length - 1]}`;
}

/** The sentence a card or a list header shows for one row's relaxations. */
export function relaxedReason(relaxations: readonly string[] | null | undefined): string | null {
  const labels = rungLabels(relaxations);
  if (labels.length === 0) return null;
  return `Shown because your ${joinLabels(labels)} ${labels.length > 1 ? "filters were" : "filter was"} relaxed`;
}
