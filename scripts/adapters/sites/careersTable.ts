import type { NormalizedJob } from '../../types';
import { cleanText, detectRemote, detectJobType, detectCategory, detectSeniority, detectRemoteEligibility, normalizeDate } from '../../utils/sanitizer';
import { jobId, squash, textOf } from './common';
import type { SiteAdapter } from './types';

/**
 * The `careers-table` family: a plain HTML table of openings, one row per role, with the column meaning read
 * from the table's own header row rather than assumed by position. Four employers in this lane publish this
 * shape with four different column orders:
 *
 *   FlexTrade  Open Opportunities | Location | Apply Link      (rows are <th scope="row">)
 *   Deque      Position | Department | Location                (plus a hidden mobile duplicate cell)
 *   Adscrey    Role | Job Description | Experience | Department | Location | Openings | Apply
 *   Egearz     Position | Education | Location | Experience Required | Apply Now
 *
 * So the header decides: title, location, department, experience and date columns are matched by name and a
 * column nobody recognises is ignored. A table whose header no longer names a title column throws instead of
 * guessing column 0.
 *
 * What a row states is kept, nothing else: location and department per row, experience text in the
 * description, and the row's own date as posted_at when the table has one. No salary is invented, and a row
 * with no href (an on-page apply modal) keeps the careers page as its apply URL.
 */

const TITLE_COL = /^(role|roles|position|positions|job title|title|open opportunities|openings?|vacanc(y|ies))\b/i;
const LOCATION_COL = /location|city|place/i;
const DEPARTMENT_COL = /department|team|function|category/i;
const EXPERIENCE_COL = /experience|years|exp\b/i;
const EDUCATION_COL = /education|qualification/i;
const DATE_COL = /date|posted|published/i;
const APPLY_HREF_RE = /(btn-apply|link-view|apply|view-job|job-link)/i;

export interface CareersTableSiteOptions {
  key: string;
  company: string;
  companySlug: string;
  url: string;
  fixture: string;
  currency?: string;
}

interface Cell {
  cls: string;
  html: string;
}

function cellsOf(rowHtml: string): Cell[] {
  const out: Cell[] = [];
  const re = /<(td|th)\b([^>]*)>([\s\S]*?)<\/\1>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(rowHtml)) !== null) {
    const attrs = m[2] || '';
    const cls = (/\bclass\s*=\s*["']([^"']*)["']/i.exec(attrs)?.[1] ?? '').toLowerCase();
    // A responsive table repeats the row for small screens; the duplicate is display:none at desktop width
    // and carries the same data, so it would double every posting.
    if (/\bmd:hidden\b|\bsm:hidden\b|\bhidden-xs\b/.test(cls)) continue;
    out.push({ cls, html: m[3] });
  }
  return out;
}

function headerIndex(headerTexts: string[], re: RegExp): number {
  return headerTexts.findIndex((h) => re.test(h));
}

