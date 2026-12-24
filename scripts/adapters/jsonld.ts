import { employmentTypeCode, observedEmploymentType } from '../utils/sourceEmploymentType';
import { createHash } from 'crypto';
import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchText } from '../utils/polite-fetch';
import {
  DESCRIPTION_STORE_CHARS,
  cleanText,
  cleanAndTruncateDescription,
  cleanDescriptionForExtraction,
  detectRemote,
  detectCategory,
  detectSeniority,
  detectCountryCode,
  detectRemoteEligibility,
  normalizeDate,
} from '../utils/sanitizer';

// schema.org JobPosting JSON-LD on an employer's own careers page. target = "host/path" with no scheme and no query,
// e.g. "example.com/careers". One GET per run. Nothing is invented: salary is not read, dates come only from datePosted,
// and a page with no JobPosting throws (so a changed page is a failed board, never "0 jobs").
export const JSONLD_TARGET_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+(\/[A-Za-z0-9._~%-]+)*\/?$/;

export function extractJsonLdBlocks(html: string): unknown[] {
  const out: unknown[] = [];
  const re = /<script\b[^>]*type\s*=\s*["']application\/ld\+json["'][^>]*>([\s\S]*?)<\/script>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(html)) !== null) {
    const raw = m[1].trim().replace(/^<!--/, '').replace(/-->$/, '').replace(/^\/\/<!\[CDATA\[|\/\/\]\]>$/g, '').trim();
    try {
      out.push(JSON.parse(raw));
    } catch {
      // A broken block is skipped; the "no JobPosting found" check below catches a page where all of them are broken.
    }
  }
  return out;
}

function isJobPosting(node: any): boolean {
  const t = node && node['@type'];
  return Array.isArray(t) ? t.includes('JobPosting') : t === 'JobPosting';
}

export function collectJobPostings(blocks: unknown[]): any[] {
  const found: any[] = [];
  const walk = (n: any, depth: number) => {
    if (!n || typeof n !== 'object' || depth > 6) return;
    if (Array.isArray(n)) { n.forEach((x) => walk(x, depth + 1)); return; }
    if (isJobPosting(n)) { found.push(n); return; }
    if (n['@graph']) walk(n['@graph'], depth + 1);
    if (n.itemListElement) walk(n.itemListElement, depth + 1);
    if (n.item) walk(n.item, depth + 1);
  };
  blocks.forEach((b) => walk(b, 0));
  return found;
}

// Some sites put the employment type in the locality ("Full-time · Mumbai"); drop only that known prefix.
const EMP_PREFIX_RE = /^(full[- ]?time|part[- ]?time|contract|contractor|internship|intern|temporary|permanent)\s*[·|•–-]\s*/i;

function str(v: any): string {
  return typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '';
}

function locationOf(p: any): { location: string; country: string } {
  const locs = Array.isArray(p.jobLocation) ? p.jobLocation : p.jobLocation ? [p.jobLocation] : [];
  const parts: string[] = [];
  let country = '';
  for (const l of locs) {
    const a = l && (l.address || l);
    if (!a || typeof a !== 'object') continue;
    const c = typeof a.addressCountry === 'object' ? str(a.addressCountry?.name) : str(a.addressCountry);
    if (c && !country) country = c;
    const piece = [str(a.addressLocality).replace(EMP_PREFIX_RE, ''), str(a.addressRegion), c].filter(Boolean).join(', ');
    if (piece) parts.push(piece);
  }
  return { location: parts.length ? cleanText(parts.slice(0, 3).join(' | ')) : 'Unspecified', country };
}

export class JsonLdAdapter implements SourceAdapter {
  readonly type = 'jsonld';

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const target = source.target.trim().toLowerCase();
    if (!JSONLD_TARGET_RE.test(target)) throw new Error('jsonld: bad target');
    const pageUrl = `https://${target}`;
    const pageHost = target.split('/')[0];
    const html = await politeFetchText(pageUrl);
    if (!html || !/<script/i.test(html)) throw new Error('jsonld: response is not an HTML page');
    const postings = collectJobPostings(extractJsonLdBlocks(html));
    if (ctx?.report) ctx.report.pages.push({ index: 0, status: 'ok', httpStatus: 200, jobsReturned: postings.length });
    if (postings.length === 0) throw new Error('jsonld: no JobPosting found on the page');

    const companyName = source.name.trim();
    const nowIso = new Date().toISOString();
    const seen = new Set<string>();
    const out: NormalizedJob[] = [];
    for (const p of postings) {
      const titleRaw = str(p.title) || str(p.name);
      if (!titleRaw) continue;
      const title = cleanText(titleRaw);
      // Apply URL must stay on the employer's own host (or a subdomain); otherwise fall back to the careers page itself.
      let applyUrl = pageUrl;
      const u = str(p.url) || str(p.sameAs);
      if (u) {
        try {
          const parsed = new URL(u, pageUrl);
          const h = parsed.hostname.toLowerCase();
          const root = pageHost.replace(/^www\./, '');
          if (/^https?:$/.test(parsed.protocol) && (h === root || h.endsWith(`.${root}`) || h === pageHost)) applyUrl = parsed.toString();
        } catch { /* keep the careers page */ }
      }
      const { location, country } = locationOf(p);
      const idRaw = typeof p.identifier === 'object' && p.identifier ? str(p.identifier.value) || str(p.identifier.name) : str(p.identifier);
      const idBase = idRaw || (applyUrl !== pageUrl ? applyUrl : `${title}|${location}`);
      const jobId = createHash('sha1').update(`${pageHost}|${idBase}`).digest('hex').slice(0, 16);
      if (seen.has(jobId)) continue;
      seen.add(jobId);
      const validThrough = normalizeDate(str(p.validThrough));
      if (validThrough && new Date(validThrough).getTime() < Date.now()) continue;

      const remote = str(p.jobLocationType).toUpperCase() === 'TELECOMMUTE' || detectRemote(title, location);
      const slug = pageHost.replace(/[^a-z0-9]+/g, '-');
      out.push({
        source: 'jsonld',
        source_type: 'direct',
        source_job_id: `${slug}-${jobId}`,
        title,
        company: companyName,
        company_slug: slug,
        location,
        country_code: detectCountryCode(country || location),
        remote,
        remote_scope: remote ? 'remote' : 'onsite',
        remote_eligibility: detectRemoteEligibility(location, remote),
        job_type: observedEmploymentType(title, employmentTypeCode(p.employmentType)),
        seniority: detectSeniority(title),
        description: cleanAndTruncateDescription(str(p.description), DESCRIPTION_STORE_CHARS),
        descriptionFull: cleanDescriptionForExtraction(str(p.description)),
        apply_url: applyUrl,
        source_url: applyUrl,
        salary_text: null,
        salary_min: null,
        salary_max: null,
        currency: 'USD',
        salary_period: 'yearly',
        category: source.category || detectCategory(title, []),
        posted_at: normalizeDate(str(p.datePosted)),
        expires_at: validThrough,
        discovered_at: nowIso,
        last_seen_at: nowIso,
        verified: true,
        verified_at: nowIso,
        is_active: true,
      });
    }
    if (out.length === 0) throw new Error('jsonld: JobPosting entries had no usable title');
    return out;
  }
}
