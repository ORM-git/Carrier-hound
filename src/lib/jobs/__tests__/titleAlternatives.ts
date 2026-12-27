/**
 * The terms a clause actually matches a title against: the alternatives inside every positive `title.imatch` branch,
 * with the regex escapes taken back off.
 *
 * Extracted rather than substring-matched on purpose. `expect(clause).toContain(term)` also passes when the term sits
 * in the chip's refusal list or in a category value, which is a guard that stays green while the thing it guards is
 * gone. This reads only the branches that ADD rows - a `title.not.imatch` refusal is not counted - so a term that
 * leaked into the refusal cannot satisfy it.
 *
 * A term that carries a LIKE wildcard is left as its own single-word branch by the collapse, and that form is read here
 * too, so a term is found whichever shape the builder gave it.
 */
const TITLE_IMATCH = /title\.imatch\.\\(?:y\(([^)]*)\)\\y|y([^,)]*)\\y)/g;

export function titleAlternatives(clause: string): string[] {
  const out: string[] = [];
  for (const match of clause.matchAll(TITLE_IMATCH)) {
    const body = match[1] ?? match[2];
    for (const alternative of body.split("|")) out.push(alternative.replace(/\\(.)/g, "$1"));
  }
  return out;
}
