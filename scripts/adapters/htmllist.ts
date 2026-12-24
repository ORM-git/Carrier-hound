import { createHash } from 'crypto';
import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchText } from '../utils/polite-fetch';
import { cleanText, detectRemote, workModelScope, detectCategory, detectSeniority, detectRemoteEligibility } from '../utils/sanitizer';
import { sourceEmploymentType } from '../utils/sourceEmploymentType';

// Plain HTML job list on an employer's own careers page: one anchor per job, same host. target = "host/path" (no scheme,
// no query). One GET per run. Only the title and the job link are read; location, salary, date and description are never
// invented (location is "Unspecified"). A page with fewer than 3 job links throws, so a changed page is a failed board.
export const HTMLLIST_TARGET_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/[A-Za-z0-9._~%-]+)*\/?$/;

const NAV_RE = /^(home|about( us)?|contact( us)?|careers?|jobs?|apply( now| here)?|learn more|read more|view( all)? (jobs|openings|positions|roles?)|see all|login|sign ?in|blog|privacy|terms|team|culture|benefits|back|next|previous|open (positions|roles)|current openings|join us|more|details|view details?|view job|know more)$/i;
const JOBPATH_RE = /(job|career|position|opening|vacanc|opportunit|requisition|role|apply|recruit|hiring)/i;
const TITLE_RE = /(engineer|developer|manager|analyst|designer|executive|intern|lead|director|officer|specialist|associate|consultant|architect|scientist|head|sales|marketing|support|administrator|coordinator|assistant|recruiter|writer|tester|qa|devops|product|data|hr|accountant|technician|trainee|representative|founding|staff|partner|researcher|operator|programmer|advisor|strategist|producer|editor|counsel|controller|supervisor)/i;
// Call-to-action and tag debris that some pages glue onto the anchor text.
// Guards against text that looks like jobs but is not: department/nav headings, ad copy, level labels, repeated text.
const DEPT_RE = /^(product management|data science|customer success|customer support|human resources|business development( (&|and) sales)?|software engineering|solutions by role|sales (&|and) marketing|engineering (&|and) product|research (&|and) development|talent acquisition|people (&|and) culture|growth marketing|account management|information technology|quality assurance|project management|content marketing)$/i;
const AD_RE = /\$\s?\d|\/\s?(hr|hour)\b|per hour|earn up to/i;
const LEVEL_LABEL_RE = /\s·\s.*\b(L\d|mid-?level|senior-?level|junior-?level|entry-?level)\b/i;
function repeatedText(t: string): boolean {
  const w = t.split(' ');
  return w.length >= 4 && w.length % 2 === 0 && w.slice(0, w.length / 2).join(' ').toLowerCase() === w.slice(w.length / 2).join(' ').toLowerCase();
}
const CTA_RE = /\s*(view role|view job|view details?|more details?|apply now|apply|learn more|read more|know more)\s*(→|›|»|>)?\s*$/i;

function decodeEntities(s: string): string {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&middot;/g, '·').replace(/&ndash;/g, '–').replace(/&mdash;/g, '—').replace(/&rsquo;|&lsquo;/g, "'").replace(/&ldquo;|&rdquo;/g, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)));
}

export interface HtmlListItem { title: string; url: string }

export function cleanTitle(raw: string): string {
  // The first text segment of the anchor is the title; later segments are location/team/CTA tags and are dropped.
  const segs = raw.split('\n').map((s) => decodeEntities(s).replace(/\s+/g, ' ').trim()).filter(Boolean);
  let t = segs[0] || '';
  t = t.replace(/^[\p{Extended_Pictographic}\p{S}+•·\-–\s]+/u, '').replace(CTA_RE, '').trim();
  t = t.replace(/^view\s+(.+?)\s+(role|job|position)$/i, '$1').trim();
  return t;
}

