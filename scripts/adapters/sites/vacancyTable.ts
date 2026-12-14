import type { NormalizedJob } from '../../types';
import { cleanText, detectRemote, detectJobType, detectCategory, detectSeniority, detectRemoteEligibility } from '../../utils/sanitizer';
import { jobId, parsePostedDate, squash, textOf } from './common';
import type { SiteAdapter } from './types';

/**
 * The `vacancy_table` family: a WordPress careers plugin that renders every opening as one row of
 * <table class="vacancy_table"> with fixed columns - Job Posting Title (a link to the role's own page) |
 * Location | Department | Date. AscentHR and Magi run the same plugin, so one parser serves both and each
 * site is still its own source: the class family is the parser's contract, the site key is what fails.
 *
 * Everything a row states is kept: location per row, the department, and the plugin's own posting date as
 * posted_at. Nothing else is derived - no salary, and a row without a date keeps posted_at null rather than
 * being stamped with today.
 */

const ROW_RE = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
const CELL_RE = /<td\b([^>]*)>([\s\S]*?)<\/td>/gi;

export interface VacancyTableSiteOptions {
  key: string;
  company: string;
  companySlug: string;
  url: string;
  fixture: string;
  /** Fallback currency for rows: the plugin never states one. */
  currency?: string;
}

export function parseVacancyTable(html: string, pageUrl: string, opts: VacancyTableSiteOptions): NormalizedJob[] {
  const table = /<table[^>]*class="[^"]*\bvacancy_table\b[^"]*"[\s\S]*?<\/table>/i.exec(html);
  if (!table) throw new Error('vacancy_table not found');
  const nowIso = new Date().toISOString();
  const out: NormalizedJob[] = [];
  const seen = new Set<string>();
  let m: RegExpExecArray | null;
  ROW_RE.lastIndex = 0;
  while ((m = ROW_RE.exec(table[0])) !== null) {
    const cells: { cls: string; html: string }[] = [];
    CELL_RE.lastIndex = 0;
    let c: RegExpExecArray | null;
    while ((c = CELL_RE.exec(m[1])) !== null) cells.push({ cls: c[1] || '', html: c[2] });
    if (cells.length < 3) continue;
    const first = cells[0].html;
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(first)?.[1] ?? null;
    const title = cleanText(squash(textOf(first)));
    if (!title || title.length < 3) continue;
    const location = cells[1] ? squash(textOf(cells[1].html)) : '';
    const department = cells[2] ? squash(textOf(cells[2].html)) : '';
    const dateText = cells[3] ? squash(textOf(cells[3].html)) : '';
    const applyUrl = href ? new URL(href, pageUrl).toString() : pageUrl;
    if (seen.has(applyUrl.toLowerCase())) continue;
    seen.add(applyUrl.toLowerCase());
    const loc = location || 'Unspecified';
    const remote = detectRemote(title, loc);
    out.push({
      source: opts.key,
      source_type: 'direct',
      source_job_id: jobId(opts.key, title.toLowerCase(), loc.toLowerCase()),
      title,
      company: opts.company,
      company_slug: opts.companySlug,
      location: loc,
      country_code: null,
      remote,
      remote_scope: remote ? 'remote' : 'onsite',
      remote_eligibility: detectRemoteEligibility(loc, remote),
      job_type: detectJobType(title, ''),
      seniority: detectSeniority(title),
      description: department ? `Department: ${department}` : '',
      apply_url: applyUrl,
      source_url: pageUrl,
      salary_text: null,
      salary_min: null,
      salary_max: null,
      currency: opts.currency || 'INR',
      salary_period: 'yearly',
      category: detectCategory(title, [department]),
      posted_at: parsePostedDate(dateText),
      discovered_at: nowIso,
      last_seen_at: nowIso,
      verified: true,
      verified_at: nowIso,
      is_active: true,
    });
  }
  if (out.length === 0) throw new Error('vacancy_table has no titled rows');
  return out;
}

/** One site on the shared family parser. Adding the next `vacancy_table` employer is this call plus a registry line. */
export function vacancyTableSite(opts: VacancyTableSiteOptions): SiteAdapter {
  return {
    key: opts.key,
    company: opts.company,
    url: opts.url,
    fixture: opts.fixture,
    parse: (html, pageUrl) => parseVacancyTable(html, pageUrl ?? opts.url, opts),
  };
}
