/**
 * What the seniority chip should say, or null when it should not draw at all.
 *
 * The ingest stored the literal string "unknown" for rows whose title states no level (#3816 maps that to NULL at the
 * write sites), so the column can legitimately hold a value that is not a level. A chip is a statement about the
 * posting: drawing "Unknown" beside a job claims the posting said something it never said. Absent and "unknown" both
 * mean "no level stated", and neither draws.
 */
export function seniorityChipText(value: string | null | undefined): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  if (trimmed.toLowerCase() === "unknown") return null;
  return trimmed;
}
