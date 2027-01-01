import { createHash } from 'crypto';
import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchText } from '../utils/polite-fetch';
import { cleanText, cleanAndTruncateDescription, cleanDescriptionForExtraction, DESCRIPTION_STORE_CHARS, detectRemote, detectCategory, detectSeniority, detectCountryCode, detectRemoteEligibility } from '../utils/sanitizer';
import { sourceEmploymentType } from '../utils/sourceEmploymentType';

// Job list embedded as JSON in an employer's own careers page (server-rendered app state), e.g. "jobs":[{"id":..,"title":..}].
// target = "host/path" (same narrow shape as jsonld). One GET per run. Title, id, location, an own-host link and the posting
// body are read; when the item has no own-host link the apply link is the careers page itself. Nothing else is invented. Fewer
// than 3 usable items throws, so a changed page is a failed board, never "0 jobs".
//
// The body (23 Dec 2026): the page state this adapter parses carries the posting text in the same object as the title - a
// "description" string or a "job_description"/"responsibilities" array - and the adapter wrote `description: ''` regardless,
// so every one of these boards stored rows with no body while the text sat in the response it had already read. Verified on a
// live board (satlyt.ai/careers): the embedded objects carry "description":"We are hiring an Executive Assistant..." and a
// "job_description":[...] array. The keys below are read only from the item's own object; a missing one stays empty.
export const EMBEDDEDJSON_TARGET_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/[A-Za-z0-9._~%-]+)*\/?$/;
const LIST_KEY_RE = /"(jobs|openings|positions|vacancies|postings|jobPostings|requisitions|jobList|careers)"\s*:\s*\[/gi;
const TITLE_KEYS = ['title', 'jobTitle', 'job_title', 'role', 'designation', 'position', 'candidate_title', 'name'];
const ID_KEYS = ['id', '_id', 'jobId', 'job_id', 'slug', 'reference', 'uuid', 'requisitionID'];
const LOC_KEYS = ['location', 'city', 'locations', 'office'];
const URL_KEYS = ['url', 'absolute_url', 'apply_url', 'applyUrl', 'link', 'href'];
const DESC_KEYS = ['description', 'job_description', 'jobDescription', 'jobDescriptionHtml', 'descriptionHtml', 'about', 'summary', 'jobSummary', 'overview', 'details', 'roleDescription', 'responsibilities'];

// Returns the JSON text of the array starting at html[start] === '[' (string and escape aware), or null.
export function sliceArray(html: string, start: number): string | null {
  let depth = 0, inStr = false, esc = false;
  for (let i = start; i < html.length && i < start + 600000; i++) {
    const c = html[i];
    if (inStr) { if (esc) esc = false; else if (c === '\\') esc = true; else if (c === '"') inStr = false; continue; }
    if (c === '"') inStr = true;
    else if (c === '[') depth++;
    else if (c === ']') { depth--; if (depth === 0) return html.slice(start, i + 1); }
  }
  return null;
}

function pickStr(o: any, keys: string[]): string {
  for (const k of keys) {
    const v = o?.[k];
    if (typeof v === 'string' && v.trim()) return v.trim();
    if (typeof v === 'number') return String(v);
    if (Array.isArray(v) && typeof v[0] === 'string') return v.filter((x) => typeof x === 'string').join('; ');
  }
  return '';
}

// The body as the page state carries it: a string, or an array of strings (a responsibilities list) joined as paragraphs.
// pickStr joins arrays with '; ', which is right for locations and wrong for a posting body.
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

export interface EmbeddedItem { id: string; title: string; location: string; url: string; description: string }

export function extractEmbeddedJobs(html: string, pageUrl: string): EmbeddedItem[] {
  const host = new URL(pageUrl).hostname.toLowerCase().replace(/^www\./, '');
  let best: EmbeddedItem[] = [];
  LIST_KEY_RE.lastIndex = 0;
  let m: RegExpExecArray | null;
  while ((m = LIST_KEY_RE.exec(html)) !== null) {
    const raw = sliceArray(html, m.index + m[0].length - 1);
    if (!raw) continue;
    let arr: any;
    try { arr = JSON.parse(raw); } catch { continue; }
    if (!Array.isArray(arr)) continue;
    const items: EmbeddedItem[] = [];
    const seen = new Set<string>();
    for (const o of arr) {
      if (!o || typeof o !== 'object') continue;
      const a = o.attributes && typeof o.attributes === 'object' ? { ...o.attributes, id: o.id } : o;
      const title = pickStr(a, TITLE_KEYS);
      const id = pickStr(a, ID_KEYS) || title;
      if (!title || title.length > 140 || seen.has(id)) continue;
      seen.add(id);
      let url = pageUrl;
      const u = pickStr(a, URL_KEYS);
      if (u) {
        try {
          const p = new URL(u, pageUrl);
          if (/^https?:$/.test(p.protocol) && p.hostname.toLowerCase().replace(/^www\./, '') === host) url = p.toString();
        } catch { /* keep the page */ }
      }
      items.push({ id, title, location: pickStr(a, LOC_KEYS), url, description: pickDesc(a, DESC_KEYS) });
    }
    if (items.length > best.length) best = items;
  }
  return best;
}

export class EmbeddedJsonAdapter implements SourceAdapter {
  readonly type = 'embeddedjson';

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const target = source.target.trim().toLowerCase();
    if (!EMBEDDEDJSON_TARGET_RE.test(target) || target.includes('..')) throw new Error('embeddedjson: bad target');
    const pageUrl = `https://${target}`;
    const pageHost = target.split('/')[0];
    const html = await politeFetchText(pageUrl);
    const items = extractEmbeddedJobs(html || '', pageUrl);
    if (ctx?.report) ctx.report.pages.push({ index: 0, status: 'ok', httpStatus: 200, jobsReturned: items.length });
    if (items.length < 3) throw new Error('embeddedjson: fewer than 3 jobs found in the page data');

    const companyName = source.name.trim();
    const nowIso = new Date().toISOString();
    const slug = pageHost.replace(/[^a-z0-9]+/g, '-');
    return items.map((it) => toEmbeddedJob(it, source, pageHost, slug, companyName, nowIso));
  }
}

/** One extracted item as the row this adapter writes. Split out so the body mapping is testable without a fetch. */
export function toEmbeddedJob(
  it: EmbeddedItem,
  source: SourceConfig,
  pageHost: string,
  slug: string,
  companyName: string,
  nowIso: string
): NormalizedJob {
      const title = cleanText(it.title);
      const location = cleanText(it.location || 'Unspecified');
      const remote = detectRemote(title, location);
      const jobId = createHash('sha1').update(`${pageHost}|${it.id}`).digest('hex').slice(0, 16);
      return {
        source: 'embeddedjson',
        source_type: 'direct',
        source_job_id: `${slug}-${jobId}`,
        title,
        company: companyName,
        company_slug: slug,
        location,
        country_code: detectCountryCode(location),
        remote,
        remote_scope: remote ? 'remote' : 'onsite',
        remote_eligibility: detectRemoteEligibility(location, remote),
        job_type: sourceEmploymentType(title, undefined),
        seniority: detectSeniority(title),
        // The body is already in hand: it came out of the same object the title did. Cleaned the way every other adapter
        // cleans one, and carried on both fields so scoring and extraction read the same text.
        description: cleanAndTruncateDescription(it.description || undefined, DESCRIPTION_STORE_CHARS) || '',
        descriptionFull: cleanDescriptionForExtraction(it.description || '') ?? null,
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
