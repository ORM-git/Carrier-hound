import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchText } from '../utils/polite-fetch';
import { tenantAllows } from '../utils/tenant-robots';
import { cleanText, stripHtml, detectRemote, detectCategory, detectSeniority, detectCountryCode, detectRemoteEligibility } from '../utils/sanitizer';
import { sourceEmploymentType } from '../utils/sourceEmploymentType';
import { DESCRIPTION_STUB_FLOOR, detailBudget, detailPriority, emptyDetailStats, isStubDescription, logDetailPass, noteDescriptionResult, orderDetailCandidates, reusableStoredBody } from './descriptionFetch';

// Softgarden career sites (https://{tenant}.softgarden.io/) are server-rendered Wicket pages. The root redirects to
// /{lang}/vacancies, which lists every vacancy on one page (the pager is client-side, so one GET per board):
//   <div class="matchElement" id="job_id_{id}"> date (dd.mm.yy), title link (../job/{id}/{slug}), category, audience, location items.
// target = "{tenant}" (the subdomain). robots.txt disallows /api/, /rest/, /apply/, /apply-choice*, /*/widgets/ and the HR/admin
// trees, none of which are read. Each tenant's own robots.txt is read once per process (2s lock) and a board is skipped when
// / or /{lang}/vacancies is disallowed. The job URL is built here from the tenant, id and slug; apply buttons are never followed.
export const SOFTGARDEN_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,80}$/;
export const SOFTGARDEN_INTERVAL_MS = 2000;
export const SOFTGARDEN_MAX_JOBS = 2000;
/**
 * Detail fetches per board per run. A vacancy body is one more GET on the tenant's host, paced at the same 2s, so a
 * 1,000-posting board cannot be read in one visit: the shard fills the first few and the backfill drains the rest.
 * Before this existed the adapter wrote `description: ''` on every row by construction - 1,993 rows in four minutes
 * on 22 Dec, none of them scorable - which is the defect this pass exists to close.
 */
export const SOFTGARDEN_DETAIL_MAX_PER_BOARD = 12;

/**
 * The posting body out of a vacancy page.
 *
 * The list carries only the title and the meta; the body is server-rendered into `<div id="main">` (the sections
 * inside it hold the free text), and the page's own footer and apply block follow it. Comments are stripped first
 * because these pages ship commented-out paragraphs that would otherwise read as body text.
 */
export function parseSoftgardenDetail(html: string): string | null {
  const cleaned = html.replace(/<!--[\s\S]*?-->/g, '');
  // Only the posting's own container counts. Falling back to the whole document would hand back the page's chrome -
  // a nav bar and a footer are more than 60 characters - and a body-shaped stub is the defect this pass exists to
  // end, so a page without either container yields null and the row stays body-less for the backfill.
  const from = cleaned.indexOf('<div id="main">');
  // The fallback starts AFTER the opening tag, not at the attribute: slicing from the attribute index leaves the
  // tag's own text (`class="free-text">`) at the head of the body. Two of three boards sampled on 23 Dec have no
  // div#main at all, so this is the path most pages take, and the leak would have shipped into every one of them.
  const freeTextAt = cleaned.indexOf('class="free-text"');
  const freeText = freeTextAt >= 0 ? cleaned.indexOf('>', freeTextAt) + 1 : -1;
  if (from < 0 && freeText <= 0) return null;
  const body = from >= 0 ? cleaned.slice(from) : cleaned.slice(freeText);
  const stops = ['id="footer"', 'class="footer', 'Jetzt bewerben', 'jetzt-bewerben'].map((m) => body.indexOf(m)).filter((i) => i > 0);
  const slice = body.slice(0, stops.length > 0 ? Math.min(...stops) : 12000);
  const text = cleanText(stripHtml(slice));
  if (text.length >= DESCRIPTION_STUB_FLOOR) return text;
  const fallback = freeText > 0 ? cleanText(stripHtml(cleaned.slice(freeText, freeText + 12000))) : '';
  const best = fallback.length > text.length ? fallback : text;
  return best.length > 0 ? best : null;
}

/**
 * The currency a Softgarden board pays in. The provider is German-speaking (every tenant observed is DE, AT or CH),
 * and the salary fields are null today, so this is a default rather than a conversion: USD was simply wrong, and a
 * wrong currency that is inert today is how a wrong value survives a year.
 */
export function softgardenCurrency(countryCode: string | null | undefined): string {
  return String(countryCode || '').toUpperCase() === 'CH' ? 'CHF' : 'EUR';
}

/**
 * The currency of a BOARD, which is what the currency is here: one tenant is one employer in one country, and its
 * postings are not priced individually. Read off the board's own locations rather than one row's, so a Swiss board
 * stays CHF where a single city does not resolve on its own (Winterthur, Genf and Vaduz all return null).
 */
export function softgardenBoardCurrency(locations: Iterable<string | null | undefined>): string {
  let swiss = 0;
  let elsewhere = 0;
  for (const location of locations) {
    const code = detectCountryCode(String(location || ''));
    if (code === 'CH') swiss++;
    else if (code) elsewhere++;
  }
  return softgardenCurrency(swiss > elsewhere ? 'CH' : 'DE');
}

