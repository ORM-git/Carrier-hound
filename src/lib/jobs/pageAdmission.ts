import { sharedRawScore } from "./displayScore";
import type { OnboardingAnswers } from "./recommendations";

/**
 * The admission rule for a page of rows that came straight from the database.
 *
 * The ranked path drops a row whose score is not positive before it is served ("a zero-scoring row is not for this
 * reader"). A DB-paged request never runs that path - its rows ARE the page, and the scorer only labels them afterwards -
 * so a row with total 0 and every part 0 reached a card with a number on it (measured live, Marketing + India).
 *
 * A row that cannot be scored at all (no answers) is kept: nothing was measured, which is a different thing from a
 * measured zero. The page comes up short on purpose; the caller keeps hasNextPage true so the reader's next page fills
 * the gap instead of the gap being padded with rows that do not match.
 */
export function dropZeroScoringRows<T extends { id?: unknown }>(
  rows: T[],
  answersFor: (row: T) => OnboardingAnswers | null,
  isPro: boolean,
  scoredAt: number,
): T[] {
  return rows.filter((row) => {
    const answers = answersFor(row);
    if (!answers) return true;
    const raw = sharedRawScore(row, answers, isPro, scoredAt);
    return raw === null || raw > 0;
  });
}
