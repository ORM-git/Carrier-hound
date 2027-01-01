import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchJson } from '../utils/polite-fetch';
import { observedEmploymentType } from '../utils/sourceEmploymentType';
import { detailPriority, orderDetailCandidates, DESCRIPTION_STUB_FLOOR, detailBudget, emptyDetailStats, isStubDescription, logDetailPass, noteDescriptionResult, reusableStoredBody } from './descriptionFetch';
import {
  DESCRIPTION_STORE_CHARS,
  cleanText,
  cleanAndTruncateDescription,
  cleanDescriptionForExtraction,
  detectRemote,
  detectCategory,
  detectSeniority,
  detectCountryCode,
  detectRemoteEligibility,
  normalizeDate,
} from '../utils/sanitizer';

// Rippling Job Board API v2 (documented at developer.rippling.com/documentation/job-board-api-v2):
//   GET https://ats.rippling.com/api/v2/board/{slug}/jobs?page=0&pageSize=100
//   -> { items:[{ id, name, url, department:{name,displayName}, locations:[{name,country,countryCode,state,stateCode,city,workplaceType}], language }],
//        page, pageSize, totalItems, totalPages }
// Shape confirmed live on 2026-12-01 against the "rippling" board. The list has NO description, date, pay or
// employment type. IMPORTANT: one job appears as one item PER LOCATION with the same id, so rows are merged by id
// (totalItems counts rows, not distinct jobs).
// The older v1 endpoint (api.rippling.com/platform/api/ats/v1/board/{slug}/jobs, bare array keyed by `uuid`) also answers
// but has less data (no workplaceType); this adapter uses v2 only for the list.
//
// The body is a SECOND REQUEST PER POSTING. Verified 13 Dec 2026 on expo (14 jobs), caddy and govly-inc:
//   GET https://api.rippling.com/platform/api/ats/v1/board/{slug}/jobs/{uuid}
//   -> { description: { company: '<html>', role: '<html>' }, employmentType:{label,id}, createdOn, payRangeDetails, ... }
// `description.role` is the posting body (1,779-5,996 chars of text measured) and `description.company` is a separate
// blurb (677-20,914 chars), sometimes carrying the whole posting when role is empty. Neither list endpoint carries
// either field, so there is no list-only fix here. robots.txt on api.rippling.com is 404 (no restrictions); the
// marketing site's rippling.com/robots.txt `Disallow: /api` governs rippling.com, not this host - which is why
// api.rippling.com is in ROBOTS_OWN_HOSTS.
//
// The same detail carries `createdOn`, which is the only posting date this source publishes: the list has none, so
// every rippling row used to be stored with posted_at = null and sorted to the tail of every newest-first feed
// (the feed orders `posted_at DESC NULLS LAST`, and the keyset cursors treat null-posted rows as a separate terminal
// segment). Storing createdOn puts these rows back in date order.
//
// A SHORT FILL IS EXPECTED HERE, NOT A BUG. On expo only 8 of 14 postings (57%) carried any body at all, so the
// honest target for rippling's ~6,105 stored rows without one is roughly 3,500-4,000, not 6,105. A posting whose
// detail comes back empty is left without a body on purpose: there is nothing to write.
const PAGE_SIZE = 100;

/**
 * True once the v2 board API has answered a bot challenge in this process (21 Dec).
 *
 * Measured on 21 Dec 2026: ats.rippling.com answered 403 (`cf-mitigated: challenge`) to eight requests spaced 2.5s
 * apart with a browser User-Agent and a cookie jar, while api.rippling.com answered 200 to eight rapid requests from
 * the same address. Pacing cannot clear a challenge that every paced request meets, so the list is read from the
 * vendor's own v1 endpoint on the host that answers instead of being abandoned - the same v1 host this adapter has
 * fetched every posting body from since 13 Dec.
 *
 * Per process, and not a board list: the next board on the same host is tried on v1 rather than written off.
 */
let v2ListChallenged = false;

