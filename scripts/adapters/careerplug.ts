import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetch, politeFetchText } from '../utils/polite-fetch';
import { DESCRIPTION_STORE_CHARS, cleanText, stripHtml, cleanAndTruncateDescription, cleanDescriptionForExtraction, detectRemote, detectCategory, detectSeniority, detectCountryCode, detectRemoteEligibility, normalizeDate } from '../utils/sanitizer';
import { sourceEmploymentType } from '../utils/sourceEmploymentType';
import { detailBacklogTurn, detailBudget, detailPriority, emptyDetailStats, isStubDescription, logDetailPass, noteDescriptionResult, orderDetailCandidates, reusableStoredBody } from './descriptionFetch';

// CareerPlug career sites (https://{tenant}.careerplug.com/jobs) are server-rendered HTML lists.
// target = "{tenant}" (the subdomain). Each row is <a aria-label="{title} in {place}" href="/jobs/{numeric id}"> with a
// .name span (title) and a .job-location block. Pages are 30 rows, linked as /jobs?page=N.
// robots.txt (careerplug.com and tenant hosts) disallows /j/, /apply-style paths, /jobs.js and /manage/; only /jobs and /jobs?page=N are read.
// The detail GET on /jobs/{id} redirects to /jobs/{id}/apps/new (the application form with the posting embedded); that
// is the page both the body and the date are read from, so the code assumes /jobs/{id} is a posting page at its peril.
// One GET per page, at most CAREERPLUG_MAX_PAGES pages per board; the page links are built here, never followed from the HTML.
export const CAREERPLUG_SLUG_RE = /^[a-z0-9][a-z0-9-]{0,80}$/;
export const CAREERPLUG_MAX_PAGES = 8;
// All tenants share careerplug.com's pacing lock; 2s per GET (tenant hostnames differ, so the per-host floor map cannot carry this).
export const CAREERPLUG_INTERVAL_MS = 2000;

