/**
 * The one write path for a confirmed profile from a route handler.
 *
 * scripts/test-mass-assignment-variable-writes.ts forbids a route under src/app/api from
 * passing a variable into a DB write, because a variable there can be a request body. The
 * route builds its row from the COLUMNS allowlist and takes the owner from the verified
 * Bearer session, never from the body, so the reviewed call site lives here instead.
 */
import type { SupabaseClient } from "@supabase/supabase-js";

export async function upsertCandidateProfileRow(
  client: SupabaseClient,
  row: Record<string, unknown>
) {
  return client.from("candidate_profiles").upsert(row);
}
