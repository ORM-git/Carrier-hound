/**
 * The one write path for a confirmed profile from a route handler.
 *
 * scripts/test-mass-assignment-variable-writes.ts forbids a route under src/app/api from passing a variable
 * into a DB write, because a variable there can be a request body. The route builds its row from the COLUMNS
 * allowlist and takes the owner from the verified Bearer session, never from the body, so the reviewed call
 * site lives here instead.
 *
 * The owner is now a parameter of this helper and is applied after the row, with any `user_id` the row carries
 * discarded. That used to be the caller's job: the guarantee lived in route.ts, which set user_id from
 * getUser() and skipped the column in its loop. A second caller would have inherited the reviewed-baseline
 * note without inheriting the check, and the note would then have been a written claim that was no longer
 * true. Now the property is structural: whatever a caller passes, the row is written for the verified owner.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export async function upsertCandidateProfileRow(
  client: SupabaseClient,
  /** The owner, from the verified session. Never read from a request body. */
  userId: string,
  row: Record<string, unknown>
) {
  if (typeof userId !== "string" || userId.trim().length === 0) {
    // A caller that lost the session must not write an ownerless or attacker-chosen row.
    throw new Error("upsertCandidateProfileRow requires the verified owner id");
  }

  // Drop any user_id the row carries, then apply the verified owner. Order matters: last write wins.
  const { user_id: _ignored, ...fields } = row ?? {};

  return client.from("candidate_profiles").upsert({ ...fields, user_id: userId });
}
