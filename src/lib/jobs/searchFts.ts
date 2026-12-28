/**
 * Rows 63/64: wire the live search route to the search_vector FTS column
 * (owner SQL 20261201a-c: trigger, backfill, GIN index - held for the owner).
 *
 * The predicate is `search_vector @@ websearch_to_tsquery(q)` OR the FULL legacy
 * per-word substring predicate. Recall can only grow (stemmed indexed matches are
 * added) and never shrink (fragment matches and location/category matches keep the
 * exact legacy clauses). If the column/index is not in prod yet, the first query
 * errors, isFtsUnsupportedError matches, and the route rebuilds once with the
 * legacy-only predicate - behavior before and after the owner SQL is safe.
 *
 * Input is assumed pre-sanitized by sanitizeSearchQuery (strips %_(),"'`;\$*),
 * which keeps the PostgREST or()-string grammar safe.
 */
export const SEARCH_FTS_CONFIG = "english";

// description and category have no trigram index; an OR branch on them forces a sequential scan.
// description is still searched through search_vector.
//
// Exported (28 Dec 2026) so the route's substring fallback uses this one list instead of its own five-column string:
// a branch with no index stops a BitmapOr from being built at all, so one unindexed field costs the whole clause its
// plan. Measured on production the same day: with title/company/location only, the keyword predicate plans as a
// BitmapOr over jobs_search_vector_idx plus the three trigram indexes at cost 1,805 for 'kubernetes'; with category and
// description ORed in, the planner estimated 153 matches and walked the whole ordered index instead.
export const LEGACY_FIELDS = ["title", "company", "location"] as const;

function ilikeGroup(word: string): string {
  return `or(${LEGACY_FIELDS.map((f) => `${f}.ilike.%${word}%`).join(",")})`;
}

/** One PostgREST or() clause: FTS match OR the exact legacy substring predicate. */
export function ftsOrClause(cleanQuery: string): string {
  const q = cleanQuery.trim().replace(/\s+/g, " ");
  const fts = `search_vector.wfts(${SEARCH_FTS_CONFIG})."${q}"`;
  const parts = q.split(" ").filter((p) => p.length >= 2);
  if (parts.length > 1) {
    // Legacy multi-word semantics: AND across words, OR across fields, per word.
    return `${fts},and(${parts.map(ilikeGroup).join(",")})`;
  }
  return `${fts},${LEGACY_FIELDS.map((f) => `${f}.ilike.%${q}%`).join(",")}`;
}

export interface FtsAttemptArgs {
  cleanQuery: string;
  targetTable: string;
  hasServiceKey: boolean;
  excludedSkillCount: number;
  ftsDisabled: boolean;
}

/**
 * FTS is attempted only on the service-key `jobs` table path. The jobs_public view
 * and the excluded-skills RPC path are not known to expose search_vector, so they
 * keep the legacy predicate unconditionally.
 */
export function shouldAttemptFts(a: FtsAttemptArgs): boolean {
  return (
    Boolean(a.cleanQuery.trim()) &&
    !a.ftsDisabled &&
    a.hasServiceKey &&
    a.targetTable === "jobs" &&
    a.excludedSkillCount === 0
  );
}

/** True when the error says search_vector (or the fts operator on it) is unknown to PostgREST. */
export function isFtsUnsupportedError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as { code?: unknown; message?: unknown; details?: unknown; hint?: unknown };
  const code = String(e.code ?? "");
  const text = `${String(e.message ?? "")} ${String(e.details ?? "")} ${String(e.hint ?? "")}`.toLowerCase();
  return code === "42703" || code === "PGRST204" || text.includes("search_vector");
}