function firstHref(html: string): string | null {
  const m = /<a\b[^>]*\bhref\s*=\s*["']([^"']+)["']/i.exec(html);
  if (!m) return null;
  const href = m[1].trim();
  if (/^(#|javascript:|mailto:|tel:)/i.test(href)) return null;
  return href;
}

function applyHref(rowHtml: string): string | null {
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(rowHtml)) !== null) {
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(m[1])?.[1]?.trim();
    if (!href || /^(#|javascript:|mailto:|tel:)/i.test(href)) continue;
    const cls = /\bclass\s*=\s*["']([^"']*)["']/i.exec(m[1])?.[1] ?? '';
    if (APPLY_HREF_RE.test(cls)) return href;
  }
  return null;
}

export function parseCareersTable(html: string, pageUrl: string, opts: CareersTableSiteOptions): NormalizedJob[] {
  const tableRe = /<table\b[^>]*class\s*=\s*["'][^"']*\b(careers-table|careers-list__sections|career-table)\b[^"']*["'][\s\S]*?<\/table>/gi;
  const tables = [...html.matchAll(tableRe)].map((m) => m[0]);
  if (tables.length === 0) throw new Error('careers-table not found');
  const nowIso = new Date().toISOString();
  const out: NormalizedJob[] = [];
  const seen = new Set<string>();
  let headerSeen = false;
  for (const table of tables) {
    const head = /<thead\b[\s\S]*?<\/thead>/i.exec(table)?.[0] ?? '';
    const headerTexts = [...head.matchAll(/<th\b[^>]*>([\s\S]*?)<\/th>/gi)].map((m) => squash(textOf(m[1])));
    const titleCol = headerIndex(headerTexts, TITLE_COL);
    // A page may split its board across several tables, one per department. A table without its own header
    // inherits nothing: it is skipped rather than read with the wrong column map.
    if (titleCol < 0) continue;
    headerSeen = true;
    const locCol = headerIndex(headerTexts, LOCATION_COL);
    const deptCol = headerIndex(headerTexts, DEPARTMENT_COL);
    const expCol = headerIndex(headerTexts, EXPERIENCE_COL);
    const eduCol = headerIndex(headerTexts, EDUCATION_COL);
    const dateCol = headerIndex(headerTexts, DATE_COL);
    const caption = squash(textOf(/<caption\b[^>]*>([\s\S]*?)<\/caption>/i.exec(table)?.[1] ?? ''));
    const body = /<tbody\b[\s\S]*?<\/tbody>/i.exec(table)?.[0] ?? table;
    const rowRe = /<tr\b[^>]*>([\s\S]*?)<\/tr>/gi;
    let m: RegExpExecArray | null;
    while ((m = rowRe.exec(body)) !== null) {
      const cells = cellsOf(m[1]);
      if (cells.length <= titleCol) continue;
      const titleCell = cells[titleCol];
      const anchor = /<a\b[^>]*>([\s\S]*?)<\/a>/i.exec(titleCell.html)?.[1];
      // A card-style row wraps the title and a department tag in separate spans inside one anchor; the title is
      // the first segment, and taking the whole anchor would paste the department onto every title.
      const firstSpan = anchor ? /<span\b[^>]*>([\s\S]*?)<\/span>/i.exec(anchor)?.[1] : null;
      const roleTitle = /class\s*=\s*["'][^"']*\brole-title\b[^"']*["'][^>]*>([\s\S]*?)<\/span>/i.exec(titleCell.html)?.[1]
        ?? firstSpan
        ?? anchor
        ?? titleCell.html;
      const title = cleanText(squash(textOf(roleTitle)));
      if (!title || title.length < 3 || title.length > 120) continue;
      if (headerTexts.some((h) => h.toLowerCase() === title.toLowerCase())) continue;
      const cellText = (i: number) => (i >= 0 && cells[i] ? squash(textOf(cells[i].html)) : '');
      const location = cellText(locCol) || 'Unspecified';
      const department = cellText(deptCol) || caption;
      const experience = cellText(expCol);
      const education = cellText(eduCol);
      const dateText = cellText(dateCol);
      const href = firstHref(titleCell.html) ?? applyHref(m[1]);
      const applyUrl = href ? new URL(href, pageUrl).toString() : pageUrl;
      const sourceJobId = jobId(opts.key, title.toLowerCase(), location.toLowerCase());
      // Dedupe on the row's identity, not on the URL: a table whose apply link is an on-page modal has no
      // per-role URL, so every row shares the page URL and URL dedupe would keep only the first one.
      if (seen.has(sourceJobId)) continue;
      seen.add(sourceJobId);
      const remote = detectRemote(title, location);
      const lines: string[] = [];
      if (department) lines.push(`Department: ${department}`);
      if (experience) lines.push(`Experience: ${experience}`);
      if (education) lines.push(`Education: ${education}`);
      const posted = dateText ? normalizeDate(dateText) : null;
      out.push({
        source: opts.key,
        source_type: 'direct',
        source_job_id: sourceJobId,
        title,
        company: opts.company,
        company_slug: opts.companySlug,
        location,
        country_code: null,
        remote,
        remote_scope: remote ? 'remote' : 'onsite',
        remote_eligibility: detectRemoteEligibility(location, remote),
        job_type: detectJobType(title, ''),
        seniority: detectSeniority(title),
        description: lines.join('\n'),
        apply_url: applyUrl,
        source_url: pageUrl,
        salary_text: null,
        salary_min: null,
        salary_max: null,
        currency: opts.currency || 'INR',
        salary_period: 'yearly',
        category: detectCategory(title, [department]),
        posted_at: posted && Date.parse(posted) <= Date.now() ? posted : null,
        discovered_at: nowIso,
        last_seen_at: nowIso,
        verified: true,
        verified_at: nowIso,
        is_active: true,
      });
    }
  }
  if (!headerSeen) throw new Error('careers-table header names no title column');
  if (out.length === 0) throw new Error('careers-table has no titled rows');
  return out;
}

/** One employer on the shared family parser: a key, a page, a fixture. */
export function careersTableSite(opts: CareersTableSiteOptions): SiteAdapter {
  return {
    key: opts.key,
    company: opts.company,
    url: opts.url,
    fixture: opts.fixture,
    parse: (html, pageUrl) => parseCareersTable(html, pageUrl ?? opts.url, opts),
  };
}
