/**
 * One card per role, on the read side.
 *
 * Owner report, 12 Dec: the guest feed showed "Associate Counsel, Corporate" three times inside the first twenty
 * rows, and "Counsel, Corporate M&A" four times - distinct job ids, same employer, same age. The table keeps every
 * row on purpose (#645: two sources' versions of a job both insert and stay active), so the duplicate is a read
 * problem, not an ingest one: the same role must render once.
 *
 * The key is the employer, the normalised title and the location. The employer comes from the row's own identity
 * fields, never from the display company name alone, because the public view masks the employer for rows the reader
 * has not unlocked. Normalising the title folds case, punctuation and whitespace so "Counsel, Corporate M&A" and
 * "Counsel, Corporate M&A " are one role; it does not fold different words, so two genuinely different openings at
 * one employer stay two cards.
 *
 * Of a group, the most complete row is kept - the one a reader can act on - and the rest stay in the table, active,
 * untouched. Order is the first appearance of the group, so the page keeps the ranking the caller computed.
 */
export type FeedRowIdentity = {
  id: string;
  title?: string | null;
  location?: string | null;
  company?: string | null;
  company_id?: string | null;
  companyId?: string | null;
  employer_identity?: string | null;
  companyGroupId?: string | null;
  company_group_id?: string | null;
  apply_url?: string | null;
  applyUrl?: string | null;
  source_url?: string | null;
  salary_text?: string | null;
  salary?: string | null;
  posted_at?: string | null;
  postedAt?: string | null;
  first_seen_at?: string | null;
};

const squash = (v?: string | null) => (v || "").toLowerCase().replace(/[^a-z0-9]+/g, " ").trim();

/**
 * The employer id, never the display name: the public view masks the employer, so two different companies can both
 * read "Verified Employer". A row with no employer id cannot be proved to be the same role as anything else, so it
 * gets a key of its own and is never collapsed - an unprovable duplicate is left alone rather than guessed at.
 */
function employerId(row: FeedRowIdentity): string {
  return (row.company_id || row.companyId || row.company_group_id || row.companyGroupId || row.employer_identity || "").trim().toLowerCase();
}

export function feedRowKey(row: FeedRowIdentity): string {
  const employer = employerId(row);
  if (!employer) return `row:${row.id}`;
  return `${employer}|${squash(row.title)}|${squash(row.location)}`;
}

/** How much a reader can act on this row: a link first, then where it is, then what it pays. */
function completeness(row: FeedRowIdentity): number {
  let score = 0;
  if (`${row.apply_url || row.applyUrl || ""}${row.source_url || ""}`.trim()) score += 4;
  if (squash(row.location)) score += 2;
  if (squash(row.salary_text || row.salary)) score += 1;
  return score;
}

function freshness(row: FeedRowIdentity): number {
  const at = Date.parse(row.posted_at || row.postedAt || row.first_seen_at || "");
  return Number.isNaN(at) ? 0 : at;
}

/**
 * Keeps the first appearance of each role in the order given, choosing the most complete row of the group.
 * Deterministic: equal completeness and equal freshness fall back to the id, so the same input always yields the
 * same page.
 */
export function dedupeFeedRows<T extends FeedRowIdentity>(rows: readonly T[]): T[] {
  if (!Array.isArray(rows) || rows.length < 2) return [...(rows || [])];
  const best = new Map<string, T>();
  const order: string[] = [];
  for (const row of rows) {
    const key = feedRowKey(row);
    const held = best.get(key);
    if (!held) {
      best.set(key, row);
      order.push(key);
      continue;
    }
    const byScore = completeness(row) - completeness(held);
    const better =
      byScore > 0 ||
      (byScore === 0 &&
        (freshness(row) > freshness(held) || (freshness(row) === freshness(held) && row.id < held.id)));
    if (better) best.set(key, row);
  }
  return order.map((key) => best.get(key) as T);
}

/** How many rows the dedupe would drop, so a caller can fetch more and still return a full page. */
export function countDuplicateRows(rows: readonly FeedRowIdentity[]): number {
  if (!Array.isArray(rows) || rows.length < 2) return 0;
  return rows.length - new Set(rows.map(feedRowKey)).size;
}
