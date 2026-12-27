import { strict as assert } from "node:assert";
import { datePostedCutoff } from "../../src/lib/preferences/feedConstraints";

// Comments are stripped before matching: a comment between the cutoff assignment and the guard is not a change in
// behaviour, and a guard that fails on one teaches people to delete the comment rather than keep the invariant.
export const stripComments = (source: string): string =>
  source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/\/\/[^\n]*/g, "");

// Validate the actual call chain, not merely the presence of a helper import or comment.
export function verifyDateGuard(source: string, input: string): boolean {
  return new RegExp(`const\\s+postedCutoff\\s*=\\s*datePostedCutoff\\(${input}\\);\\s*if\\s*\\(postedCutoff\\)\\s*query\\s*=\\s*query\\.gte\\("posted_at",\\s*postedCutoff\\)`).test(stripComments(source));
}

/**
 * Any posted_at floor OTHER than the guarded postedCutoff has to be the statement-timeout retry floor, and only
 * that: it must be an optional parameter of the query builder, and every place it is passed has to sit in a
 * function that also tests isStatementTimeout() (the 57014 ladder). A new unguarded window added anywhere else
 * comes back as a violation instead of sliding through because the first guard still matched.
 */
export function retryWindowViolations(source: string, guardedVar = "postedCutoff"): string[] {
  const code = stripComments(source);
  const extra = new Set(
    [...code.matchAll(/\.gte\(\s*["']posted_at["']\s*,\s*([A-Za-z_$][\w$]*)\s*\)/g)]
      .map((m) => m[1])
      .filter((v) => v !== guardedVar)
  );
  const ladderAt = code.indexOf("isStatementTimeout(");
  const bad: string[] = [];
  for (const v of extra) {
    const declared = new RegExp(`\\b${v}\\s*\\?\\s*:\\s*string`).test(code);
    if (!declared) {
      bad.push(`${v} (not an optional retry parameter)`);
      continue;
    }
    // The retry floor has to be set by the 57014 ladder: somewhere after a statement-timeout test, this file has
    // to mention the window again (that is where it is computed and passed). A second window in a file with no
    // ladder, or one that the ladder never mentions, is not a retry floor.
    const setByLadder = ladderAt !== -1 && code.indexOf(v, ladderAt) !== -1;
    if (!setByLadder) bad.push(`${v} (passed outside the 57014 ladder)`);
  }
  return bad;
}

export function testDateGuardContract(): void {
  const now = Date.UTC(2026, 10, 25, 18);
  for (const value of [undefined, null, "", "all", "any", "invalid"]) {
    assert.equal(datePostedCutoff(value, now), null, `ordinary/invalid browse ${value} must not filter undated rows`);
  }
  for (const [window, days] of [["24h", 1], ["3d", 3], ["7d", 7], ["30d", 30]] as const) {
    assert.equal(datePostedCutoff(window, now), new Date(now - days * 86400000).toISOString());
  }
  const good = 'const postedCutoff = datePostedCutoff(dateParam); if (postedCutoff) query = query.gte("posted_at", postedCutoff);';
  assert(verifyDateGuard(good, "dateParam"));
  for (const bad of [
    good.replace('if (postedCutoff)', ''),
    good.replace('datePostedCutoff(dateParam)', 'datePostedCutoff("24h")'),
    good.replace('"posted_at"', '"created_at"'),
    good.replace('query = query.gte', 'other = other.gte'),
    good.replace('query.gte("posted_at", postedCutoff)', 'query'),
  ]) assert(!verifyDateGuard(bad, "dateParam"), `date guard mutation went undetected: ${bad}`);

  // A comment between the two lines is not a behaviour change, and must not read as one.
  const commented = good.replace('; if (postedCutoff)', ';\n    // retry floor below\n    if (postedCutoff)');
  assert(verifyDateGuard(commented, "dateParam"), "a comment between the cutoff and the guard was read as a missing guard");

  // The ladder: a retry-only floor is allowed, an unguarded second window is not.
  const ladder = `function build(dateParam?: string | null, postedAfter?: string | null) {
    const postedCutoff = datePostedCutoff(dateParam);
    if (postedCutoff) query = query.gte("posted_at", postedCutoff);
    if (postedAfter) query = query.gte("posted_at", postedAfter);
  }
  function page() { if (isStatementTimeout(err)) return fetchPageRows("exact", retryWindow()); return fetchPageRows("exact", postedAfter); }`;
  assert.deepEqual(retryWindowViolations(ladder), [], `a ladder floor inside the timeout path was flagged: ${retryWindowViolations(ladder)}`);
  const unguarded = `function build(postedAfter?: string | null) {
    const postedCutoff = datePostedCutoff(dateParam);
    if (postedCutoff) query = query.gte("posted_at", postedCutoff);
    if (postedAfter) query = query.gte("posted_at", postedAfter);
  }`;
  assert.deepEqual(retryWindowViolations(unguarded), ["postedAfter (passed outside the 57014 ladder)"], "an unguarded second window was not caught");
  const notAParameter = `function build() {
    const postedCutoff = datePostedCutoff(dateParam);
    if (postedCutoff) query = query.gte("posted_at", postedCutoff);
    const floor = "2026-12-01";
    if (floor) query = query.gte("posted_at", floor);
  }`;
  assert.deepEqual(retryWindowViolations(notAParameter), ["floor (not an optional retry parameter)"], "a window that is not a retry parameter was not caught");
}
