/**
 * A row whose visibility is a human decision, not a fetch result.
 *
 * The ingest writers - this one and the Python engine - both build a row with `is_active: true` and
 * `status: 'active'` and then write it over whatever is stored. That is right for every row ingest owns and
 * wrong for one a moderator took down: a scheduled run must not be able to undo a human decision by writing
 * over it, and until this guard existed it could, silently.
 *
 * The two statuses are the ones in the jobs `job_posting_status` enum that mean a person is holding the row:
 * `deleted` and `pending_review`. `expired` is deliberately NOT one of them - expiry is ingest's own verdict
 * and ingest is allowed to revive it. `draft` is not one either: it is a state the owner of the row sets
 * before publishing, not a moderation action.
 *
 * The Python side (`scripts/scraper/engine.py`) carries the same three names with the same behaviour, because
 * the two runtimes cannot share a module. If you change one, change the other: two implementations of one rule
 * is how the original bug happened.
 */
export const MODERATION_STATUSES = ['deleted', 'pending_review'] as const;

/** The columns that decide whether a job is live. Never written over a moderation-hidden row. */
export const LIVENESS_COLUMNS = ['is_active', 'status'] as const;

/** True when a human took this row down. Accepts a stored row (snake_case) or a payload. */
export function isModerationHidden(row: Record<string, unknown> | null | undefined): boolean {
  const status = String((row as Record<string, unknown> | null | undefined)?.status ?? '').trim().toLowerCase();
  return (MODERATION_STATUSES as readonly string[]).includes(status);
}

/**
 * Remove the liveness columns from a payload aimed at a moderation-hidden row, and say whether anything else
 * is left. Content columns stay: the fetch did learn something, and a hidden row can have its title, salary or
 * description refreshed - it just does not get a say in whether the row is visible.
 */
export function stripModerationColumns<T extends Record<string, unknown>>(payload: T, stored: Record<string, unknown> | null | undefined): T {
  if (!isModerationHidden(stored)) return payload;
  const out = { ...payload };
  for (const column of LIVENESS_COLUMNS) delete out[column];
  return out;
}
