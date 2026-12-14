/**
 * How many open requisitions a card stands for, and where they are (owner, 13 Dec 2026).
 *
 * The owner photographed several identical cards for one role and called it broken. The corpus answer is
 * that those rows are NOT duplicates: every group on (company, title, country, posted_at) has more than
 * one source_job_id and more than one apply_url, and no two rows agree on every key field. The payload
 * hides the difference, the table does not have one. So nothing is merged and no row is ever dropped.
 *
 * What the card gets instead: one card per (company, normalised title) that states how many requisitions
 * it stands for, with the deduped list of their locations, and - on the card - nothing at all when the
 * count is 1. The requisitions themselves stay reachable and applyable by id; this module only counts.
 */

export interface ListableJob {
  id: string;
  company?: string | null;
  companyGroupId?: string | null;
  title?: string | null;
  location?: string | null;
  country?: string | null;
}

export interface OpeningSummary<T = ListableJob> {
  /** The row whose card this is: the first of the group in feed order. */
  cardId: string;
  /** How many open requisitions the card stands for. Always >= 1. */
  count: number;
  /** Every distinct location across the group, in first-seen order. */
  locations: string[];
  /** The requisitions themselves, in feed order. The card's opened list is built from these. */
  rows: T[];
}

// A row can arrive malformed - a number where a string belongs - and this runs inside the page's render, so it
// must coerce rather than assume: one bad row may not take the whole feed down with it (jobsMalformedRowNoErrorPage
// pins exactly that).
const asText = (v: unknown): string => (typeof v === "string" ? v : v === null || v === undefined ? "" : String(v));
const norm = (v: unknown) => asText(v).trim().toLowerCase().replace(/\s+/g, " ");

function splitLocations(job: ListableJob): string[] {
  const raw = asText(job.location).trim();
  if (raw) {
    for (const sep of [";", " | ", " / "]) {
      if (raw.includes(sep)) return raw.split(sep).map((p) => p.trim()).filter(Boolean);
    }
    return [raw];
  }
  const country = asText(job.country).trim();
  return country ? [country] : [];
}

/** The label a masked payload carries instead of the employer's name. Two masked rows must never group. */
const MASKED_COMPANY = "verified employer";

/**
 * Company group when the payload has one, else the company name; never across two different employers.
 * A masked company name identifies nobody, so a row without a group id is its own card - otherwise every
 * masked posting that shares a title would collapse into one card that stands for several employers.
 */
export function cardKey(job: ListableJob): string {
  const group = norm(job.companyGroupId);
  if (group) return `${group}\u0000${norm(job.title)}`;
  const company = norm(job.company);
  if (!company || company === MASKED_COMPANY) return `\u0000row\u0000${job.id}`;
  return `${company}\u0000${norm(job.title)}`;
}

/**
 * One summary per card, keyed by the id of the group's first row in feed order, so the card sits exactly
 * where its first row ranked. Rows are never removed: the caller still renders every row it was given.
 */
export function openingsByCard<T extends ListableJob>(rows: T[]): Map<string, OpeningSummary<T>> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = cardKey(row);
    const bucket = groups.get(key);
    if (bucket) bucket.push(row);
    else groups.set(key, [row]);
  }

  const out = new Map<string, OpeningSummary<T>>();
  for (const bucket of groups.values()) {
    const first = bucket[0];
    const locations: string[] = [];
    for (const member of bucket) {
      for (const place of splitLocations(member)) {
        if (!locations.some((seen) => norm(seen) === norm(place))) locations.push(place);
      }
    }
    out.set(first.id, { cardId: first.id, count: bucket.length, locations, rows: bucket });
  }
  return out;
}
