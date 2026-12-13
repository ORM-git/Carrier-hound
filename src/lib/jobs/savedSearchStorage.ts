/**
 * Storage for saved searches (table `saved_searches`, migration 20261213a).
 *
 * Browser-side Supabase client only, the same way the tracker and preferences read and write their own
 * user tables: row level security on the table restricts every statement to `auth.uid() = user_id`, so a
 * signed-out visitor cannot read, write or delete anything here even if this module is called directly.
 * There is no service-role path and no API route to widen.
 */
import { createClient } from "@/lib/supabase/client";
import {
  SAVED_SEARCH_MAX_PER_USER,
  recordFromState,
  sanitizeSavedSearchName,
  type SavedSearchRecord,
  type SavedSearchState,
} from "./savedSearch";

export interface SavedSearchRow {
  id: string;
  name: string;
  record: SavedSearchRecord;
  createdAt: string;
}

/** A duplicate name is the one failure the reader can act on, so it gets its own code. */
export const SAVED_SEARCH_DUPLICATE_CODE = "23505";

interface RawRow {
  id: string;
  name: string;
  filters: unknown;
  created_at: string;
}

function toRow(row: RawRow): SavedSearchRow {
  return {
    id: row.id,
    name: row.name,
    record: (row.filters && typeof row.filters === "object" ? row.filters : {}) as SavedSearchRecord,
    createdAt: row.created_at,
  };
}

function failure(action: string, error: { message?: string; code?: string } | null): Error {
  const err = new Error(error?.message || `Could not ${action} saved searches.`);
  if (error?.code) (err as Error & { code?: string }).code = error.code;
  return err;
}

export async function listSavedSearches(userId: string): Promise<SavedSearchRow[]> {
  if (!userId) return [];
  const { data, error } = await createClient()
    .from("saved_searches")
    .select("id,name,filters,created_at")
    .eq("user_id", userId)
    .order("created_at", { ascending: true });
  if (error) throw failure("load", error);
  return ((data ?? []) as RawRow[]).map(toRow);
}

/**
 * Create one saved search. `unsupportedFilters` are keys carried over from the record this state came
 * from (see savedSearch.ts): they are written back so editing a saved search never erases a filter a
 * different build of the app stored.
 */
export async function createSavedSearch(
  userId: string,
  name: string,
  state: SavedSearchState,
  unsupportedFilters: Record<string, unknown> = {}
): Promise<SavedSearchRow> {
  const clean = sanitizeSavedSearchName(name);
  if (!clean) throw new Error("A saved search needs a name.");
  if (!userId) throw new Error("Sign in to save a search.");
  const { data, error } = await createClient()
    .from("saved_searches")
    .insert({ user_id: userId, name: clean, filters: recordFromState(state, unsupportedFilters) })
    .select("id,name,filters,created_at")
    .single();
  if (error) throw failure("save", error);
  return toRow(data as RawRow);
}

export async function deleteSavedSearch(id: string): Promise<void> {
  if (!id) return;
  const { error } = await createClient().from("saved_searches").delete().eq("id", id);
  if (error) throw failure("delete", error);
}

export { SAVED_SEARCH_MAX_PER_USER };