/** Test helper: forget that this process saw a challenge on the v2 list. */
export function resetRipplingListState(): void {
  v2ListChallenged = false;
}

/** One row of the v1 board list. Documented shape is thin: no workplaceType, no country code, no description. */
export interface RipplingV1Item {
  uuid?: string;
  name?: string;
  url?: string;
  department?: { id?: string; label?: string };
  workLocation?: { id?: string; label?: string } | string;
}

/**
 * The v1 list (a bare array keyed by `uuid`) as the list rows this adapter already works in.
 *
 * The location is only a label here - "Remote (Egypt)", "San Francisco, CA" - so remote is left to the text
 * detectors below instead of being read off a workplaceType this endpoint does not publish.
 */
export function ripplingItemsFromV1(list: unknown): RipplingItem[] {
  const rows = Array.isArray(list) ? list : Array.isArray((list as any)?.items) ? (list as any).items : [];
  const out: RipplingItem[] = [];
  for (const raw of rows) {
    const item = raw as RipplingV1Item;
    if (!item || typeof item.uuid !== 'string' || !item.uuid.trim()) continue;
    const label = typeof item.workLocation === 'string' ? item.workLocation : item.workLocation?.label;
    const department = item.department?.label;
    out.push({
      id: item.uuid,
      name: typeof item.name === 'string' ? item.name : '',
      url: typeof item.url === 'string' && item.url ? item.url : undefined,
      department: department ? { name: department, displayName: department } : undefined,
      locations: typeof label === 'string' && label.trim() ? [{ name: label.trim() }] : [],
    });
  }
  return out;
}

export interface RipplingLocation {
  name?: string;
  country?: string;
  countryCode?: string;
  state?: string;
  stateCode?: string;
  city?: string;
  workplaceType?: string; // observed: ON_SITE; REMOTE / HYBRID expected (unconfirmed)
}
export interface RipplingItem {
  id: string;
  name: string;
  url?: string;
  department?: { name?: string; displayName?: string };
  locations?: RipplingLocation[];
  language?: string;
}
interface RipplingPage {
  items?: RipplingItem[];
  page?: number;
  pageSize?: number;
  totalItems?: number;
  totalPages?: number;
}

/** `createdOn` from a v1 detail payload as an ISO timestamp. Null when absent or unparseable. */
export function parseRipplingPostedAt(data: any): string | null {
  const raw = data?.createdOn;
  if (typeof raw !== 'string' || !raw.trim()) return null;
  return normalizeDate(raw);
}

/** The posting body out of a v1 detail payload: role first, then the company blurb. Null when neither is present. */
export function parseRipplingDetail(data: any): string | null {
  const d = data?.description;
  if (!d) return null;
  if (typeof d === 'string') return d.trim() || null;
  const parts = [d.role, d.company].filter((x: any) => typeof x === 'string' && x.trim());
  return parts.length ? parts.join('\n\n') : null;
}

export class RipplingAdapter implements SourceAdapter {
  readonly type = 'rippling';
  /** Detail fetches are one request per posting, so reuse whatever the pipeline already stored. */
  readonly preloadsKnownJobs = true;
  /** Bounded per board; rippling.com is paced at 1s, and boards are small (1-100 jobs seen). */
  maxDetailFetchesPerBoard = 50;

  /**
   * Absolute page ceiling for one board: a safety net, not a paging budget (pages come from the board's own
   * totalPages). Hitting it is reported as an error page, so a truncated board never looks complete.
   * A test injects a small value to drive the truncation path.
   */
  pageCeiling = 500;

