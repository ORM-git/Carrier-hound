/**
 * The reader's last feed read, written where the builder can find it.
 *
 * The list builder builds for readers whose last read is inside three days, and this is the only writer of that
 * timestamp. It is deliberately not inferred from page_views or user_events: the first is a different question (a page
 * view is not a feed read) and the second is dead, so a builder keyed on either would silently build for readers who
 * left in October or under-count the ones who are here.
 *
 * Failure is harmless and must stay that way. A dropped write costs one reader one build - the next read writes it
 * again - so this never throws and never fails a request: the feed's job is to answer, and a bookkeeping write that
 * could turn a served page into a 500 would be a worse trade than a stale timestamp.
 */
export async function markProfileSeen(
  supabase: { from: (table: string) => any } | null | undefined,
  userId: string | null | undefined,
  now: number = Date.now()
): Promise<boolean> {
  if (!supabase || !userId) return false;
  try {
    const { error } = await supabase
      .from("profiles")
      .update({ last_seen_at: new Date(now).toISOString() })
      .eq("user_id", userId);
    if (error) {
      // Visible on purpose: a missing column or a lost grant would otherwise look exactly like "no readers today".
      console.warn("profile_seen_write_failed", error.message ?? String(error));
      return false;
    }
    return true;
  } catch (err) {
    // A client that throws (network, a mock, a runtime without the table) is the same fact as an error result.
    console.warn("profile_seen_write_failed", err instanceof Error ? err.message : String(err));
    return false;
  }
}