export function extractHtmlList(html: string, pageUrl: string): HtmlListItem[] {
  const pageHost = new URL(pageUrl).hostname.toLowerCase().replace(/^www\./, '');
  // Everything after a "Closed jobs/positions" heading is not open: cut it off.
  const closedAt = html.search(/closed\s+(jobs|positions|roles|openings)/i);
  const body = (closedAt > 0 ? html.slice(0, closedAt) : html).slice(0, 600000).replace(/<(script|style|nav|footer|header)\b[\s\S]*?<\/\1>/gi, ' ');
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  const byUrl = new Map<string, string>();
  const seen = new Set<string>();
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(m[1])?.[1];
    if (!href || /^(#|mailto:|tel:|javascript:)/i.test(href)) continue;
    const text = m[2].replace(/<(br|\/p|\/div|\/span|\/h\d|\/li)\b[^>]*>/gi, '\n').replace(/<[^>]+>/g, '\n');
    const title = cleanTitle(text);
    if (!title || NAV_RE.test(title) || title.length > 120) continue;
    const words = title.split(' ').length;
    if (words < 2) continue;
    if (DEPT_RE.test(title) || AD_RE.test(title) || LEVEL_LABEL_RE.test(title) || repeatedText(title)) continue;
    if (words > 14 || !TITLE_RE.test(title) || /\.(pdf|docx?|xlsx?|png|jpe?g)$/i.test(title) || /\bjobs?$/i.test(title) || /resume|completion letter/i.test(title)) continue;
    let u: URL;
    try { u = new URL(decodeEntities(href), pageUrl); } catch { continue; }
    if (!/^https?:$/.test(u.protocol) || u.hostname.toLowerCase().replace(/^www\./, '') !== pageHost) continue;
    u.hash = '';
    if (!JOBPATH_RE.test(u.pathname) || u.pathname.replace(/\/$/, '') === new URL(pageUrl).pathname.replace(/\/$/, '')) continue;
    const key = `${u.origin}${u.pathname.replace(/\/$/, '')}${u.search}`;
    if (!seen.has(key)) { seen.add(key); byUrl.set(u.toString(), title); }
  }
  // Real job lists share one URL directory (/careers/<slug>) or one script (?job=<id>); links scattered over a site are nav.
  const dirOf = (url: string) => { const u = new URL(url); return u.pathname.replace(/\/[^/]*\/?$/, '') + (u.search ? '?' : ''); };
  const groups = new Map<string, [string, string][]>();
  for (const [url, title] of byUrl) {
    const k = dirOf(url);
    if (!groups.has(k)) groups.set(k, []);
    groups.get(k)!.push([url, title]);
  }
  let best: [string, string][] = [];
  for (const g of groups.values()) if (g.length > best.length) best = g;
  const titles = new Set<string>();
  const out: HtmlListItem[] = [];
  for (const [url, title] of best) {
    const tk = title.toLowerCase();
    if (titles.has(tk)) continue; // same title twice on one page is more likely a nav duplicate than two jobs
    titles.add(tk);
    out.push({ url, title });
  }
  return out;
}

export class HtmlListAdapter implements SourceAdapter {
  readonly type = 'htmllist';

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const target = source.target.trim().toLowerCase();
    if (!HTMLLIST_TARGET_RE.test(target) || target.includes('..')) throw new Error('htmllist: bad target');
    const pageUrl = `https://${target}`;
    const pageHost = target.split('/')[0];
    const html = await politeFetchText(pageUrl);
    if (!html || !/<a\b/i.test(html)) throw new Error('htmllist: response is not an HTML page');
    const items = extractHtmlList(html, pageUrl);
    if (ctx?.report) ctx.report.pages.push({ index: 0, status: 'ok', httpStatus: 200, jobsReturned: items.length });
    if (items.length < 3) throw new Error('htmllist: fewer than 3 job links found on the page');

    const companyName = source.name.trim();
    const nowIso = new Date().toISOString();
    const slug = pageHost.replace(/[^a-z0-9]+/g, '-');
    const out: NormalizedJob[] = [];
    for (const it of items) {
      const title = cleanText(it.title);
      const location = 'Unspecified';
      const remote = detectRemote(title, location);
      const jobId = createHash('sha1').update(`${pageHost}|${it.url}`).digest('hex').slice(0, 16);
      out.push({
        source: 'htmllist',
        source_type: 'direct',
        source_job_id: `${slug}-${jobId}`,
        title,
        company: companyName,
        company_slug: slug,
        location,
        country_code: null as any,
        remote,
        remote_scope: workModelScope(remote, location),
        remote_eligibility: detectRemoteEligibility(location, remote),
        job_type: sourceEmploymentType(title, undefined),
        seniority: detectSeniority(title),
        description: '',
        apply_url: it.url,
        source_url: it.url,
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
      });
    }
    return out;
  }
}
