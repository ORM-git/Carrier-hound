/**
 * One predicate instead of N for the title hints a chip ORs together (22 Dec 2026).
 *
 * The builders in this folder emit one PostgREST branch per title hint: `title.ilike.%phrase%` for a substring hint and
 * `title.imatch.\yword\y` for a whole-word one. A chip with 21 hints, a multi-select request that expands to 37, and the
 * level bands on top of them produced statements with dozens of title branches, and the SQL lane measured two of them at
 * 1.36s and 1.95s of execution with 8,500-61,000 buffers a call. Nothing indexes a 20-way OR of substrings: the cost is
 * per-row pattern evaluation, once per branch.
 *
 * This collapses the branches into at most two, without changing what any of them matches:
 * - every substring hint becomes one alternation, `title.imatch.(a|b|c)`, which is a case-insensitive substring match
 *   for each alternative - exactly what `ilike.%a%` meant;
 * - every whole-word hint becomes `title.imatch.\y(a|b)\y`, which is the same boolean match as ORing `\ya\y|\yb\y`.
 *
 * The row set is the property, and it is pinned by a replay matrix over `matchesPostgrestOr`, not by inspection. The
 * client twin (`jobMatchesFunction`) reads this clause string and turns it back into a RegExp, so it follows the
 * collapse by construction - that is why the two cannot drift here.
 *
 * Guards, all of them because a regex is not an ilike:
 * - a hint containing `%` or `_` is refused and left as its own `ilike` branch: those are wildcards in a LIKE and
 *   literals in a regex, so collapsing one would change what it matches. None of the current hints has one.
 * - regex metacharacters in a hint are escaped.
 * - a single hint is left exactly as it was (no alternation to collapse, nothing to gain).
 * - an empty list adds nothing.
 */

const SUBSTRING_BRANCH = /^title\.ilike\.%(.*)%$/;
const WORD_BRANCH = /^title\.imatch\.\\y(.*)\\y$/;

/** Characters that mean something to Postgres' ARE. Escaped so a hint matches literally. */
const escapeForRegex = (value: string): string => value.replace(/[.^$*+?()[\]{}|\\]/g, "\\$&");

/** True when the hint cannot be expressed as a regex with the same meaning. */
const unsafeForRegex = (value: string): boolean => /[%_]/.test(value);

/**
 * A hint that cannot be sent at all: a quote or a comma inside a value breaks PostgREST's `or(...)` grammar (the comma
 * splits branches at the top level, the quote ends a quoted value), and parentheses change the shape. Such a hint is
 * dropped rather than folded - a value we cannot express safely is a value we must not send - and a cell asserts that
 * no hint in the tables today is dropped, so the guard cannot silently shrink a chip.
 */
const unsendable = (value: string): boolean => /["',()]/.test(value);

export function collapseTitleBranches(branches: readonly string[]): string[] {
  const substringHints: string[] = [];
  const wordHints: string[] = [];
  const kept: string[] = [];

  for (const branch of branches) {
    const substring = SUBSTRING_BRANCH.exec(branch);
    if (substring) {
      if (unsendable(substring[1])) continue;
      if (unsafeForRegex(substring[1])) kept.push(branch);
      else substringHints.push(substring[1]);
      continue;
    }
    const word = WORD_BRANCH.exec(branch);
    if (word) {
      if (unsendable(word[1])) continue;
      if (unsafeForRegex(word[1])) kept.push(branch);
      else wordHints.push(word[1]);
      continue;
    }
    kept.push(branch);
  }

  if (substringHints.length > 1) {
    kept.push(`title.imatch.(${substringHints.map(escapeForRegex).join("|")})`);
  } else if (substringHints.length === 1) {
    kept.push(`title.ilike.%${substringHints[0]}%`);
  }

  if (wordHints.length > 1) {
    kept.push(`title.imatch.\\y(${wordHints.map(escapeForRegex).join("|")})\\y`);
  } else if (wordHints.length === 1) {
    kept.push(`title.imatch.\\y${wordHints[0]}\\y`);
  }

  return kept;
}
