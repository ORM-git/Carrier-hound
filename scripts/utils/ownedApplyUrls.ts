/**
 * The apply_urls in a batch that a job row already owns.
 *
 * A duplicate is a batch question, not a per-row one. The batch insert fails as a unit on a single
 * jobs_apply_url_unique conflict and then falls back to one statement per row, so a board whose rows are all owned
 * by another identity paid a round trip per row: measured 15 Dec 2026 on the 02:18 fire, DuckDuckGo's board took
 * 1.8s for six rows and wrote none of them, and the fire spent 540 such round trips. One lookup answers the whole
 * batch, and the row-by-row fallback stays for conflicts this lookup cannot see.
 *
 * A lookup that fails returns nothing on purpose: the caller's insert and its own conflict handling still run, so
 * a check that could not be made never drops a row.
 */
export const OWNED_APPLY_URL_CHUNK = 200;

export async function findOwnedApplyUrls(
  // Loosely typed on purpose: the Supabase client's generics blow the compiler up (TS2589) when a structural
  // interface is put in front of them, and every other caller in this file passes the same client as `any`.
  supabase: any,
  applyUrls: readonly (string | null | undefined)[],
  chunkSize: number = OWNED_APPLY_URL_CHUNK
): Promise<Set<string>> {
  const owned = new Set<string>();
  if (!supabase) return owned;
  const urls = Array.from(new Set(applyUrls.filter((u): u is string => typeof u === 'string' && u.length > 0)));
  const size = Number.isFinite(chunkSize) && chunkSize > 0 ? chunkSize : OWNED_APPLY_URL_CHUNK;
  for (let i = 0; i < urls.length; i += size) {
    const slice = urls.slice(i, i + size);
    try {
      const { data, error } = await supabase.from('jobs').select('apply_url').in('apply_url', slice);
      if (error) continue;
      for (const row of data || []) {
        if (row && typeof row.apply_url === 'string' && row.apply_url.length > 0) owned.add(row.apply_url);
      }
    } catch {
      // Fail open: an unasked question must not cost a row.
    }
  }
  return owned;
}