export interface SoftgardenRow { id: string; slug: string; title: string; date: string | null; location: string; category: string }

function isoFromDeDate(s: string): string | null {
  const m = /^(\d{2})\.(\d{2})\.(\d{2}|\d{4})$/.exec(s.trim());
  if (!m) return null;
  const y = m[3].length === 2 ? `20${m[3]}` : m[3];
  const iso = `${y}-${m[2]}-${m[1]}T00:00:00.000Z`;
  return Number.isNaN(Date.parse(iso)) ? null : iso;
}

// "(m/w/d)", "(w/m/d)", "(m/f/x)", "(m/w/d/x)", "(gn)" gender markers are noise in the display title.
export function cleanSoftgardenTitle(t: string): string {
  return cleanText(t.replace(/\s*[(\[]\s*(?:[mwdfx]\*?\s*[\/|]\s*){1,3}[mwdfx]\*?\s*[)\]]/gi, '').replace(/\s*[(\[]\s*gn\s*[)\]]/gi, '')).replace(/\s*[-–,]\s*$/, '').trim();
}

const UNSOLICITED = /initiativ|spontan|unsolicited|open application/i;

export function parseSoftgardenRows(html: string): SoftgardenRow[] {
  const rows: SoftgardenRow[] = [];
  const parts = html.split(/<div class="matchElement" id="job_id_/).slice(1);
  for (const part of parts) {
    const id = /^(\d+)"/.exec(part)?.[1];
    if (!id) continue;
    const a = /<a href="[^"]*\/job\/\d+\/([^"?]*)[^"]*"[^>]*>([\s\S]*?)<\/a>/.exec(part);
    if (!a) continue;
    const title = cleanSoftgardenTitle(stripHtml(a[2]));
    if (!title) continue;
    const date = /class="matchValue date">([^<]*)</.exec(part)?.[1] || '';
    const category = cleanText(stripHtml(/class="matchValue jobcategory">([^<]*)</.exec(part)?.[1] || ''));
    const locs: string[] = [];
    for (const m of part.matchAll(/class="location-view-item">([^<]*)</g)) {
      const l = cleanText(stripHtml(m[1]));
      if (l && !locs.includes(l)) locs.push(l);
    }
    rows.push({ id, slug: a[1], title, date: isoFromDeDate(date), location: locs.slice(0, 3).join(', '), category });
  }
  return rows;
}

export class SoftgardenAdapter implements SourceAdapter {
  readonly type = 'softgarden';
  /** A body costs one more request, so the pipeline's stored bodies are reused instead of refetched. */
  readonly preloadsKnownJobs = true;
  maxDetailFetchesPerBoard = SOFTGARDEN_DETAIL_MAX_PER_BOARD;

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const startedAt = (ctx?.now ?? Date.now)();
    const slug = source.target.trim().toLowerCase();
    if (!SOFTGARDEN_SLUG_RE.test(slug)) throw new Error('softgarden: target must be the tenant subdomain');
    const host = `${slug}.softgarden.io`;
    if (!(await tenantAllows(host, ['/', '/de/vacancies', '/en/vacancies'], SOFTGARDEN_INTERVAL_MS))) {
      throw new Error('softgarden: tenant robots.txt disallows the vacancy list, board skipped');
    }
    const html = await politeFetchText(`https://${host}/`, { rateLimitMs: SOFTGARDEN_INTERVAL_MS });
    const seen = new Map<string, SoftgardenRow>();
    for (const r of parseSoftgardenRows(html)) {
      if (UNSOLICITED.test(r.title) || seen.has(r.id)) continue;
      if (seen.size >= SOFTGARDEN_MAX_JOBS) break;
      seen.set(r.id, r);
    }
    if (ctx) ctx.report = { pages: [{ index: 0, status: 'ok', httpStatus: null, jobsReturned: seen.size }], reportedTotal: null };
    if (seen.size === 0) return [];

    // The body pass. Known postings are skipped (the 24h reuse window), the cap and the deadline bound the rest, and
    // a failed detail leaves the row without a body rather than failing the board - the backfill picks those up.
    const budget = detailBudget(ctx, startedAt);
    const detailStats = emptyDetailStats();
    const bodies = new Map<string, string>();
    /** Bodies this run paid a request for and returned, so the drain can tell a paid body from a free one. */
    const detailFetchedIds: string[] = [];
    /** Listing rows we did not consult, and why. Printed by the drain as "not fetched", never as "empty at source". */
    let unfetched = 0;
    let unfetchedReason: 'cap' | 'budget' = 'cap';
    /** Bodies fetched and rejected for being under the floor: the floor's decision, not the source's silence. */
    let belowFloor = 0;
    if (this.maxDetailFetchesPerBoard > 0) {
      // New first, then rows we hold without a usable body, then refreshes (23 Dec 2026).
      const ordered = orderDetailCandidates(Array.from(seen.values()), (r) => detailPriority(ctx?.knownJobs?.get(`${slug}-${r.id}`)));
      for (const r of ordered) {
        const known = ctx?.knownJobs?.get(`${slug}-${r.id}`);
        // A usable stored body is the only thing reuse can serve; a stub falls through to the budget check below.
        if (reusableStoredBody(known)) {
          detailStats.reused++;
          continue;
        }
        if (known) detailStats.backlog++;
        if (detailStats.fetched >= this.maxDetailFetchesPerBoard) {
          detailStats.deferred++;
          unfetched++;
          unfetchedReason = 'cap';
          continue;
        }
        if (budget.now() >= budget.deadline) {
          detailStats.deferred++;
          unfetched++;
          unfetchedReason = 'budget';
          continue;
        }
        detailStats.fetched++;
        try {
          const page = await politeFetchText(`https://${host}/job/${r.id}${r.slug ? `/${r.slug}` : ''}`, { rateLimitMs: SOFTGARDEN_INTERVAL_MS });
          const body = parseSoftgardenDetail(page);
          noteDescriptionResult(ctx, `${slug}-${r.id}`, { text: body });
          // A body under the floor is not written (the drain would take it) and is not "empty at the source" either:
          // it is the floor's call, and it gets its own number. Contract rules 1 and 3 in scripts/adapters/types.ts.
          if (body && body.length >= DESCRIPTION_STUB_FLOOR) {
            bodies.set(r.id, body);
            detailFetchedIds.push(`${slug}-${r.id}`);
          } else if (body) {
            belowFloor++;
          }
        } catch {
          // A vacancy page that will not load is not a board failure: the row is returned without a body and the
          // backfill retries it later, exactly like a detail the cap deferred.
          noteDescriptionResult(ctx, `${slug}-${r.id}`, 'failed');
        }
      }
      logDetailPass(source.name, detailStats);
    }
    // The counters the drain reads. The return below stays the WHOLE listing with a null body where this run
    // fetched none: dropping unfetched rows from it would stop them being heartbeated, and the 7-day cleanup would
    // expire rows we still hold - the 124-row Rippling expiry of 22 Dec. Softgarden's listing is one page carrying
    // the whole board, so the return is complete and ctx.partialListing is deliberately not set.
    if (ctx?.report) {
      if (unfetched > 0) ctx.report.unfetched = { count: unfetched, reason: unfetchedReason };
      if (belowFloor > 0) ctx.report.belowFloor = belowFloor;
      if (detailFetchedIds.length > 0) ctx.report.detailFetchedIds = detailFetchedIds;
    }
    // Contract rule 4, and the condition is the whole of it: a refusal is only honest when the WHOLE board was
    // requested. With a cap in play, "no body for any posting" would be a conclusion drawn from a sample, and the
    // drain subtracts the board's entire missing count when a refusal lands - a fact about our cap written as a fact
    // about the source. So this fires only when every listed posting was asked for and none answered with a body.
    if (this.maxDetailFetchesPerBoard > 0 && seen.size > 0 && detailStats.fetched === seen.size && bodies.size === 0) {
      const err = new Error(
        `softgarden: no body for any of ${seen.size} postings on ${slug}` +
          (belowFloor > 0 ? ` (${belowFloor} of them carried text under the ${DESCRIPTION_STUB_FLOOR}-character floor)` : '')
      ) as Error & { challenge?: boolean; noBodyAtSource?: boolean };
      // Both flags, as rippling sets them: `challenge` keeps the board in rotation without counting a failed board in
      // ingest, and `noBodyAtSource` is the finer state the drain records as a refusal rather than as progress.
      err.challenge = true;
      err.noBodyAtSource = true;
      throw err;
    }

    const companyName = source.name.trim();
    const nowIso = new Date().toISOString();
    const currency = softgardenBoardCurrency([...seen.values()].map((r) => r.location));
    return [...seen.values()].map((j) => {
      const location = j.location || 'Unspecified';
      const remote = detectRemote(j.title, location);
      const url = `https://${host}/job/${j.id}${j.slug ? `/${j.slug}` : ''}`;
      return {
        source: 'softgarden',
        source_type: 'ats',
        source_job_id: `${slug}-${j.id}`,
        title: j.title,
        company: companyName,
        company_slug: slug,
        location,
        country_code: detectCountryCode(location),
        remote,
        remote_scope: remote ? 'remote' : 'onsite',
        remote_eligibility: detectRemoteEligibility(location, remote),
        job_type: sourceEmploymentType(j.title, undefined),
        seniority: detectSeniority(j.title),
        description: bodies.get(j.id) ?? null,
        apply_url: url,
        source_url: url,
        salary_text: null,
        salary_min: null,
        salary_max: null,
        currency,
        salary_period: 'yearly',
        category: source.category || detectCategory(j.title, []),
        posted_at: j.date as any,
        discovered_at: nowIso,
        last_seen_at: nowIso,
        verified: true,
        verified_at: nowIso,
        is_active: true,
      } as NormalizedJob;
    });
  }
}
