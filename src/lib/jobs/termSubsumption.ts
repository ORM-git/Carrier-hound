/**
 * src/lib/jobs/termSubsumption.ts
 *
 * Collapse an OR of leading-wildcard substring branches to the smallest set that matches the same rows.
 *
 * `title ilike '%engineer%'` already matches every title that `title ilike '%data engineer%'` matches,
 * so a longer term can never add a row to an OR that already carries one of its substrings. On the live
 * full-stack profile (Full Stack Developer / Data Engineer / Senior Software Engineer plus a parsed
 * resume) the relevance prefilter generated 71 branches of which 41 were redundant: `%engineer%` alone
 * covers 15 of them (platform / infrastructure / cloud / mobile / qa / test / automation / security /
 * application / devops / data / ml / ai engineer, engineering manager, forward deployed engineer).
 *
 * Dropping them is not a narrowing of the pool: the OR matches exactly the same rows before and after
 * (proven by execution in relevancePrefilterSubsumption.test.ts, not by argument). It is not a term cap
 * either - a cap slices the pool, this does not. What it buys is a smaller predicate for the planner on
 * a query whose leading wildcards cannot use an index.
 */

export interface SubsumedTerm {
  /** The branch that was dropped. */
  term: string;
  /** The kept branch that already matches every row the dropped one could. */
  by: string;
}

/**
 * Split `terms` into the branches worth sending and the ones another branch already covers.
 *
 * Kept terms stay in their original order, so the generated clause is stable across calls and its diff
 * is readable. A term with several subsumers reports the shortest (the most general) one; ties go to
 * the earlier term in the input.
 */
export function collapseSubsumedTerms(terms: readonly string[]): { kept: string[]; subsumed: SubsumedTerm[] } {
  const lowered = terms.map((t) => t.toLowerCase());
  const kept: string[] = [];
  const subsumed: SubsumedTerm[] = [];
  for (let i = 0; i < lowered.length; i++) {
    const term = lowered[i];
    let by: string | null = null;
    for (let j = 0; j < lowered.length; j++) {
      if (j === i) continue;
      const other = lowered[j];
      // A distinct term is a strict substring only if it is shorter; equal-length terms cannot subsume.
      if (other.length >= term.length || !term.includes(other)) continue;
      if (by === null || other.length < by.length) by = other;
    }
    if (by === null) kept.push(term);
    else subsumed.push({ term, by });
  }
  return { kept, subsumed };
}
