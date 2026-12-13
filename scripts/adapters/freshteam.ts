import { sourceEmploymentType } from '../utils/sourceEmploymentType';
import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchText } from '../utils/polite-fetch';
import { cleanText, cleanAndTruncateDescription, detectRemote, detectCategory, detectSeniority, detectCountryCode, detectRemoteEligibility } from '../utils/sanitizer';

// Freshworks Freshteam careers portal. Public, unauthenticated, one GET per board:
//   GET https://{tenant}.freshteam.com/jobs
// The API (/api/v2/job_postings) answers invalid_credentials without an account, so the list is read from the page.
// The page carries one anchor per posting with the fields as data attributes - checked live on 10times 2026-12-13:
//   <a href="/jobs/{id}/{slug}" class="heading" data-portal-title="..." data-portal-location="Noida, India"
//      data-portal-job-type="2" data-portal-remote-location=false> ... <div class="job-title">T</div>
//      <div class="job-desc text">excerpt</div>
// DATES: the employer does not publish one. There is no date in the list markup and none on the detail page - no ISO
// date, no relative "n days ago", no schema.org JobPosting block. So posted_at is set to OUR first sighting
// (discovered_at), never to an invented employer date, and the commit says so. Ordering downstream stays honest:
// the date is true, it is never in the future, and it ages the row from the moment we could have known about it.
// A separate marker column would need DDL the owner runs; until then the adapter header and the commit are the record.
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
      const html = await politeFetchText(page === 1 ? `${base}/jobs` : `${base}/jobs?page=${page}`);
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
        description: cleanAndTruncateDescription(c.excerpt, 4000),
        apply_url: url,
        source_url: url,
        salary_text: null,
        salary_min: null,
        salary_max: null,
        currency: null as any,
        salary_period: null as any,
        category: source.category || detectCategory(c.title, []),
        // Employer publishes no date: this is our first sighting, not theirs. See the header note.
        posted_at: nowIso,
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
