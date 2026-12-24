import { sourceEmploymentType } from '../utils/sourceEmploymentType';
import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchText } from '../utils/polite-fetch';
import { tenantAllows } from '../utils/tenant-robots';
import { DESCRIPTION_STORE_CHARS, cleanText, cleanAndTruncateDescription, cleanDescriptionForExtraction, detectRemote, detectCategory, detectSeniority, detectCountryCode, detectRemoteEligibility } from '../utils/sanitizer';

// Freshworks Freshteam careers portal. Public, unauthenticated, one GET per board:
//   GET https://{tenant}.freshteam.com/jobs
// The API (/api/v2/job_postings) answers invalid_credentials without an account, so the list is read from the page.
// The page carries one anchor per posting with the fields as data attributes - checked live on 10times 2026-12-13:
//   <a href="/jobs/{id}/{slug}" class="heading" data-portal-title="..." data-portal-location="Noida, India"
//      data-portal-job-type="2" data-portal-remote-location=false> ... <div class="job-title">T</div>
//      <div class="job-desc text">excerpt</div>
// DATES: the employer publishes none - no date in the list markup, none on the detail page, no schema.org JobPosting
// block, no relative "n days ago". So posted_at stays null, exactly as careerplug, embeddedjson, htmllist, icims and
// jazzhr do: a null posted_at means "the employer told us nothing", and discovered_at carries our first sighting
// (insert-only, because the digest treats it as new-job time). Putting our clock into posted_at would be rewritten on
// every ingest by buildJobUpdatePayload, so every row would read as freshly posted forever.
// Descriptions are the list excerpt, not the full posting: reading every detail page would be one request per job.
// SourceConfig.target = "{tenant}" (a ".freshteam.com" suffix is accepted).
export interface FreshteamCard {
  href: string;
  location: string;
  remote: boolean;
  title: string;
  excerpt: string;
}

const ANCHOR_RE = /<a\s+href="(\/jobs\/[^"]+)"([^>]*)>([\s\S]*?)<\/a>/g;

function attr(attrs: string, name: string): string {
  const m = new RegExp(`${name}="([^"]*)"`).exec(attrs);
  return m ? m[1] : '';
}

function decode(s: string): string {
  return s
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

export function parseFreshteamCards(html: string): FreshteamCard[] {
  const out: FreshteamCard[] = [];
  let m: RegExpExecArray | null;
  ANCHOR_RE.lastIndex = 0;
  while ((m = ANCHOR_RE.exec(html)) !== null) {
    const href = m[1];
    const attrs = m[2] || '';
    const inner = m[3] || '';
    const titleM = /<div class="job-title">([\s\S]*?)<\/div>/.exec(inner);
    const descM = /<div class="job-desc[^"]*">([\s\S]*?)<\/div>/.exec(inner);
    const title = decode(cleanText((titleM ? titleM[1] : '').replace(/<[^>]+>/g, ' ')));
    if (!title) continue;
    out.push({
      href,
      location: decode(attr(attrs, 'data-portal-location')).trim(),
      remote: /^true$/i.test(attr(attrs, 'data-portal-remote-location').trim()),
      title,
      excerpt: decode(cleanText((descM ? descM[1] : '').replace(/<[^>]+>/g, ' '))),
    });
  }
  return out;
}

export class FreshteamAdapter implements SourceAdapter {
  readonly type = 'freshteam';

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const tenant = (source.target || '').trim().toLowerCase().replace(/\.freshteam\.com$/, '');
    if (!/^[a-z0-9-]+$/.test(tenant)) {
      throw new Error('freshteam: target must be "{tenant}"');
    }
    const base = `https://${tenant}.freshteam.com`;
    const cards: FreshteamCard[] = [];
    // The list is paged; read every page the pager advertises, so a big board is not silently cut at page one.
    for (let page = 1; page <= 20; page++) {
      // Ask the tenant's own robots.txt rather than relying on the vendor apex failing open (freshteam.com has no A record).
      // The parser is conservative on purpose: it ignores Allow, so a tenant that writes `Allow: /jobs` before
      // `Disallow: /` is refused even though the longest match permits /jobs. 10times.freshteam.com is exactly that
      // case (verified 2026-12-13), which is why this adapter currently fetches no board at all. An Allow-aware
      // parser is the fix; until then this is a named coverage limitation, not a working adapter.
      if (!(await tenantAllows(`${tenant}.freshteam.com`, ['/jobs'], 1000))) {
        throw new Error(
          'freshteam: our robots check refuses /jobs for this tenant. The check ignores Allow lines, so a tenant that '
            + 'writes "Allow: /jobs" before "Disallow: /" is refused even though the longest match permits it '
            + '(scripts/utils/tenant-robots.ts, parseRobotsDisallows). This is our limitation, not the tenant refusing us.'
        );
      }
      const html = await politeFetchText(page === 1 ? `${base}/jobs` : `${base}/jobs?page=${page}`, { skipRobotsCheck: true });
      // A page that no longer carries the card markup is a failed board, never an empty one.
      if (!html.includes('data-portal-title')) {
        if (page === 1) throw new Error('freshteam: page does not carry the job card markup (structure changed)');
        break;
      }
      const pageCards = parseFreshteamCards(html);
      cards.push(...pageCards);
      if (ctx?.report) {
        ctx.report.pages.push({ index: page - 1, status: 'ok', httpStatus: 200, jobsReturned: pageCards.length });
      }
      if (!new RegExp(`href="[^"]*[?&]page=${page + 1}(&|")`).test(html)) break;
    }

    const companyName = source.name.replace(/\s*\(freshteam\)$/i, '').trim();
    const nowIso = new Date().toISOString();
    const seen = new Set<string>();
    const out: NormalizedJob[] = [];
    for (const c of cards) {
      const idMatch = /^\/jobs\/([^/]+)/.exec(c.href);
      const id = idMatch ? idMatch[1] : c.href;
      if (seen.has(id)) continue;
      seen.add(id);
      const url = `${base}${c.href}`;
      const location = c.location || 'Unspecified';
      const remote = c.remote || detectRemote(c.title, location);
      out.push({
        source: 'freshteam',
        source_type: 'ats',
        source_job_id: `${tenant}-${id}`,
        title: c.title,
        company: companyName,
        company_slug: tenant,
        location,
        country_code: detectCountryCode(location),
        remote,
        remote_scope: remote ? 'remote' : 'onsite',
        remote_eligibility: detectRemoteEligibility(location, remote),
        job_type: sourceEmploymentType(c.title, undefined),
        seniority: detectSeniority(c.title),
        description: cleanAndTruncateDescription(c.excerpt, DESCRIPTION_STORE_CHARS),
        descriptionFull: cleanDescriptionForExtraction(c.excerpt),
        apply_url: url,
        source_url: url,
        salary_text: null,
        salary_min: null,
        salary_max: null,
        currency: null as any,
        salary_period: null as any,
        category: source.category || detectCategory(c.title, []),
        // The employer publishes no date; null says so. discovered_at below carries our first sighting.
        posted_at: null as any,
        discovered_at: nowIso,
        last_seen_at: nowIso,
        verified: true,
        verified_at: nowIso,
        is_active: true,
      });
    }
    return out;
  }
}
