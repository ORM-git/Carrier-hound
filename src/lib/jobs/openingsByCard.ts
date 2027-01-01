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
import { isMaskedCompany } from "./radarCompanies";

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
  /** The group's first row whose comp_masked is false, when it has one. The card shows this row's identity. */
  openRow?: T;
  /** The group's newest posting, by postedAt (then date). The card keeps its date, whatever row it shows. */
  newestRow?: T;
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

/**
 * Company group when the payload has one, else the company name; never across two different employers.
 * A masked company name identifies nobody, so a row without a group id is its own card - otherwise every
 * masked posting that shares a title would collapse into one card that stands for several employers.
 */
export function cardKey(job: ListableJob): string {
  const group = norm(job.companyGroupId);
  if (group) return `${group}\u0000${norm(job.title)}`;
  const company = norm(job.company);
  // Ask the predicate, not a label: the mask has two spellings while the view still substitutes its own
  // (issue 4493), and this file carried a third copy of one of them, in lowercase.
  if (!company || isMaskedCompany(job.company)) return `\u0000row\u0000${job.id}`;
  return `${company}\u0000${norm(job.title)}`;
}

/**
 * One summary per card, keyed by the id of the group's first row in feed order, so the card sits exactly
 * where its first row ranked. Rows are never removed: the caller still renders every row it was given.
 */
export function openingsByCard<T extends ListableJob & { comp_masked?: boolean | null; postedAt?: string | null; date?: string | null }>(
  rows: T[]
): Map<string, OpeningSummary<T>> {
  const groups = new Map<string, T[]>();
  for (const row of rows) {
    const key = cardKey(row);
    const bucket = groups.get(key);
    if (bucket) bucket.push(row);
    else groups.set(key, [row]);
  }

  const out = new Map<string, OpeningSummary<T>>();
  const postedMs = (row: T): number => {
    const raw = row.postedAt || row.date || null;
    const ms = raw ? Date.parse(String(raw)) : Number.NaN;
    return Number.isFinite(ms) ? ms : Number.NEGATIVE_INFINITY;
  };
  for (const bucket of groups.values()) {
    const first = bucket[0];
    const locations: string[] = [];
    for (const member of bucket) {
      for (const place of splitLocations(member)) {
        if (!locations.some((seen) => norm(seen) === norm(place))) locations.push(place);
      }
    }
    // The card keeps the group's position (its first row) and the group's newest posting, and shows the identity of
    // the group's first OPEN row when it has one (owner, 19 Dec, via main). Without this the fold rendered the group's
    // first row whatever state it was in, so a group whose first row was masked and whose second row the server had
    // opened rendered a masked card and the opened row never reached the screen - measured live: the server opened
    // five, the page drew four.
    const openRow = bucket.find((member) => member.comp_masked === false);
    let newestRow = bucket[0];
    for (const member of bucket) if (postedMs(member) > postedMs(newestRow)) newestRow = member;
    out.set(first.id, { cardId: first.id, count: bucket.length, locations, rows: bucket, openRow, newestRow });
  }
  return out;
}

/**
 * The rows a card view renders, one per card.
 *
 * Same fold as openingsByCard, plus the merge that makes an opened row survive it: the card keeps its group's position
 * and its group's newest posted date, and carries the open row's identity, place and pay when the group has an open
 * row. A group whose first row is masked and whose second row is open therefore renders ONE card, and that card is
 * open. Rows the fold does not represent are still not rendered - one card per role is unchanged.
 *
 * Deliberately not copied from the open row: applyUrl and description. A Free reader's open card leads to pricing, not
 * to the posting.
 */
export function listedCardRows<T extends ListableJob & {
  comp_masked?: boolean | null;
  postedAt?: string | null;
  date?: string | null;
  companyId?: string | null;
  company_id?: string | null;
  companyDomain?: string | null;
  companyLogoUrl?: string | null;
  logoUrl?: string | null;
  logo_url?: string | null;
  location?: string | null;
  salary?: string | null;
  salary_display?: string | null;
  salary_original?: string | null;
}>(rows: T[]): { jobs: T[]; openings: Map<string, OpeningSummary<T>> } {
  // One id is one card, even if the caller hands the same row twice. Live, 20 Dec 2026, degraded read: two cards at the
  // top of the page were the same posting on every visible field, because the route appended a row the page already
  // held and the fold rendered each copy. The route no longer appends a duplicate (notAlreadyOnPage), and this is the
  // belt: whatever a fallback assembles, the fold cannot draw one posting twice.
  const seenIds = new Set<string>();
  const unique = rows.filter((row) => {
    const id = String(row.id);
    if (seenIds.has(id)) return false;
    seenIds.add(id);
    return true;
  });
  const openings = openingsByCard(unique);
  const jobs: T[] = [];
  for (const row of unique) {
    const summary = openings.get(row.id);
    if (!summary) continue;
    const openRow = summary.openRow;
    if (!openRow || openRow.id === row.id) {
      jobs.push(row);
      continue;
    }
    jobs.push({
      ...row,
      company: openRow.company,
      companyGroupId: openRow.companyGroupId,
      companyId: openRow.companyId,
      company_id: openRow.company_id,
      companyDomain: openRow.companyDomain,
      companyLogoUrl: openRow.companyLogoUrl,
      logoUrl: openRow.logoUrl,
      logo_url: openRow.logo_url,
      location: openRow.location,
      salary: openRow.salary,
      salary_display: openRow.salary_display,
      salary_original: openRow.salary_original,
      comp_masked: false,
      date: summary.newestRow?.date ?? row.date,
      postedAt: summary.newestRow?.postedAt ?? row.postedAt,
    });
  }
  return { jobs, openings };
}
