/**
 * The demo's score is a placeholder, never a computation.
 *
 * Owner, 16 Dec 2026 (app chat, verbatim): "demo demo ka score jo hoga wo dummy rakhna" - the score in the demo is a
 * dummy. Not the real one, and not a real computation dressed up as one.
 *
 * Until today the demo route scored each row against a fixed sample resume held server-side, through the same scorer
 * the signed-in feed uses. That was right while the demo was a post-onboarding walkthrough for a reader who had their
 * own resume on file. It is wrong now that the demo comes before the resume exists: a number produced from someone
 * else's sample profile is a real computation presented as that reader's own score.
 *
 * So the demo reads this ladder instead. It is a constant. Nothing about it is derived from a resume, a job row, a
 * category or the clock, and no code path may make it depend on any of them - the whole point is that it cannot vary
 * with who is looking.
 *
 * A ladder rather than one number repeated: ten cards reading "78% match" looks like a broken screen, and the owner
 * asked for a dummy score, not a visibly broken one. The values are fixed per position in the tour, so the same tour
 * shows the same numbers to everyone.
 *
 * Owner, 28 Dec 2026 (app chat, via Main): "Preview score should be 95 92 89 84 ese doo". The head is his four
 * numbers in his order; the tail below 84 is the ladder this file already carried, so the shape past the first four
 * cards is unchanged. Still a constant: nothing here is derived from a row, a reader or the clock.
 */
export const DEMO_DUMMY_SCORES = [
  95, 92, 89, 84, 81, 78, 74, 71, 69, 66,
  63, 61, 58, 56, 54, 52, 50, 48, 46, 44,
  42, 40, 38, 37, 36, 35, 34, 33, 32, 31,
] as const;

/**
 * The placeholder score for a row, by its position in the tour.
 *
 * Past the end of the ladder the last value repeats rather than inventing a number. The ladder carries one value per
 * id a guest page can hold (DEMO_GUEST_MAX_IDS = 30), so a full page still reads as a ladder rather than as the same
 * number repeated from row ten; the repeat is the guard for a caller that ignores the ceiling.
 */
export function demoDummyScore(index: number): number {
  if (!Number.isFinite(index) || index < 0) return DEMO_DUMMY_SCORES[DEMO_DUMMY_SCORES.length - 1];
  const at = Math.floor(index);
  return at < DEMO_DUMMY_SCORES.length
    ? DEMO_DUMMY_SCORES[at]
    : DEMO_DUMMY_SCORES[DEMO_DUMMY_SCORES.length - 1];
}
