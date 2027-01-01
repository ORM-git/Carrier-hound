/**
 * Merging the two ordered pool arms into one bounded pool.
 *
 * The saved-countries superset is read as two arms so each can use an index (see
 * savedCountriesSplitArms in lib/countries). The arms overlap on purpose: a remote job that also carries
 * a saved country code satisfies both, so the raw concatenation carries the same id twice and the pool
 * would draw the same card twice. Dedupe by id, restore the list's own order
 * (posted_at DESC NULLS LAST, id DESC) and cut to the bound.
 *
 * The order is the one the SQL asks for, not insertion order: the two arms arrive sorted separately, so
 * the merged list is only ordered once this sort runs.
 */
export function mergePoolArms<T extends { id: string; posted_at?: string | null }>(arms: T[][], limit: number): T[] {
  const seen = new Set<string>();
  const merged: T[] = [];
  for (const arm of arms) {
    for (const row of arm || []) {
      if (!row || typeof row.id !== "string" || seen.has(row.id)) continue;
      seen.add(row.id);
      merged.push(row);
    }
  }
  merged.sort((a, b) => {
    const ap = a.posted_at ?? null;
    const bp = b.posted_at ?? null;
    if (ap !== bp) {
      if (ap === null) return 1; // NULLS LAST
      if (bp === null) return -1;
      return ap > bp ? -1 : 1; // DESC
    }
    return a.id < b.id ? 1 : a.id > b.id ? -1 : 0; // id DESC
  });
  return merged.slice(0, Math.max(0, limit));
}

/**
 * How many places in the pool went to ineligible rows, with eligible rows possibly left unread below the window.
 *
 * The read stops at `readLimit` raw rows and the JS eligibility rule runs after it. A read that came back shorter than
 * its limit saw every match, so nothing was pushed out. A full one may have left eligible rows unread: the pool is short
 * by what it lacks of `poolSize`, and no more of that is charged to eligibility than the rows that rule dropped.
 */
export function poolPlacesLost(args: {
  rowsRead: number;
  readLimit: number;
  kept: number;
  ineligible: number;
  poolSize: number;
}): number {
  if (args.rowsRead < args.readLimit) return 0;
  return Math.max(0, Math.min(args.ineligible, args.poolSize - args.kept));
}