// Per-tenant robots: one GET of the tenant's own robots.txt per board per process, cached per slug, through the same 2s lock.
// Rules for * and CareerMonkeBot are read; Allow lines are ignored (conservative). The board is skipped when /jobs or /jobs?page= is disallowed.
const tenantRobotsCache = new Map<string, string[]>();
export function clearCareerPlugRobotsCache(): void { tenantRobotsCache.clear(); }
export function parseRobotsDisallows(body: string): string[] {
  const out: string[] = [];
  let applies = false;
  let sawRule = false;
  for (const raw of body.split(/\r?\n/)) {
    const line = raw.replace(/#.*$/, '').trim();
    if (!line) continue;
    const ua = /^user-agent:\s*(.+)$/i.exec(line);
    if (ua) {
      if (sawRule) { applies = false; sawRule = false; }
      if (/^(\*|careermonkebot)/i.test(ua[1].trim())) applies = true;
      continue;
    }
    sawRule = true;
    const d = /^disallow:\s*(.*)$/i.exec(line);
    if (applies && d && d[1].trim()) out.push(d[1].trim());
  }
  return out;
}
function robotsBlocks(disallows: string[], path: string): boolean {
  return disallows.some((d) => {
    if (d === '/') return true;
    if (/[*$]/.test(d)) {
      const re = new RegExp('^' + d.replace(/[.+?^{}()|[\]\\]/g, '\\$&').replace(/\*/g, '.*').replace(/\$$/, '$'));
      return re.test(path);
    }
    return path.startsWith(d);
  });
}
async function tenantAllowsJobs(slug: string): Promise<boolean> {
  let rules = tenantRobotsCache.get(slug);
  if (!rules) {
    const res = await politeFetch(`https://${slug}.careerplug.com/robots.txt`, { rateLimitMs: CAREERPLUG_INTERVAL_MS, skipRobotsCheck: true, retries: 0 }).catch((e) => {
      if (/\b404\b/.test(String(e && e.message))) return null;
      throw e;
    });
    rules = res && res.ok ? parseRobotsDisallows(await res.text()) : [];
    tenantRobotsCache.set(slug, rules);
  }
  return !robotsBlocks(rules, '/jobs') && !robotsBlocks(rules, '/jobs?page=2');
}

/**
 * `datePosted` out of the page's JSON-LD JobPosting block, as ISO. The posting page carries no visible date we can
 * trust (the bare /jobs/{id} URL 302s to /jobs/{id}/apps/new and the only date-shaped strings there are form
 * timestamps), but it does embed one `application/ld+json` JobPosting with `datePosted` - verified live 13 Dec 2026
 * on culligan-careers job 3730958: "2026-12-11T14:19:35+00:00". Null when the block, the field or the date is missing.
 */
export function parseCareerPlugPostedAt(html: string): string | null {
  const blocks = [...(html || '').matchAll(/<script[^>]*application\/ld\+json[^>]*>([\s\S]*?)<\/script>/gi)];
  for (const b of blocks) {
    let data: any;
    try {
      data = JSON.parse(b[1]);
    } catch {
      continue; // a malformed block is not a date
    }
    for (const node of Array.isArray(data) ? data : [data]) {
      if (!node || typeof node !== 'object') continue;
      if (String(node['@type'] || '').toLowerCase() !== 'jobposting') continue;
      if (typeof node.datePosted !== 'string') continue;
      const postedAt = normalizeDate(node.datePosted);
      if (postedAt) return postedAt;
    }
  }
  return null;
}

export interface CareerPlugRow { id: string; title: string; location: string }

export function parseCareerPlugRows(html: string): CareerPlugRow[] {
  const rows: CareerPlugRow[] = [];
  const re = /<a\b[^>]*\bhref="\/jobs\/(\d+)"[^>]*>([\s\S]*?)<\/a>/g;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    const body = m[2];
    const t = /<span class="name">([\s\S]*?)<\/span>/.exec(body);
    if (!t) continue;
    const title = cleanText(stripHtml(t[1]));
    if (!title) continue;
    const loc = /<div class="job-location[^"]*">([\s\S]*?)<\/div>\s*<\/div>/.exec(body) || /<div class="job-location[^"]*">([\s\S]*)/.exec(body);
    let location = loc ? cleanText(stripHtml(loc[1].replace(/<span[^>]*class='job-row-title[^>]*>[\s\S]*?<\/span>/g, ' '))) : '';
    // Rows read "ST-City-ZIP" (e.g. OR-Gresham-97030): turn into "City, ST".
    const p = /^([A-Z]{2})-(.+?)(?:-\d{4,6}(?:-\d{4})?)?$/.exec(location);
    if (p) location = `${p[2]}, ${p[1]}`;
    rows.push({ id: m[1], title, location });
  }
  return rows;
}

/**
 * The posting body is server-rendered on /jobs/{id} inside div.job-description-container (usually a
 * .trix-content block). Verified live 13 Dec 2026 on three tenants - culligan-careers, jackson-hewitt-careers
 * and servpro-careers all return it - and the tenants' robots.txt disallows /j/, /apps/, /manage/, /jobs.js
 * and friends but not /jobs/{id}, which is the path this reads.
 */
export function parseCareerPlugDetail(html: string): string | null {
  const at = html.indexOf('job-description-container');
  if (at < 0) return null;
  const from = at;
  const ends = ['<div class="apply-page-', 'id="apply-form', '<footer']
    .map((t) => html.indexOf(t, from + 10))
    .filter((i) => i > 0);
  const end = ends.length > 0 ? Math.min(...ends) : Math.min(html.length, from + 120_000);
  const body = html.slice(from, end).trim();
  return body || null;
}

export class CareerPlugAdapter implements SourceAdapter {
  readonly type = 'careerplug';
  /** Detail fetches are one request per posting, so reuse whatever the pipeline already stored. */
  readonly preloadsKnownJobs = true;
  /**
   * Bounded per board, not per run: every CareerPlug tenant shares the 2s careerplug.com pacing lock, so a per-run cap
   * of the whole null backlog (6,027 rows on 23 Dec) would starve the list reads, while 12 per board spreads the same
   * work over visits and keeps each board's list read on time. A board with more than 12 rows needing a date drains
   * over two passes.
   */
  maxDetailFetchesPerBoard = 12;

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const startedAt = (ctx?.now ?? Date.now)();
    const slug = source.target.trim().toLowerCase();
    if (!CAREERPLUG_SLUG_RE.test(slug)) throw new Error('careerplug: target must be the tenant subdomain');
    if (!(await tenantAllowsJobs(slug))) throw new Error('careerplug: tenant robots.txt disallows /jobs, board skipped');
    const base = `https://${slug}.careerplug.com/jobs`;
    const seen = new Map<string, CareerPlugRow>();
    const pages: { index: number; status: 'ok'; httpStatus: number | null; jobsReturned: number }[] = [];
    for (let page = 1; page <= CAREERPLUG_MAX_PAGES; page++) {
      const html = await politeFetchText(page === 1 ? base : `${base}?page=${page}`, { rateLimitMs: CAREERPLUG_INTERVAL_MS });
      const rows = parseCareerPlugRows(html);
      const before = seen.size;
      for (const r of rows) if (!seen.has(r.id)) seen.set(r.id, r);
      pages.push({ index: page - 1, status: 'ok', httpStatus: null, jobsReturned: rows.length });
      // A short page or a page with nothing new is the last one.
      if (rows.length < 30 || seen.size === before) break;
    }
    if (ctx) ctx.report = { pages, reportedTotal: null };
    if (seen.size === 0) return [];

    // One GET per posting that needs one. The list carries no date, so a posting's datePosted is only on its own page -
    // but fetching that page for a row that already holds a date would cost 19,836 requests to learn nothing (measured
    // 23 Dec 2026: 2,099 rows inside 45 days, 17,737 past it, 6,027 with a null date). So the fetch is for a posting
    // the pipeline has never seen, or a stored row with no posted_at. Everything else is reused without a request.
    //
    // The same page carries the body, so a row fetched for its date gets its description too - the write path is
    // fill-only, so that cannot overwrite a body we already have. A stored row that has a date and no body is the
    // description backfill's job, never this shard's: it is counted as backlog and left alone.
    const budget = detailBudget(ctx, startedAt);
    const stats = emptyDetailStats();
    const descriptionById = new Map<string, string>();
    const descriptionFullById = new Map<string, string>();
    const postedAtById = new Map<string, string>();
    // New first, then rows we hold without a usable body, then refreshes (23 Dec 2026). On a backlog turn the rows we
    // already hold WITHOUT A DATE go first instead (28 Dec 2026): a careerplug row's date exists only on its detail
    // page, so an undated stored row is starved by every new row that arrives, and the board produces new rows every
    // run. Measured that day: 72% of the board's rows dated, 40 rows first seen in a day with none.
    //
    // Worth knowing before reading any coverage chart for this source: the LIST carries no date at all, so every
    // dated careerplug row came from a per-posting detail fetch. "Percent dated" for careerplug is therefore a
    // function of crawl budget, not of parsing, and it means something different from the same number for any other
    // source.
    const backlogFirst = detailBacklogTurn(startedAt);
    const ordered = orderDetailCandidates(
      Array.from(seen.values()),
      (j) => detailPriority(ctx?.knownJobs?.get(`${slug}-${j.id}`)),
      { backlogFirst, isBacklog: (j) => { const known = ctx?.knownJobs?.get(`${slug}-${j.id}`); return !!known && !known.posted_at; } }
    );
    for (const j of ordered) {
      const known = ctx?.knownJobs?.get(`${slug}-${j.id}`);
      // A stored row is skipped only when it carries BOTH the date this adapter needs and a usable body. A stored row
      // with no usable description is work for this pass (23 Dec 2026): it used to be counted as backlog and skipped,
      // which is how rows with no body were never fetched by any run.
      const needsDate = !known || !known.posted_at;
      // `!!known` kept: a new row is work because it has no date (needsDate), not because it has no body, and counting
      // it as backlog would make the stat mean two different things.
      const needsBody = !!known && !reusableStoredBody(known);
      if (!needsDate && !needsBody) {
        stats.reused++;
        continue;
      }
      if (needsBody) stats.backlog++;
      if (stats.fetched >= this.maxDetailFetchesPerBoard || budget.now() >= budget.deadline) {
        stats.deferred++;
        continue;
      }
      stats.fetched++;
      try {
        const page = await politeFetchText(`https://${slug}.careerplug.com/jobs/${j.id}`, { rateLimitMs: CAREERPLUG_INTERVAL_MS });
        const desc = cleanAndTruncateDescription(parseCareerPlugDetail(page || ''), DESCRIPTION_STORE_CHARS);
        const descFull = cleanDescriptionForExtraction(parseCareerPlugDetail(page || ''));
        if (desc) descriptionById.set(j.id, desc);
        noteDescriptionResult(ctx, `${slug}-${j.id}`, { text: desc });
        if (descFull) descriptionFullById.set(j.id, descFull);
        const postedAt = parseCareerPlugPostedAt(page || '');
        if (postedAt) postedAtById.set(j.id, postedAt);
      } catch {
        // A failed detail leaves the row without a body; the backfill picks it up. Never fails the board.
        noteDescriptionResult(ctx, `${slug}-${j.id}`, 'failed');
      }
    }
    logDetailPass(source.name, stats);

    const companyName = source.name.trim();
    const nowIso = new Date().toISOString();
    return [...seen.values()].map((j) => {
      const location = j.location || 'Unspecified';
      const remote = detectRemote(j.title, location);
      const url = `https://${slug}.careerplug.com/jobs/${j.id}`;
      return {
        source: 'careerplug',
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
        description: descriptionById.get(j.id) || '',
        descriptionFull: descriptionFullById.get(j.id) ?? null,
        apply_url: url,
        source_url: url,
        salary_text: null,
        salary_min: null,
        salary_max: null,
        currency: 'USD',
        salary_period: 'yearly',
        category: source.category || detectCategory(j.title, []),
        posted_at: postedAtById.get(j.id) ?? null,
        discovered_at: nowIso,
        last_seen_at: nowIso,
        verified: true,
        verified_at: nowIso,
        is_active: true,
      } as NormalizedJob;
    });
  }
}
