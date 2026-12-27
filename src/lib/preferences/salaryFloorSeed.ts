/* The saved salary floor, and whether the control may adopt it.
 *
 * Main, 19 Dec 2026: "a saved preference that is applied but not shown is worse than one that is not applied, because
 * the reader can neither discover nor undo it... the test that catches this family is not 'the request carries the
 * value' but 'the control displays the value the request carries'." The Min Salary control is seeded from the saved
 * floor for exactly that reason - the route applies it whether or not the control shows it.
 *
 * The reader's own floor wins, and the only trustworthy record of it is the request as it arrived. The first version of
 * this seeding read `window.location.search` when the preferences read answered, by which time the page's own URL-sync
 * effect had already rewritten the URL without the parameter: the guard saw an empty request every time and seeded the
 * saved floor over a floor the reader had asked for. Reading the search once, at first render, is what makes the guard
 * real - and it is why this lives in a function that can be tested on its own rather than inline in a 4,000-line page.
 */

/** The floor the request named, from the same aliases the page restores from. */
export function salaryFloorFromRequest(search: string): string {
  const params = new URLSearchParams(search);
  return (
    params.get("salaryMin") ??
    params.get("minSalary") ??
    params.get("salary_min") ??
    params.get("salary") ??
    ""
  );
}

/** What the Min Salary control is seeded with: the saved floor only when the request named none. */
export function savedSalaryFloorSeed(requestSearch: string, savedMinSalary: unknown): string {
  if (Number(salaryFloorFromRequest(requestSearch)) > 0) return "";
  const saved = Number(savedMinSalary ?? 0);
  return Number.isFinite(saved) && saved > 0 ? String(saved) : "";
}

/** What the control holds after the saved floor was read again: a changed one, unless the reader's own floor is there. */
export function salaryFloorAfterSave(current: string, savedBefore: unknown, savedNow: unknown): string {
  const before = savedSalaryFloorSeed("", savedBefore);
  const now = savedSalaryFloorSeed("", savedNow);
  return before !== now && (!(Number(current) > 0) || current === before) ? now : current;
}
