/**
 * A row that is on the page because a filter gave way must not be thrown away by the same filter on the client.
 *
 * Owner, 14 Dec, from the live capture: with Engineering & Software + Part-time, the server answered 25 rows and said
 * plainly that the job-type filter had relaxed (rung "job_type", 20 of the 25 rows relaxed). The page rendered 5 - the
 * strict ones - because the filter bar re-applies every filter to the rows it receives. So the server-side ladder and
 * the client-side filter disagreed, and the disagreement deleted exactly the rows the "Broader match" pill exists for.
 * A relaxed row that is filtered out again cannot be marked, because it never renders.
 *
 * The rule here is the client half of the ladder's own contract: a row that says a filter relaxed for it is shown, and
 * the card says which filter it was. The keys are the ladder's relaxation names (relaxationLadder.ts), not the labels.
 */

export type RelaxationKey =
  | "role"
  | "salary"
  | "seniority"
  | "place"
  | "work_model"
  | "date"
  | "job_type"
  | "experience"
  | "other_countries";

export interface RelaxationCarrier {
  tierProvenance?: { tier: number; relaxations?: readonly string[] | null } | null;
}

/** True when this row is only on the page because `rung` gave way for it. */
export function relaxedBy(row: RelaxationCarrier | null | undefined, rung: RelaxationKey): boolean {
  const relaxations = row?.tierProvenance?.relaxations;
  if (!relaxations || relaxations.length === 0) return false;
  return relaxations.includes(rung);
}

/**
 * The client filter in one line: a row passes when it matches the reader's filter, or when the server already said
 * that filter relaxed to bring the row in. Used for every filter the ladder can step down, so the two sides cannot
 * drift into dropping different rows again.
 */
export function passesFilter<T extends RelaxationCarrier>(row: T, rung: RelaxationKey, matches: (row: T) => boolean): boolean {
  return relaxedBy(row, rung) || matches(row);
}

/**
 * The filters a list has given up so far, over every page of it (row 356). One rung opens per page, so each page names
 * only its own. Returns the same array when nothing is new, so a state setter does not re-render for it.
 */
export function mergeRelaxedLabels(named: string[], added: readonly string[]): string[] {
  const fresh = [...new Set(added)].filter((label) => label.trim().length > 0 && !named.includes(label));
  return fresh.length > 0 ? [...named, ...fresh] : named;
}
