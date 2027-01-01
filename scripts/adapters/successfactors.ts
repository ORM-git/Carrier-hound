import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchText } from '../utils/polite-fetch';
import { sourceEmploymentType } from '../utils/sourceEmploymentType';
import { detailBudget, detailPriority, emptyDetailStats, isStubDescription, logDetailPass, noteDescriptionResult, orderDetailCandidates, reusableStoredBody } from './descriptionFetch';
import {
  DESCRIPTION_STORE_CHARS,
  cleanText,
  stripSuccessFactorsGradePrefix,
  cleanAndTruncateDescription,
  cleanDescriptionForExtraction,
  detectRemote,
  detectCategory,
  detectSeniority,
  detectCountryCode,
  detectRemoteEligibility,
} from '../utils/sanitizer';

// NOTE: this header used to say "DRAFT, flag OFF, no board rows". That was wrong, and it is recorded here so nobody
// deletes working code on the strength of it: 13 tenants are enabled in scripts/config/companies-scheduled.json and
// the source carries 3,083 active rows with no body (owner's count, 13 Dec 2026), so the adapter does run.
//
// SAP SuccessFactors "Career Site Builder" public search page (server-rendered HTML), on the
// employer's OWN domain (jobs.atos.net, jobs.heromotocorp.com, careers.payu.in, ...), NOT on successfactors.com:
//   GET https://{host}/search/?q=&startrow={n}   -> <tr class="data-row"> rows with jobTitle-link, jobLocation, jobDate, optional department/facility,
//   and the stated total in "Results <b>1 - 50</b> of <b>422</b>". Page size is set by the site (10, 25, 50 and 100 seen) so the walk advances by rows returned.
// Shape confirmed live 2026-12-02 on jobs.atos.net (422), jobs.heromotocorp.com (91), jobs.mahindracareers.com (578), careers.payu.in (150), jobs.volvogroup.com (359).
// No description on the list and no pay. posted_at comes from the stated jobDate only (formats "Dec 2, 2026" and "2 Dec 2026"); absent stays null.
//
// The body is a SECOND REQUEST PER POSTING, the posting's own page. Verified 13 Dec 2026 on 12 tenants (atos,
// heromotocorp, payu, volvogroup, mahindracareers, commscope, zalaris, tatapower, swissre, anz, lupin, tataelectronics):
// every detail page carries a div.jobdescription with 2.4k-7.3k chars of text. careers.payu.in is the one tenant whose
// postings really are placeholders (the div says "to be uploaded"), which is the source's content, not a parse failure.
// Each tenant host's robots.txt allows /job/ (only /applybutton/, /talentcommunity/, /services/ and similar are
// disallowed), and every tenant host is already in ROBOTS_OWN_HOSTS so its own robots.txt governs it.
// The same engine can also render client-side (zalaris, careerswith-us, tatapower, commscope returned no rows): that is a failure, never "0 jobs".
// robots.txt is read from the tenant's own host (politeFetch ROBOTS_OWN_HOSTS). SourceConfig.target is the bare host, e.g. "jobs.atos.net".
const MAX_PAGES = 200;
const MONTHS: Record<string, number> = { jan: 0, feb: 1, mar: 2, apr: 3, may: 4, jun: 5, jul: 6, aug: 7, sep: 8, oct: 9, nov: 10, dec: 11 };
const decode = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)))
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&');
const text = (s: string) => decode(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

export function parseSfDate(raw: string): string | null {
  const s = raw.trim();
  let m = s.match(/^([A-Za-z]{3})[a-z]*\.? (\d{1,2}), (\d{4})$/);
  let mon: number | undefined, day = 0, year = 0;
  if (m) { mon = MONTHS[m[1].toLowerCase()]; day = Number(m[2]); year = Number(m[3]); }
  else if ((m = s.match(/^(\d{1,2}) ([A-Za-z]{3})[a-z]*\.? (\d{4})$/))) { mon = MONTHS[m[2].toLowerCase()]; day = Number(m[1]); year = Number(m[3]); }
  if (mon === undefined || !day) return null;
  return new Date(Date.UTC(year, mon, day)).toISOString();
}

// Obvious source-side placeholder postings ("EWS Dummy Position-Testing"). Deliberately narrow: only title phrases that name a dummy/test position.
export const SF_DUMMY_TITLE = /\bdummy\s+(?:position|job|requisition|req)\b|\btest(?:ing)?[\s-]+(?:position|job|requisition)\b|\b(?:position|job)[\s-]+testing\b/i;

export interface SfRow {
  id: string;
  title: string;
  href: string;
  location: string;
  date: string;
  department: string;
  facility: string;
}

export function parseSfRows(html: string): SfRow[] {
  const rows: SfRow[] = [];
  for (const raw of html.split('<tr class="data-row">').slice(1)) {
    const block = raw.split('</tr>')[0];
    const a = block.match(/<a[^>]*class="jobTitle-link"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/) || block.match(/<a[^>]*href="([^"]+)"[^>]*class="jobTitle-link"[^>]*>([\s\S]*?)<\/a>/);
    if (!a) continue;
    const id = a[1].match(/\/(\d+)\/?(?:[?#].*)?$/);
    if (!id) continue;
    const cell = (cls: string) => {
      const m = block.match(new RegExp(`<td class="col${cls}[^"]*"[^>]*>([\\s\\S]*?)</td>`));
      return m ? text(m[1]) : '';
    };
    rows.push({ id: id[1], title: text(a[2]), href: decode(a[1]), location: cell('Location'), date: cell('Date'), department: cell('Department'), facility: cell('Facility') });
  }
  return rows;
}

// Second Career Site Builder template (commscope, zalaris): <li class="job-tile ..." data-url="/job/.../{id}/"> tiles whose values sit in
// <div id="job-{id}-desktop-section-{location|date|dept|facility}-value">. Used only when the table template yields no rows.
export function parseSfTiles(html: string): SfRow[] {
  const rows: SfRow[] = [];
  const seen = new Set<string>();
  for (const raw of html.split(/<li\s+class="job-tile\b/).slice(1)) {
    const block = raw.split('</li>')[0];
    const a = block.match(/<a[^>]*class="[^"]*jobTitle-link[^"]*"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>/) || block.match(/<a[^>]*href="([^"]+)"[^>]*class="[^"]*jobTitle-link[^"]*"[^>]*>([\s\S]*?)<\/a>/);
    if (!a) continue;
    const id = a[1].match(/\/(\d+)\/?(?:[?#].*)?$/);
    if (!id || seen.has(id[1])) continue;
    seen.add(id[1]);
    const val = (name: string) => {
      const m = block.match(new RegExp(`id="job-${id[1]}-desktop-section-${name}-value"[^>]*>([\\s\\S]*?)</div>`));
      return m ? text(m[1]) : '';
    };
    rows.push({ id: id[1], title: text(a[2]), href: decode(a[1]), location: val('location'), date: val('date'), department: val('dept'), facility: val('facility') });
  }
  return rows;
}

export function parseSfTotal(html: string): number | null {
  const m = html.match(/of\s*<b>\s*([\d,]+)\s*<\/b>/) || html.match(/\bof\s+([\d,]+)\s+Jobs\b/);
  return m ? Number(m[1].replace(/,/g, '')) : null;
}

/**
 * The posting body out of a detail page: the inner HTML of the element carrying class="jobdescription".
 * The element is a <span> on every tenant measured (atos, payu, swissre, ...), not a <div>, so the tag name is
 * read from the match and the close is found by counting that same tag - a fixed "div" would either overrun or
 * stop at the enclosing div's close.
 */
export function parseSfDetail(html: string): string | null {
  const open = /<(\w+)[^>]*class="jobdescription"[^>]*>/i.exec(html);
  if (!open) return null;
  const tag = open[1].toLowerCase();
  const from = open.index + open[0].length;
  const re = new RegExp(`<(/?)${tag}\\b`, 'gi');
  re.lastIndex = from;
  let depth = 1;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html))) {
    if (m[1] === '/') depth--;
    else depth++;
    if (depth === 0) return html.slice(from, m.index).trim() || null;
  }
  return null;
}

export class SuccessFactorsAdapter implements SourceAdapter {
  readonly type = 'successfactors';
  /** Detail fetches are one request per posting, so reuse whatever the pipeline already stored. */
  readonly preloadsKnownJobs = true;
  /** Bounded per board: a tenant can carry 547 postings (mahindracareers) and each host is paced at 1s. */
  maxDetailFetchesPerBoard = 50;
  /**
   * The listing can be read in slices (26 Dec 2026): nine tenants need 59-438 requests for one whole read against a
   * fire of about 50 minutes, so a whole read per visit is not a budget question. A visit with ctx.cursor starts where
   * the last one stopped and reads at most pageBudget pages. See src/lib/ingestion/boardCursor.ts.
   */
  readonly supportsCursor = true;

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const startedAt = (ctx?.now ?? Date.now)();
    const host = source.target.trim().toLowerCase();
    if (!/^[a-z0-9-]+(\.[a-z0-9-]+)+$/.test(host)) throw new Error('successfactors: target must be a bare host like "jobs.example.com"');
    const all: SfRow[] = [];
    const seen = new Set<string>();
    let total: number | null = null;
    // A cursor visit re-reads the previous visit's last page first, so the stitch can be checked, then carries on from
    // where that visit stopped. Without a cursor every line below behaves as it always has: start at 0, read to the end.
    const plan = ctx?.cursor ?? null;
    let startrow = plan ? (plan.boundary ? plan.boundary.startrow : plan.startrow) : 0;
    // With a boundary to re-read, one page would only ever re-read it and never advance, so such a visit gets two.
    const pageLimit = plan ? Math.max(plan.boundary ? 2 : 1, plan.pageBudget) : MAX_PAGES;
    let reachedEnd = false;
    let boundaryMatched: boolean | null = null;
    let lastPage: { startrow: number; ids: string[] } | null = null;
    for (let page = 0; page < pageLimit; page++) {
      const html = await politeFetchText(`https://${host}/search/?q=&startrow=${startrow}`);
      let rows = parseSfRows(html);
      if (rows.length === 0) rows = parseSfTiles(html);
      if (page === 0) {
        total = parseSfTotal(html);
        // No rows and no stated total on the first page: client-side render, blocked page or markup change. Not "0 jobs".
        if (rows.length === 0 && startrow === 0) throw new Error('successfactors: first page has no job rows (not treated as 0 jobs)');
        if (plan?.boundary) {
          const ids = rows.map((r) => r.id);
          boundaryMatched = ids.length === plan.boundary.ids.length && ids.every((id, i) => id === plan.boundary!.ids[i]);
        }
      }
      const fresh = rows.filter((r) => !seen.has(r.id));
      ctx?.report?.pages.push({ index: page, status: 'ok', httpStatus: 200, jobsReturned: fresh.length });
      for (const r of fresh) { seen.add(r.id); all.push(r); }
      if (rows.length > 0) lastPage = { startrow, ids: rows.map((r) => r.id) };
      startrow += rows.length;
      if (rows.length === 0 || fresh.length === 0 || (total !== null && startrow >= total)) { reachedEnd = true; break; }
    }
    if (total !== null && ctx?.report) ctx.report.reportedTotal = total;
    // A visit is one whole read only when it started at the top, had no boundary to re-read and reached the end. Every
    // other visit is a slice: it reports cursor_partial, and it says so on ctx.partialListing too, so the disappearance
    // check skips the board on either signal.
    const partial = plan ? !(plan.startrow === 0 && !plan.boundary && reachedEnd) : false;
    if (plan && ctx) {
      if (ctx.report) {
        ctx.report.cursor = { startrow: plan.startrow, nextStartrow: reachedEnd ? null : startrow, lastPage, boundaryMatched, partial };
      }
      if (partial) ctx.partialListing = true;
    }
    if (!partial && total !== null && all.length < total) {
      throw new Error(`successfactors: ${host} stated ${total} jobs but only ${all.length} rows were read`);
    }

    const companyName = source.name.replace(/\s*\(SuccessFactors\)$/i, '').trim();
    const slug = host.replace(/\./g, '-');
    const nowIso = new Date().toISOString();
    const kept = all.filter((j) => !SF_DUMMY_TITLE.test(j.title));

    // One GET per posting for the body. Only postings the pipeline has never seen are fetched here;
    const budget = detailBudget(ctx, startedAt);
    const stats = emptyDetailStats();
    const descriptionById = new Map<string, string>();
    const descriptionFullById = new Map<string, string>();
    // New first, then rows we hold without a usable body, then refreshes (23 Dec 2026). A stored row without a body
    // used to be backlog for the backfill and never retried here, which is why the rows that most need a body were
    // the ones no run reached; it is now work for this pass when the budget has room.
    const ordered = orderDetailCandidates(kept, (j) => detailPriority(ctx?.knownJobs?.get(`${slug}-${j.id}`)));
    for (const j of ordered) {
      const known = ctx?.knownJobs?.get(`${slug}-${j.id}`);
      // A usable stored body is the only thing reuse can serve. A stub falls through to the budget check:
      // it used to be counted as backlog and skipped, which is why nothing ever reached those rows.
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
        const page = await politeFetchText(new URL(j.href, `https://${host}`).toString());
        const desc = cleanAndTruncateDescription(parseSfDetail(page || ''), DESCRIPTION_STORE_CHARS);
        const descFull = cleanDescriptionForExtraction(parseSfDetail(page || ''));
        if (desc) descriptionById.set(j.id, desc);
        noteDescriptionResult(ctx, `${slug}-${j.id}`, { text: desc });
        if (descFull) descriptionFullById.set(j.id, descFull);
      } catch {
        // A failed detail leaves the row without a body; the backfill picks it up. Never fails the board.
        noteDescriptionResult(ctx, `${slug}-${j.id}`, 'failed');
      }
    }
    logDetailPass(source.name, stats);

    return kept.map((j): NormalizedJob => {
      const location = cleanText(j.location || 'Unspecified');
      // The grade prefix comes off before anything reads the title, so the row, the seniority and the category all
      // agree on the name a reader sees.
      const title = stripSuccessFactorsGradePrefix(cleanText(j.title), 'successfactors');
      const remote = detectRemote(title, location);
      const url = new URL(j.href, `https://${host}`).toString();
      return {
        source: 'successfactors',
        source_type: 'ats',
        source_job_id: `${slug}-${j.id}`,
        title,
        company: companyName,
        company_slug: slug,
        location,
        country_code: detectCountryCode(location),
        remote,
        remote_scope: remote ? 'remote' : 'onsite',
        remote_eligibility: detectRemoteEligibility(location, remote),
        job_type: sourceEmploymentType(j.title, undefined),
        seniority: detectSeniority(title),
        description: descriptionById.get(j.id) ?? '',
        descriptionFull: descriptionFullById.get(j.id) ?? null,
        apply_url: url,
        source_url: url,
        salary_text: null,
        salary_min: null,
        salary_max: null,
        category: source.category || detectCategory(title, [j.department || '']),
        posted_at: parseSfDate(j.date),
        discovered_at: nowIso,
        last_seen_at: nowIso,
        verified: true,
        verified_at: nowIso,
        is_active: true,
      };
    });
  }
}
