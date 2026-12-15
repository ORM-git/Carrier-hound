import type { NormalizedJob } from '../../types';
import { cleanText, detectRemote, detectJobType, detectCategory, detectSeniority, detectRemoteEligibility } from '../../utils/sanitizer';
import { jobId, squash, textOf } from './common';
import type { SiteAdapter } from './types';

/**
 * Capital Numbers (capitalnumbers.com/careers) - Tailwind table of openings, one row per role.
 *
 * Columns: Function (title in a <p>, department in the next <div>) | Years of Experience | Location | Mode of
 * Work | View Details (a link to /careers/<slug>). Location and work mode are stated per row, so remote comes
 * from the page rather than from the title, and the apply URL is the role's own page.
 */

const SITE = 'capitalnumbers';
const PAGE = 'https://www.capitalnumbers.com/careers';
const ROW_RE = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
const CELL_RE = /<td\b([^>]*)>([\s\S]*?)<\/td>/gi;

export function parseCapitalNumbers(html: string, pageUrl: string = PAGE): NormalizedJob[] {
  const table = /<table[\s\S]*?<\/table>/i.exec(html);
  if (!table) throw new Error('openings table not found');
  const nowIso = new Date().toISOString();
  const out: NormalizedJob[] = [];
  const seen = new Set<string>();
  let m: RegExpExecArray | null;
  ROW_RE.lastIndex = 0;
  while ((m = ROW_RE.exec(table[0])) !== null) {
    const cells: string[] = [];
    CELL_RE.lastIndex = 0;
    let c: RegExpExecArray | null;
    while ((c = CELL_RE.exec(m[1])) !== null) cells.push(c[2]);
    if (cells.length < 4) continue;
    const titleHtml = cells[0];
    const title = cleanText(squash(/<p\b[^>]*>([\s\S]*?)<\/p>/i.exec(titleHtml)?.[1] ?? textOf(titleHtml).split('\n')[0]));
    if (!title || title.length < 3) continue;
    const department = squash(textOf(/<div\b[^>]*>([\s\S]*?)<\/div>/i.exec(titleHtml)?.[1] ?? ''));
    const experience = squash(textOf(cells[1]));
    const location = squash(textOf(cells[2])) || 'Unspecified';
    const mode = squash(textOf(cells[3]));
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(cells[4] ?? m[1])?.[1] ?? null;
    const applyUrl = href ? new URL(href, pageUrl).toString() : pageUrl;
    if (seen.has(applyUrl.toLowerCase())) continue;
    seen.add(applyUrl.toLowerCase());
    const isRemote = /remote|hybrid|work from home|wfh/i.test(mode) || detectRemote(title, location);
    const lines: string[] = [];
    if (department) lines.push(`Function: ${department}`);
    if (experience) lines.push(`Experience: ${experience}`);
    if (mode) lines.push(`Mode of work: ${mode}`);
    out.push({
      source: SITE,
      source_type: 'direct',
      source_job_id: jobId(SITE, title.toLowerCase(), location.toLowerCase()),
      title,
      company: 'Capital Numbers',
      company_slug: 'capitalnumbers',
      location,
      country_code: null,
      remote: Boolean(isRemote),
      remote_scope: /hybrid/i.test(mode) ? 'hybrid' : isRemote ? 'remote' : 'onsite',
      remote_eligibility: detectRemoteEligibility(location, Boolean(isRemote)),
      job_type: detectJobType(title, ''),
      seniority: detectSeniority(title),
      description: lines.join('\n'),
      apply_url: applyUrl,
      source_url: pageUrl,
      salary_text: null,
      salary_min: null,
      salary_max: null,
      currency: 'INR',
      salary_period: 'yearly',
      category: detectCategory(title, [department]),
      posted_at: null,
      discovered_at: nowIso,
      last_seen_at: nowIso,
      verified: true,
      verified_at: nowIso,
      is_active: true,
    });
  }
  if (out.length === 0) throw new Error('openings table has no titled rows');
  return out;
}

export const capitalNumbersSite: SiteAdapter = {
  key: SITE,
  company: 'Capital Numbers',
  url: PAGE,
  fixture: 'capitalnumbers-careers.html',
  parse: parseCapitalNumbers,
};