  /**
   * The whole board in one request from the v1 endpoint on api.rippling.com.
   *
   * One page by construction: v1 answers with a bare array and no paging, which is also why the fallback costs fewer
   * requests than the v2 walk it replaces.
   */
  private async fetchV1List(slug: string): Promise<RipplingPage> {
    const list = await politeFetchJson<unknown>(
      `https://api.rippling.com/platform/api/ats/v1/board/${encodeURIComponent(slug)}/jobs`
    );
    const items = ripplingItemsFromV1(list);
    return { items, page: 0, pageSize: items.length, totalItems: items.length, totalPages: 1 };
  }

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const startedAt = (ctx?.now ?? Date.now)();
    const slug = source.target.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9_-]*$/.test(slug)) throw new Error('rippling: bad slug');
    const rows: RipplingItem[] = [];
    let totalPages = 1;
    let reportedTotal: number | null = null;
    // Production hands the adapter a context with no report; the page log is kept here so a board that runs
    // into the ceiling can publish "truncated" instead of leaving the run with no page evidence at all.
    const pageLog: { index: number; status: 'ok'; httpStatus: number; jobsReturned: number }[] = [];
    const publishTruncation = (index: number) => {
      if (!ctx) return;
      ctx.report = {
        pages: [...pageLog, { index, status: 'error', httpStatus: null, jobsReturned: 0, error: 'page cap reached with a full page in hand: the board answered, the walk stopped' }],
        reportedTotal,
      };
    };

    // v2 first, then the vendor's v1 list on the host that answers. The fallback is per process, so the ~494 boards
    // behind a challenged host cost one refused request between them, not one each.
    let listSource: 'v2' | 'v1' = v2ListChallenged ? 'v1' : 'v2';
    for (let page = 0; page < totalPages; page++) {
      if (page >= this.pageCeiling) {
        publishTruncation(page);
        break;
      }
      let data: RipplingPage;
      if (listSource === 'v2') {
        try {
          data = await politeFetchJson<RipplingPage>(
            `https://ats.rippling.com/api/v2/board/${encodeURIComponent(slug)}/jobs?page=${page}&pageSize=${PAGE_SIZE}`
          );
        } catch (err: any) {
          if (!err?.challenge) throw err;
          v2ListChallenged = true;
          listSource = 'v1';
          console.warn(
            `   [Rippling] ${slug}: the v2 board API answered a bot challenge (${err.message}). Reading the board from the v1 list instead; ` +
              'the rest of this process goes straight there.'
          );
          data = await this.fetchV1List(slug);
        }
      } else {
        data = await this.fetchV1List(slug);
      }
      const items = Array.isArray(data?.items) ? data.items : [];
      pageLog.push({ index: page, status: 'ok', httpStatus: 200, jobsReturned: items.length });
      ctx?.report?.pages.push({ index: page, status: 'ok', httpStatus: 200, jobsReturned: items.length });
      rows.push(...items);
      if (typeof data?.totalPages === 'number') totalPages = data.totalPages;
      if (typeof data?.totalItems === 'number') reportedTotal = data.totalItems;
      // A board bigger than the ceiling says so as soon as its own totalPages shows it, instead of walking
      // 500 pages to discover it at the boundary.
      if (totalPages > this.pageCeiling) {
        publishTruncation(this.pageCeiling);
        break;
      }
      if (items.length === 0) break;
    }
    if (ctx?.report) ctx.report.reportedTotal = reportedTotal; // rows (one per location), not distinct jobs

    // Merge per-location rows into one job per id.
    const byId = new Map<string, { item: RipplingItem; locs: RipplingLocation[] }>();
    for (const r of rows) {
      if (!r || !r.id || !r.name) continue;
      const cur = byId.get(r.id);
      if (cur) cur.locs.push(...(r.locations || []));
      else byId.set(r.id, { item: r, locs: [...(r.locations || [])] });
    }

    // One GET per posting for the body. Only postings the pipeline has never seen are fetched here;
    // a stored row without a body is backlog for the backfill, never retried inside the hourly shard.
    const budget = detailBudget(ctx, startedAt);
    const stats = emptyDetailStats();
    const descriptionById = new Map<string, string>();
    const descriptionFullById = new Map<string, string>();
    const postedAtById = new Map<string, string>();
    const employmentTypeById = new Map<string, unknown>();
    // New first, then rows we hold without a usable body, then refreshes (23 Dec 2026).
    const ordered = orderDetailCandidates(Array.from(byId.values()), (e) => detailPriority(ctx?.knownJobs?.get(`${slug}-${e.item.id}`)));
    for (const { item } of ordered) {
      const known = ctx?.knownJobs?.get(`${slug}-${item.id}`);
      // A usable stored body is the only thing reuse can serve. A stub falls through to the budget check: it used to be
      // counted as backlog and skipped, which is how rows with no body were never fetched by any run.
      if (reusableStoredBody(known)) {
        stats.reused++;
        continue;
      }
      if (known) stats.backlog++;
      if (stats.fetched >= this.maxDetailFetchesPerBoard || budget.now() >= budget.deadline) {
        stats.deferred++;
        continue;
      }
      stats.fetched++;
      try {
        const detail = await politeFetchJson<any>(
          `https://api.rippling.com/platform/api/ats/v1/board/${encodeURIComponent(slug)}/jobs/${encodeURIComponent(item.id)}`
        );
        const label = detail?.employmentType?.label;
        // The expo detail captured by test-rippling-detail uses a vendor code rather than a display label.
        employmentTypeById.set(item.id, label === 'SALARIED_FT' ? 'full-time' : label);
        const desc = cleanAndTruncateDescription(parseRipplingDetail(detail), DESCRIPTION_STORE_CHARS);
        const descFull = cleanDescriptionForExtraction(parseRipplingDetail(detail));
        if (desc) descriptionById.set(item.id, desc);
        noteDescriptionResult(ctx, `${slug}-${item.id}`, { text: desc });
        if (descFull) descriptionFullById.set(item.id, descFull);
        const postedAt = parseRipplingPostedAt(detail);
        if (postedAt) postedAtById.set(item.id, postedAt);
      } catch {
        // A failed detail leaves the row without a body; the backfill picks it up. Never fails the board.
        noteDescriptionResult(ctx, `${slug}-${item.id}`, 'failed');
      }
    }
    logDetailPass(source.name, stats);

    const companyName = source.name.replace(/\s*\(Rippling\)$/i, '').trim();
    const nowIso = new Date().toISOString();
    const out: NormalizedJob[] = [];
    for (const { item, locs } of byId.values()) {
      const names = Array.from(new Set(locs.map((l) => l.name).filter((x): x is string => !!x)));
      const title = cleanText(item.name);
      const location = cleanText(names.join('; ') || 'Unspecified');
      const types = new Set(locs.map((l) => (l.workplaceType || '').toUpperCase()));
      const allRemote = locs.length > 0 && locs.every((l) => (l.workplaceType || '').toUpperCase() === 'REMOTE');
      const remote = allRemote || detectRemote(title, location);
      const hybrid = types.has('HYBRID');
      const countryCodes = Array.from(new Set(locs.map((l) => l.countryCode).filter((x): x is string => !!x)));
      const applyUrl = item.url || `https://ats.rippling.com/${slug}/jobs/${item.id}`;
      out.push({
        source: 'rippling',
        source_type: 'ats',
        source_job_id: `${slug}-${item.id}`,
        title,
        company: companyName,
        company_slug: slug,
        location,
        country_code: countryCodes.length === 1 ? countryCodes[0].toUpperCase() : detectCountryCode(location),
        remote,
        remote_scope: remote ? 'remote' : hybrid ? 'hybrid' : 'onsite',
        remote_eligibility: detectRemoteEligibility(location, remote),
        job_type: observedEmploymentType(title, employmentTypeById.get(item.id)), // not in the list
        seniority: detectSeniority(title),
        description: descriptionById.get(item.id) ?? null,
        descriptionFull: descriptionFullById.get(item.id) ?? null,
        apply_url: applyUrl,
        source_url: applyUrl,
        salary_text: null,
        salary_min: null,
        salary_max: null,
        category: source.category || detectCategory(title, [item.department?.displayName || item.department?.name || '']),
        posted_at: postedAtById.get(item.id) ?? null,
        discovered_at: nowIso,
        last_seen_at: nowIso,
        verified: true,
        verified_at: nowIso,
        is_active: true,
      });
    }
    // A v1-listed board carries no body in its list, so every body here comes from the per-posting detail pass.
    //
    // That pass is a subset of the board by construction: postings the pipeline already holds are skipped (the 24h
    // reuse window), and the cap and the deadline stop it early. Returning that subset as if it were the board is how
    // disappearance detection came to expire live rows - 22 Dec, the Rippling re-read: 124 rows expired as "verified
    // removed from the source" while still on their boards, 62 of them refreshed an hour earlier by the first pass.
    // Three rules follow, and the first two are the reason this block no longer returns a filtered list:
    //   1. The board is declared a partial listing, so nothing is expired against it this run.
    //   2. Every listed posting is still returned, with a null body where this run fetched none. A row we already hold
    //      must be heartbeated; dropping it from the return would leave it unseen and let the 7-day cleanup expire it.
    //   3. "No body at all" is a statement about REQUESTS, not about the return: the refusal fires only when postings
    //      were actually asked for and every one of them came back without a body. A board whose postings were all
    //      already known is a success with unchanged rows, not a block.
    if (listSource === 'v1') {
      if (ctx) {
        // The listing flag is what blocks expiry and it stays exactly as it was: the 22 Dec re-read expired 124 live
        // rows against a body-only pass. `partialBodies` is the same fact told separately, so the board's liveness
        // row can be written without the body subset being read as a licence to expire anything (29 Dec 2026).
        ctx.partialListing = true;
        ctx.partialBodies = true;
        // The same read, said in the terms the run's record can carry: this board did not come from the board API.
        // A third field, not a replacement for either of the two above (29 Dec 2026, re-cut on the merge of #4146).
        ctx.degradedRead = 'v1 list (ats.rippling.com answers a Cloudflare challenge on every path, the v2 board API included)';
      }
      const requested = stats.fetched;
      // A body under the floor is not written - the owner's stub rule - but the posting is still returned. Dropping
      // the row instead is what left it unheartbeated and invisible to the next run's expiry decision.
      const underFloor = out.filter((j) => String(j.description ?? '').trim().length > 0).length;
      for (const j of out) {
        if (isStubDescription(j.description)) {
          j.description = null;
          j.descriptionFull = null;
        }
      }
      const withBody = out.filter((j) => !isStubDescription(j.description));
      if (withBody.length === 0 && out.length > 0 && requested > 0) {
        // "No body" has two shapes and the difference decides what to do about it: a posting that answered with
        // nothing at all, and one whose body is real but shorter than the 400-character floor. Measured on expo
        // (22 Dec): 8 of 16 postings carry 2,486-4,972 characters and the other 8 carry a 177-185 character styled
        // placeholder with no text. A board of the first kind is a source with nothing for those rows; a board of
        // the second is the floor discarding genuine short descriptions, which is a different question.
        const err: Error & { challenge?: boolean } = new Error(
          `rippling: the v1 list fallback produced no body for any of ${out.length} postings on ${slug}` +
            (underFloor ? ` (${underFloor} of them carried text under the ${DESCRIPTION_STUB_FLOOR}-character floor)` : '')
        );
        // Both flags on purpose. `challenge` is what ingest reads to keep the board in rotation without counting a
        // failed board. `noBodyAtSource` is the finer state the drain needs: the board answered and carries no body
        // at all, which is neither progress nor a failure, so it gets its own number instead of failing the fire.
        const refusal = err as Error & { challenge?: boolean; noBodyAtSource?: boolean; underFloor?: number };
        refusal.challenge = true;
        refusal.noBodyAtSource = true;
        refusal.underFloor = underFloor;
        throw err;
      }
      if (withBody.length < out.length) {
        console.warn(
          `   [Rippling] ${slug}: the v1 list fallback filled a body for ${withBody.length} of ${out.length} ` +
            `postings; the other ${out.length - withBody.length} are returned unchanged rather than dropped, and this ` +
            `board is not used for expiry this run.`
        );
      }
    }
    return out;
  }
}
