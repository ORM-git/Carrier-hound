import { sourceEmploymentType } from '../utils/sourceEmploymentType';
import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchText } from '../utils/polite-fetch';
import { tenantAllows } from '../utils/tenant-robots';
import { cleanText, cleanAndTruncateDescription, detectRemote, workModelScope, detectCategory, detectSeniority, detectCountryCode, detectRemoteEligibility } from '../utils/sanitizer';

// Recruiterbox public job widget. One GET per board, no account needed:
//   GET https://{tenant}.recruiterbox.com/widget/jobs
// The page lists one item per posting - checked live on eclypsium 2026-12-13 07:18 IST:
//   <div class="recruiterbox_all_jobs_job_item">
//     <a href="/widget/jobs/{id}?referer=website_widget">
//       <div class="recruiterbox_all_jobs_job_item_name">Staff Engineer</div>
//       <div class="recruiterbox_all_jobs_job_item_info">
//         <span class="..._header">Location:</span>
//         <span class="..._value">Córdoba , Córdoba , Argentina</span>
// DATES: the employer publishes none - the list carries no date and the job detail page carries none either. So
// posted_at stays null (the convention careerplug, embeddedjson, htmllist, icims and jazzhr already use) and
// discovered_at carries our first sighting, insert-only. Writing our clock into posted_at would be rewritten on every
// ingest by buildJobUpdatePayload, so the row would look freshly posted forever.
// Descriptions are not read: the widget list has no description and every detail page would be one request per job.
// SourceConfig.target = "{tenant}" (a ".recruiterbox.com" suffix is accepted).
export interface RecruiterboxCard {
  href: string;
  title: string;
  location: string;
}

const ITEM_RE = /<div class="recruiterbox_all_jobs_job_item[^"]*">([\s\S]*?)<\/a>\s*<\/div>/g;

function decode(s: string): string {
  return s
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)));
}

export function parseRecruiterboxCards(html: string): RecruiterboxCard[] {
  const out: RecruiterboxCard[] = [];
  let m: RegExpExecArray | null;
  ITEM_RE.lastIndex = 0;
  while ((m = ITEM_RE.exec(html)) !== null) {
    const inner = m[1] || '';
    const hrefM = /href="([^"]+)"/.exec(inner);
    const titleM = /class="recruiterbox_all_jobs_job_item_name">([\s\S]*?)<\/div>/.exec(inner);
    const locM = /class="recruiterbox_all_jobs_job_item_info_value">([\s\S]*?)<\/span>/.exec(inner);
    const title = decode(cleanText((titleM ? titleM[1] : '').replace(/<[^>]+>/g, ' ')));
    if (!hrefM || !title) continue;
    out.push({
      href: hrefM[1],
      title,
      location: decode(cleanText((locM ? locM[1] : '').replace(/<[^>]+>/g, ' '))).replace(/\s*,\s*/g, ', ').trim(),
    });
  }
  return out;
}

export class RecruiterboxAdapter implements SourceAdapter {
  readonly type = 'recruiterbox';

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const tenant = (source.target || '').trim().toLowerCase().replace(/\.recruiterbox\.com$/, '');
    if (!/^[a-z0-9-]+$/.test(tenant)) {
      throw new Error('recruiterbox: target must be "{tenant}"');
    }
    const base = `https://${tenant}.recruiterbox.com`;
    // The vendor apex answers `Disallow: /`; the tenant's own host is the authority for its own pages.
    if (!(await tenantAllows(`${tenant}.recruiterbox.com`, ['/widget/jobs'], 1000))) {
      throw new Error('recruiterbox: the tenant robots.txt disallows /widget/jobs');
    }
    const html = await politeFetchText(`${base}/widget/jobs`, { skipRobotsCheck: true });
    if (!html.includes('recruiterbox_all_jobs_job_item')) {
      throw new Error('recruiterbox: page does not carry the job widget markup (structure changed)');
    }
    const cards = parseRecruiterboxCards(html);
    if (ctx?.report) ctx.report.pages.push({ index: 0, status: 'ok', httpStatus: 200, jobsReturned: cards.length });

    const companyName = source.name.replace(/\s*\(recruiterbox\)$/i, '').trim();
    const nowIso = new Date().toISOString();
    const seen = new Set<string>();
    const out: NormalizedJob[] = [];
    for (const c of cards) {
      const idM = /\/widget\/jobs\/(\d+)/.exec(c.href);
      const id = idM ? idM[1] : c.href;
      if (seen.has(id)) continue;
      seen.add(id);
      const url = c.href.startsWith('http') ? c.href : `${base}${c.href}`;
      const location = c.location || 'Unspecified';
      const remote = detectRemote(c.title, location);
      out.push({
        source: 'recruiterbox',
        source_type: 'ats',
        source_job_id: `${tenant}-${id}`,
        title: c.title,
        company: companyName,
        company_slug: tenant,
        location,
        country_code: detectCountryCode(location),
        remote,
        remote_scope: workModelScope(remote, location),
        remote_eligibility: detectRemoteEligibility(location, remote),
        job_type: sourceEmploymentType(c.title, undefined),
        seniority: detectSeniority(c.title),
        description: '',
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
