/**
 * Employers' own test postings, and only those.
 *
 * Measured on the live corpus (22 Dec 2026, active rows): 19 titles starting "Test Job", 3 carrying a
 * whole word "Dummy", 1 saying "do not delete" - 22 rows in all, every one plainly an employer's own
 * test entry ("Test Job - Do Not Delete", "Test Job 08.10.2026 A", "Data Referral- Dummy ID").
 *
 * Narrow on purpose. Nothing here drops a title that merely contains "test": "Test Engineer" and
 * "QA Tester" are real jobs and this corpus has 5,701 active rows with "test" in the title.
 *
 * A FOURTH PATTERN WAS DELIBERATELY NOT ADDED: "ends with (copy)". It looked like the same clutter and
 * matched 49 active rows, but among them were "Associate Creative Director (Copy)" at greenhouse,
 * "Creative Director, Brand (Copy)" and "Cookie Delivery Driver (copy)" - real postings where "copy"
 * means copywriting, or a real posting the board duplicated. The count caught it before the rule shipped.
 * Board duplicates are a duplicate problem with their own rules; a title filter is the wrong instrument.
 *
 * On the regexes: these run in JavaScript, where `\b` is a word boundary. In Postgres `\b` is a
 * backspace and the boundary is `\y`, which is how a first count of these rows came back 0 against a
 * corpus that had 19 of them - a zero from a broken pattern reads exactly like a clean corpus.
 */
const TEST_POSTING_PATTERNS: readonly RegExp[] = [
  /^test job\b/i, // "Test Job", "Test Job - Do Not Delete", "Test Job 08.10.2026 A"
  /\bdummy\b/i, // whole word only: "Associate Process Manager - Dummy", "Data Referral- Dummy ID"
  /do not delete/i,
];

/** True when a posting's title marks it as the employer's own test entry. */
export function isTestPostingTitle(title: string | null | undefined): boolean {
  const t = (title || '').trim();
  if (!t) return false;
  return TEST_POSTING_PATTERNS.some((re) => re.test(t));
}
