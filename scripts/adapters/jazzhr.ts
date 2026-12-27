import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchText } from '../utils/polite-fetch';
import { sourceEmploymentType } from '../utils/sourceEmploymentType';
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
} from '../utils/sanitizer';
import { placePart } from '../utils/placePart';

// JazzHR keyless XML export, one request per company, descriptions included:
//   GET https://app.jazz.co/feeds/export/jobs/{company}
// Shape confirmed live 2026-12-01 (pura, jobget, landing, xanadu): <jobs><company/><job> with
//   id, internalcode, status, title, department, url, city, state, country, postalcode, description (HTML), type, experience, buttons.
// No posting date, no pay in the feed (the job id embeds a timestamp but that is not a stated posting date, so posted_at stays null).
// Some accounts disable the export (empty or error), so an empty feed is NOT proof that a board has no jobs.
// {company} is the subdomain of {company}.applytojob.com. robots.txt of app.jazz.co only disallows /cb.
const unCdata = (s: string) => s.replace(/^\s*<!\[CDATA\[([\s\S]*?)\]\]>\s*$/, '$1');
const decode = (s: string) =>
  s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&amp;/g, '&');

function field(block: string, name: string): string {
  const m = block.match(new RegExp(`<${name}>([\\s\\S]*?)</${name}>`));
  if (!m) return '';
  const raw = m[1];
  return /^\s*<!\[CDATA\[/.test(raw) ? unCdata(raw).trim() : decode(raw).trim();
}

export interface JazzHRParsed {
  company: string;
  jobs: Record<string, string>[];
}

export function parseJazzHRXml(xml: string): JazzHRParsed {
  const head = xml.split('<job>')[0] || '';
  const company = field(head, 'company');
  const blocks = xml.match(/<job>[\s\S]*?<\/job>/g) || [];
  const jobs = blocks.map((b) => {
    const o: Record<string, string> = {};
    for (const k of ['id', 'status', 'title', 'department', 'url', 'city', 'state', 'country', 'description', 'type', 'experience']) o[k] = field(b, k);
    return o;
  });
  return { company, jobs };
}

export class JazzHRAdapter implements SourceAdapter {
  readonly type = 'jazzhr';

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const slug = source.target.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) throw new Error('jazzhr: bad slug');
    const xml = await politeFetchText(`https://app.jazz.co/feeds/export/jobs/${encodeURIComponent(slug)}`);
    if (!/<jobs[\s>]/.test(xml)) throw new Error('jazzhr: response is not a jobs feed (export disabled?)');
    const { company, jobs } = parseJazzHRXml(xml);
    // The feed states no total; reportedTotal stays null.
    ctx?.report?.pages.push({ index: 0, status: 'ok', httpStatus: 200, jobsReturned: jobs.length });

    const companyName = source.name.replace(/\s*\(JazzHR\)$/i, '').trim() || company;
    const nowIso = new Date().toISOString();
    const out: NormalizedJob[] = [];
    for (const j of jobs) {
      if (!j.id || !j.title || !j.url) continue;
      if (j.status && j.status.toLowerCase() !== 'open') continue;
      const title = cleanText(j.title);
      const location = cleanText([placePart(j.city), placePart(j.state), placePart(j.country)].filter((p): p is string => Boolean(p)).join(', ') || 'Unspecified');
      const remote = detectRemote(title, location);
      out.push({
        source: 'jazzhr',
        source_type: 'ats',
        source_job_id: `${slug}-${j.id}`,
        title,
        company: companyName,
        company_slug: slug,
        location,
        country_code: detectCountryCode(location),
        remote,
        remote_scope: remote ? 'remote' : 'onsite',
        remote_eligibility: detectRemoteEligibility(location, remote),
        job_type: sourceEmploymentType(title, j.type || undefined),
        seniority: detectSeniority(title),
        description: cleanAndTruncateDescription(j.description, DESCRIPTION_STORE_CHARS),
        descriptionFull: cleanDescriptionForExtraction(j.description),
        apply_url: j.url,
        source_url: j.url,
        salary_text: null,
        salary_min: null,
        salary_max: null,
        category: source.category || detectCategory(title, [j.department || '']),
        posted_at: null,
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
