import { observedEmploymentType } from '../utils/sourceEmploymentType';
import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchText } from '../utils/polite-fetch';
import { cleanText, detectRemote, workModelScope, detectCategory, detectSeniority, detectCountryCode, detectRemoteEligibility } from '../utils/sanitizer';

// Kula careers pages (https://careers.kula.ai/{slug}) are server-rendered: one card per job with title, location and
// "type • work mode" lines and a link /{slug}/{id}-{title-slug}. target = "{slug}". One GET per run. The /api/ and /portal paths
// that robots.txt disallows are never requested. Salary, date and description are not on the list page: left empty.
// A page with no job cards throws (changed page = failed board, never "0 jobs").
export const KULA_SLUG_RE = /^[a-z0-9][a-z0-9-]{1,60}$/;

export interface KulaCard { id: string; path: string; title: string; location: string; typeLine: string }

function decode(s: string): string {
  return s.replace(/<!--[\s\S]*?-->/g, '').replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#x27;|&#39;/g, "'").replace(/&nbsp;/g, ' ').replace(/\s+/g, ' ').trim();
}

export function parseKulaCards(html: string, slug: string): KulaCard[] {
  const out: KulaCard[] = [];
  const seen = new Set<string>();
  const hrefRe = new RegExp(`href="(/${slug}/(\\d+)-[a-z0-9-]+)"`, 'i');
  for (const block of html.split('class="chakra-card').slice(1)) {
    const link = hrefRe.exec(block);
    if (!link) continue;
    const ps = [...block.matchAll(/<p class="chakra-text[^"]*">([\s\S]*?)<\/p>/g)].map((m) => decode(m[1].replace(/<[^>]+>/g, '')));
    const title = ps[0];
    if (!title || seen.has(link[2])) continue;
    seen.add(link[2]);
    out.push({ id: link[2], path: link[1], title, location: ps[1] || '', typeLine: ps[2] || '' });
  }
  return out;
}

export class KulaAdapter implements SourceAdapter {
  readonly type = 'kula';

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const slug = source.target.trim().toLowerCase();
    if (!KULA_SLUG_RE.test(slug)) throw new Error('kula: target must be the company slug');
    const html = await politeFetchText(`https://careers.kula.ai/${slug}`);
    const cards = parseKulaCards(html || '', slug);
    if (ctx?.report) ctx.report.pages.push({ index: 0, status: 'ok', httpStatus: 200, jobsReturned: cards.length });
    if (cards.length === 0) throw new Error('kula: no job cards found on the page');

    const companyName = source.name.trim();
    const nowIso = new Date().toISOString();
    return cards.map((c) => {
      const title = cleanText(c.title);
      const location = cleanText(c.location || 'Unspecified');
      const remote = /remote/i.test(c.typeLine) || detectRemote(title, location);
      const url = `https://careers.kula.ai${c.path}`;
      return {
        source: 'kula',
        source_type: 'ats',
        source_job_id: `${slug}-${c.id}`,
        title,
        company: companyName,
        company_slug: slug,
        location,
        country_code: detectCountryCode(location),
        remote,
        remote_scope: workModelScope(remote, location, c.typeLine),
        remote_eligibility: detectRemoteEligibility(location, remote),
        job_type: observedEmploymentType(title, c.typeLine.split('•')[0]),
        seniority: detectSeniority(title),
        description: '',
        apply_url: url,
        source_url: url,
        salary_text: null,
        salary_min: null,
        salary_max: null,
        currency: 'USD',
        salary_period: 'yearly',
        category: source.category || detectCategory(title, []),
        posted_at: null as any,
        discovered_at: nowIso,
        last_seen_at: nowIso,
        verified: true,
        verified_at: nowIso,
        is_active: true,
      } as NormalizedJob;
    });
  }
}
