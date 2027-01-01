import { createHash } from 'crypto';
import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchText } from '../utils/polite-fetch';
import { decodeEntitiesDeep } from '../utils/xml-entities';
import { cleanText, cleanAndTruncateDescription, cleanDescriptionForExtraction, DESCRIPTION_STORE_CHARS, detectRemote, detectCategory, detectSeniority, detectCountryCode, detectRemoteEligibility } from '../utils/sanitizer';
import { sourceEmploymentType } from '../utils/sourceEmploymentType';

// An employer's own careers page loads its job list from a plain JSON endpoint (seen when the page was rendered once offline).
// target = "pagehost/pagepath|apihost/apipath?query". The page is the apply link when an item has no own-domain link.
// The API host must share the page's registered domain, so this only ever reads the employer's own hosts.
// One GET per run. Fewer than 3 usable items throws, so a changed endpoint is a failed board, never "0 jobs".
//
// The body (23 Dec 2026): these endpoints answer with the posting text in the same object as the title - a "description"
// string or a "responsibilities"/"job_description" array - and the adapter wrote `description: ''` regardless, so the body
// was read into memory and dropped. The keys below are read only from the item's own object; a missing one stays empty.
export const JSONAPI_TARGET_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/[A-Za-z0-9._~%-]+)*\/?\|[a-z0-9-]+(\.[a-z0-9-]+)+(\/[A-Za-z0-9._~%-]+)*\/?(\?[A-Za-z0-9=&_.%-]{1,200})?$/;
const TITLE_KEYS = ['title', 'jobTitle', 'job_title', 'position', 'designation', 'name'];
const ID_KEYS = ['id', '_id', 'jobId', 'job_id', 'slug', 'uuid', 'code'];
const URL_KEYS = ['url', 'absolute_url', 'apply_url', 'applyUrl', 'link', 'href'];
const DESC_KEYS = ['description', 'job_description', 'jobDescription', 'jobDescriptionHtml', 'descriptionHtml', 'about', 'summary', 'jobSummary', 'overview', 'details', 'roleDescription', 'responsibilities'];

export function registrable(host: string): string {
  const p = host.toLowerCase().split('.');
  if (p.length >= 3 && /^(co|com|org|net|gov|ac)$/.test(p[p.length - 2]) && p[p.length - 1].length === 2) return p.slice(-3).join('.');
  return p.slice(-2).join('.');
}

function str(v: any): string {
  if (typeof v === 'string') return v.trim();
  if (typeof v === 'number') return String(v);
  return '';
}
function pick(o: any, keys: string[]): string {
  for (const k of keys) { const s = str(o?.[k]); if (s) return s; }
  return '';
}
function location(o: any): string {
  const l = o?.location ?? o?.locations;
  if (typeof l === 'string' && l.trim()) return l.trim();
  if (Array.isArray(l)) { const s = l.map((x) => (typeof x === 'string' ? x : str(x?.name))).filter(Boolean).join('; '); if (s) return s; }
  return [o?.city, o?.state, o?.country].map(str).filter(Boolean).join(', ');
}

function* arrays(o: any, depth = 0): Generator<any[]> {
  if (depth > 4) return;
  if (Array.isArray(o)) {
    if (o.length >= 3 && o.slice(0, 3).every((x) => x && typeof x === 'object' && !Array.isArray(x))) yield o;
    for (const x of o.slice(0, 50)) yield* arrays(x, depth + 1);
  } else if (o && typeof o === 'object') {
    for (const v of Object.values(o)) yield* arrays(v, depth + 1);
  }
}

export interface ApiItem { id: string; title: string; location: string; url: string; description: string }

