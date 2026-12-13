/**
 * One posting, one card.
 *
 * Owner, 13 Dec, on the Mensa Brands "Video Editor Intern" appearing three times on one phone screen: the corpus held
 * three rows for one posting with three different ids, so no id-based de-duplication could ever touch it. This
 * collapses rows that describe the same posting - same company, same title - to the one the reader should see.
 *
 * What the key can and cannot tell apart, stated plainly: "same company and same title" is one key whether the rows
 * are one posting ingested three times (the Mensa case) or one role genuinely open in 1,086 stores (Albertsons Deli
 * Clerk, measured: 1,086 active rows). Both are one card on a discovery feed and neither is useful as 1,086 cards.
 * What the collapse must NOT do is imply the other rows do not exist: the caller reports how many it folded.
 *
 * Deterministic on purpose: the survivor is the freshest `posted_at`, and ties break on the lowest id, so the same
 * reader gets the same surviving row on page 1 and page 4. A survivor that changed between requests would show one
 * card twice at two positions, which is worse than the duplicate it replaced.
 */

export interface IdenticalPostingRow {
  id?: unknown;
  title?: string | null;
  company?: string | null;
  company_id?: string | null;
  posted_at?: string | null;
}

/** Case-folded, punctuation-stripped, whitespace-collapsed. `null` when there is no title to compare. */
function normalise(value: string | null | undefined): string {
  return String(value ?? "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N} ]+/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
}

/** The identity of a posting for this purpose: its company and its title, both normalised. */
export function postingKey(row: IdenticalPostingRow): string | null {
  const title = normalise(row.title);
  if (!title) return null; // nothing to compare: never collapse a row whose title we do not have
  const company = normalise(row.company) || normalise(row.company_id);
  return `${company}\u0000${title}`;
}

/** True when `a` is the row to keep over `b` for the same posting: freshest first, then lowest id. */
function betterSurvivor(a: IdenticalPostingRow, b: IdenticalPostingRow): boolean {
  const at = a.posted_at ?? "";
  const bt = b.posted_at ?? "";
  if (at !== bt) return at > bt;
  return String(a.id ?? "") < String(b.id ?? "");
}

/**
 * Fold rows that describe the same posting, keeping the survivor in the position the original list gave it, so the
 * ranking order is untouched. Rows with no title are left alone: unknown is not a match.
 */
export function collapseIdenticalPostings<T extends IdenticalPostingRow>(rows: readonly T[]): { rows: T[]; collapsed: number } {
  const winner = new Map<string, T>();
  for (const row of rows) {
    const key = postingKey(row);
    if (!key) continue;
    const current = winner.get(key);
    if (!current || betterSurvivor(row, current)) winner.set(key, row);
  }
  const out: T[] = [];
  for (const row of rows) {
    const key = postingKey(row);
    if (!key) { out.push(row); continue; }
    if (winner.get(key) === row) out.push(row);
  }
  return { rows: out, collapsed: rows.length - out.length };
}
