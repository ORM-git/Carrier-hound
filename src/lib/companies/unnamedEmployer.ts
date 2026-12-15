/**
 * Employer names that name a board, a tenant or a placeholder rather than an employer.
 *
 * Owner, 15 Dec 2026: 14 companies and 107 active rows carried one of these as the company name, and three of them
 * sat at the top of a category where a reader sees them first - "Emp 1" on finance, "LILT (Production)" on
 * marketing, "Coupang Internal" on operations. Fifteen of sixteen such names are real employers whose board name
 * carries the board's audience (those are merged into the employer, not hidden); the rest are stealth names, which
 * are legitimately unnamed, and tenant placeholders, which are garbage.
 *
 * THE RULE IS THE NAME PATTERN AND NOTHING ELSE. Do not add a domain check: 14,834 companies have no domain, so
 * "no domain" would sweep real employers out of the feed. A company is unnamed when its name matches below, and
 * the patterns are anchored or word-bounded for the same reason - "TestPros", "Testlio" and "Any Lab Test Now" are
 * real employers and must never match.
 *
 * One module, imported by every surface that builds a company name: the ingest when it creates the company row,
 * the radar's top-company lists (which build names from the jobs text and never read the companies table), the
 * ticker, the logo and profile workers, the sitemap. Two copies of this rule is how the flag and the pattern start
 * disagreeing about the same name.
 *
 * An unnamed company keeps its jobs in the feed. What it does not get is a company tile, a profile, a logo hunt or
 * a place at the top of a category.
 */
const UNNAMED_PATTERNS: readonly RegExp[] = [
  // Legitimately unnamed: a stealth or confidential employer. Anchored, because these words also appear inside real
  // company names ("Stealth BioTherapeutics" is a real company; "Stealthrocketrystartup" is not).
  /^stealth/i,
  /^confidential\b/i,
  /^undisclosed\b/i,
  // A tenant or board placeholder written by the employer's own system.
  /^do not use\b/i,
  /^emp\s*\d+$/i,
  /^test$/i,
  /^n\/?a$/i,
  /^(various|multiple|employer|client|company|unnamed|private employer)$/i,
  /^unnamed\b/i,
  /^private employer\b/i,
  /\b(talent pool|talent community|talent pipeline)\b/i,
  /\b(general|open) application\b/i,
];

/**
 * The garbage subset of the same list: names that identify nothing at all, as opposed to a stealth employer that is
 * deliberately unnamed. Only these are refused at the adapter; a stealth row keeps its job.
 */
const PLACEHOLDER_PATTERNS: readonly RegExp[] = [
  /^do not use\b/i,
  /^emp\s*\d+$/i,
  /^test$/i,
  /^n\/?a$/i,
  /^(various|multiple|employer|client|company|unnamed|private employer)$/i,
];

function matches(name: unknown, patterns: readonly RegExp[]): boolean {
  if (typeof name !== "string") return false;
  const trimmed = name.trim();
  if (!trimmed) return false;
  return patterns.some((re) => re.test(trimmed));
}

/** True when this name is not an employer's name: stealth, confidential, tenant placeholder or garbage. */
export function isUnnamedEmployerName(name: unknown): boolean {
  return matches(name, UNNAMED_PATTERNS);
}

/** True for the garbage subset only. A stealth employer is unnamed but not garbage: its job stays. */
export function isPlaceholderEmployerName(name: unknown): boolean {
  return matches(name, PLACEHOLDER_PATTERNS);
}