// The body as the endpoint carries it: a string, or an array of strings joined as paragraphs. `pick` takes the first
// non-empty string and is right for titles; a posting body made of several parts needs all of them.
function pickDesc(o: any, keys: string[]): string {
  for (const k of keys) {
    const v = o?.[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (Array.isArray(v)) {
      const parts = v.filter((x) => typeof x === 'string' && x.trim()).map((x) => String(x).trim());
      if (parts.length) return parts.join('\n\n');
    }
  }
  return '';
}

export function extractApiJobs(json: unknown, pageUrl: string): ApiItem[] {
  const pageReg = registrable(new URL(pageUrl).hostname);
  let best: ApiItem[] = [];
  for (const arr of arrays(json)) {
    const items: ApiItem[] = [];
    const seen = new Set<string>();
    for (const o of arr) {
      const title = pick(o, TITLE_KEYS);
      if (!title || title.length > 140 || /^\s*</.test(title)) continue;
      const id = pick(o, ID_KEYS) || title;
      if (seen.has(id)) continue;
      seen.add(id);
      let url = pageUrl;
      const u = pick(o, URL_KEYS);
      if (u) {
        try {
          const p = new URL(u, pageUrl);
          if (/^https?:$/.test(p.protocol) && registrable(p.hostname) === pageReg) url = p.toString();
        } catch { /* keep the page */ }
      }
      items.push({ id, title, location: location(o), url, description: pickDesc(o, DESC_KEYS) });
    }
    if (items.length > best.length) best = items;
  }
  return best;
}

export class JsonApiAdapter implements SourceAdapter {
  readonly type = 'jsonapi';

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const target = source.target.trim().toLowerCase();
    if (!JSONAPI_TARGET_RE.test(target) || target.includes('..')) throw new Error('jsonapi: bad target');
    const [page, api] = target.split('|');
    const pageHost = page.split('/')[0];
    const apiHost = api.split(/[/?]/)[0];
    if (registrable(pageHost) !== registrable(apiHost)) throw new Error('jsonapi: api host must share the page domain');
    const pageUrl = `https://${page}`;
    const text = await politeFetchText(`https://${api}`);
    let json: unknown;
    try { json = JSON.parse(text); } catch { throw new Error('jsonapi: response is not JSON'); }
    const items = extractApiJobs(json, pageUrl);
    if (ctx?.report) ctx.report.pages.push({ index: 0, status: 'ok', httpStatus: 200, jobsReturned: items.length });
    if (items.length < 3) throw new Error('jsonapi: fewer than 3 jobs found in the response');

    const companyName = source.name.trim();
    const nowIso = new Date().toISOString();
    const slug = pageHost.replace(/[^a-z0-9]+/g, '-');
    return items.map((it) => toApiJob(it, source, pageHost, slug, companyName, nowIso));
  }
}

/** One extracted item as the row this adapter writes. Split out so the body mapping is testable without a fetch. */
export function toApiJob(
  it: ApiItem,
  source: SourceConfig,
  pageHost: string,
  slug: string,
  companyName: string,
  nowIso: string
): NormalizedJob {
      const title = cleanText(decodeEntitiesDeep(it.title));
      const loc = cleanText(decodeEntitiesDeep(it.location || 'Unspecified'));
      const remote = detectRemote(title, loc);
      const jobId = createHash('sha1').update(`${pageHost}|${it.id}`).digest('hex').slice(0, 16);
      return {
        source: 'jsonapi',
        source_type: 'direct',
        source_job_id: `${slug}-${jobId}`,
        title,
        company: companyName,
        company_slug: slug,
        location: loc,
        country_code: detectCountryCode(loc),
        remote,
        remote_scope: remote ? 'remote' : 'onsite',
        remote_eligibility: detectRemoteEligibility(loc, remote),
        job_type: sourceEmploymentType(title, undefined),
        seniority: detectSeniority(title),
        description: cleanAndTruncateDescription(decodeEntitiesDeep(it.description || '') || undefined, DESCRIPTION_STORE_CHARS) || '',
        descriptionFull: cleanDescriptionForExtraction(decodeEntitiesDeep(it.description || '') || '') ?? null,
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
      } as NormalizedJob;
}
