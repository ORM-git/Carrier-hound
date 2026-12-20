/**
 * One card per role, computed the way the database would compute it.
 *
 * Owner, 19 Dec 2026 (via main): the list must never repeat a posting. It does: the same role can be ingested from
 * three boards under three (source, source_job_id) pairs, which is the only pair the ingest upsert conflicts on
 * (scripts/ingest.ts), so three rows reach the feed and every served field is identical except the id. Measured live on
 * d1ff6df167c3 at 07:38 IST: /api/jobs/recommended page 1 served eeba72cf, ed112402 and 8ffbabac - same title, same
 * postedAt to the second, same firstSeenAt to the microsecond, same companyGroupId, same everything the payload carries.
 *
 * The database-side answer to this exists as supabase/migrations/20261107a_jobs_role_dedupe.sql, which is marked NOT
 * APPLIED and is not this lane's to run. Its role key is the one used here, deliberately, rather than the feed's own
 * cardKey: jobs_role_key is company + title + location, so two Product Manager roles at one company in two cities stay
 * two roles. cardKey (openingsByCard) is company + companyGroupId + title with no location, which would collapse them.
 *
 * Collapsing on screen is also what the owner asked for in his own words: same-source rows hidden, cross-source pairs
 * collapsed for the reader.
 */

/** Separator in the SQL role key: jobs_role_key returns company || '::' || title || '::' || location. */
const ROLE_KEY_SEP = "::";

/** An empty location is the SQL function's literal 'unspecified', so a row with no place matches one with none. */
const UNSPECIFIED_LOCATION = "unspecified";

/**
 * The SQL function's slug: lowercase, drop anything that is not a letter, digit, underscore, whitespace or hyphen,
 * collapse runs of whitespace/underscore/hyphen to one hyphen, trim hyphens from both ends.
 *
 * Kept character-for-character with public.jobs_slug so a key computed here equals the key the migration's view would
 * compute for the same row. ASCII word characters only, like the JS regex it mirrors.
 */
export function jobsSlug(text: string | null | undefined): string {
  return String(text ?? "")
    .toLowerCase()
    .replace(/[^a-z0-9_\s-]/g, "")
    .replace(/[\s_-]+/g, "-")
    .replace(/^-+|-+$/g, "");
}

/**
 * The role a row belongs to, as the migration defines it.
 *
 * The location is taken from whichever of the two spellings the row carries: the feed rows use `location`, the stored
 * rows this runs on before formatting may carry `location` or `city`. A row with no place is 'unspecified', which is
 * what jobs_role_key does with a NULL or empty location.
 */
export function roleKeyFor(row: {
  company?: string | null;
  title?: string | null;
  location?: string | null;
  city?: string | null;
}): string {
  const location = String(row.location ?? row.city ?? "").trim();
  return [
    jobsSlug(row.company),
    jobsSlug(row.title),
    location ? jobsSlug(location) : UNSPECIFIED_LOCATION,
  ].join(ROLE_KEY_SEP);
}

/** True when the row is served open to the reader. */
function isOpen(row: any): boolean {
  return row?.comp_masked === false || row?.comp_masked === undefined && row?.masked === false;
}

/** True when the row carries the posting's own apply link rather than a board's. */
function hasDirectSource(row: any): boolean {
  return Boolean(row?.directSource ?? row?.direct_source);
}

/** True when the row has a description the reader could open. */
function hasDescription(row: any): boolean {
  const description = row?.description ?? row?.job_description;
  return typeof description === "string" && description.trim().length > 0;
}

/**
 * Keep one row per role, choosing the best of the group rather than the first one served.
 *
 * Preference, in order: a row the reader can already see (unmasked), then one with a direct source, then one with a
 * description. Ties keep the earliest row, so a page's order is stable. The keeper takes the position of the group's
 * first row, so a collapsed page reads in the same order it would have without the duplicates.
 *
 * This is also what settles the both-sides-of-the-paywall half of the defect: one role can only land on one side of the
 * mask, because only one row of the role is served.
 */
export function collapseDuplicateRoles<T extends { company?: string | null; title?: string | null; location?: string | null; city?: string | null }>(
  rows: T[]
): T[] {
  const keepers = new Map<string, { row: T; index: number }>();
  const order: string[] = [];
  rows.forEach((row, index) => {
    const key = roleKeyFor(row as any);
    const held = keepers.get(key);
    if (!held) {
      keepers.set(key, { row, index });
      order.push(key);
      return;
    }
    if (betterRow(row as any, held.row as any)) keepers.set(key, { row, index: held.index });
  });
  return order.map((key) => keepers.get(key)!.row);
}

/** The preference order above, in one place. */
function betterRow(candidate: any, incumbent: any): boolean {
  const score = (row: any) => (isOpen(row) ? 4 : 0) + (hasDirectSource(row) ? 2 : 0) + (hasDescription(row) ? 1 : 0);
  return score(candidate) > score(incumbent);
}
