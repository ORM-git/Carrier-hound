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

// DRAFT, flag OFF, no board rows. iCIMS public career-site job search, server-rendered HTML (no JSON API):
//   GET https://{tenant}.icims.com/jobs/search?ss=1&in_iframe=1&pr={page, 0-based}   (20 cards per page, empty page ends the walk)
// Shape confirmed live 2026-12-02 on careers-here.icims.com (56 jobs, 3 pages, sitemap.xml lists the same 56 job URLs).
// Each <li class="iCIMS_JobCardItem"> states: job id + slug in the anchor, title (h3), "Job Locations" ("IN-Mumbai | CZ-Brno",
// a stated ISO-2 prefix), a description SNIPPET (the listing text, not the full posting), and header fields such as Requisition ID and Category.
// No posting date and no pay on the list, so posted_at and salary stay null. description is the snippet only.
// robots.txt of the tenant disallows only referral/login/candidate/connect-interest paths, never /jobs/search or /jobs/{id}.
// SourceConfig.target is the bare tenant slug, e.g. "careers-here" (host careers-here.icims.com). Some icims hosts are not boards (cookie-policy-scripts, internal-*).
const MAX_PAGES = 100;
const decode = (s: string) =>
  s
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;|&apos;/g, "'")
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n)))
    .replace(/&amp;/g, '&');
const text = (s: string) => decode(s.replace(/<[^>]*>/g, ' ')).replace(/\s+/g, ' ').trim();

export interface IcimsCard {
  id: string;
  title: string;
  url: string;
  location: string;
  snippet: string;
  fields: Record<string, string>;
}

export function parseIcimsCards(html: string): IcimsCard[] {
  const cards: IcimsCard[] = [];
  const items = html.split('<li class="iCIMS_JobCardItem">').slice(1);
  for (const raw of items) {
    const block = raw.split('</li>')[0];
    const a = block.match(/<a href="(https?:\/\/[^"]*\/jobs\/(\d+)\/[^"]*)"[^>]*class="iCIMS_Anchor"/);
    const title = block.match(/<h3[^>]*>([\s\S]*?)<\/h3>/);
    if (!a || !title) continue;
    const loc = block.match(/Job Locations<\/span>\s*<span[^>]*>([\s\S]*?)<\/span>/);
    const desc = block.match(/<div class="col-xs-12 description">([\s\S]*?)<\/div>/);
    const fields: Record<string, string> = {};
    for (const m of block.matchAll(/<dt class="iCIMS_JobHeaderField">([\s\S]*?)<\/dt>\s*<dd class="iCIMS_JobHeaderData">([\s\S]*?)<\/dd>/g)) {
      fields[text(m[1])] = text(m[2]);
    }
    cards.push({
      id: a[2],
      title: text(title[1]),
      url: decode(a[1]).replace(/[?&]in_iframe=1/, ''),
      location: loc ? text(loc[1]) : '',
      snippet: desc ? text(desc[1]) : '',
      fields,
    });
  }
  return cards;
}

export class IcimsAdapter implements SourceAdapter {
  readonly type = 'icims';

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const slug = source.target.trim().toLowerCase();
    if (!/^[a-z0-9][a-z0-9-]*$/.test(slug)) throw new Error('icims: target must be the bare tenant slug (the part before .icims.com)');
    const host = `${slug}.icims.com`;
    const all: IcimsCard[] = [];
    const seen = new Set<string>();
    let page = 0;
    for (; page < MAX_PAGES; page++) {
      const html = await politeFetchText(`https://${host}/jobs/search?ss=1&in_iframe=1&pr=${page}`);
      const cards = parseIcimsCards(html).filter((c) => !seen.has(c.id));
      ctx?.report?.pages.push({ index: page, status: 'ok', httpStatus: 200, jobsReturned: cards.length });
      if (cards.length === 0) {
        // An empty first page is not proof the board is empty (disabled search, interstitial, markup change): fail the run.
        if (page === 0) throw new Error('icims: first page returned no job cards (not treated as 0 jobs)');
        break;
      }
      for (const c of cards) {
        seen.add(c.id);
        all.push(c);
      }
    }
    if (page >= MAX_PAGES) throw new Error(`icims: hit MAX_PAGES (${MAX_PAGES}) on ${host}`);

    const companyName = source.name.replace(/\s*\(iCIMS\)$/i, '').trim();
    const nowIso = new Date().toISOString();
    return all.map((j): NormalizedJob => {
      const location = cleanText(j.location.replace(/\s*\|\s*/g, '; ') || 'Unspecified');
      const remote = detectRemote(j.title, location);
      const prefix = j.location.match(/^([A-Z]{2})-/);
      return {
        source: 'icims',
        source_type: 'ats',
        source_job_id: `${slug}-${j.id}`,
        title: cleanText(j.title),
        company: companyName,
        company_slug: slug,
        location,
        country_code: prefix ? prefix[1] : detectCountryCode(location),
        remote,
        remote_scope: remote ? 'remote' : 'onsite',
        remote_eligibility: detectRemoteEligibility(location, remote),
        job_type: sourceEmploymentType(j.title, undefined),
        seniority: detectSeniority(j.title),
        description: cleanAndTruncateDescription(j.snippet, DESCRIPTION_STORE_CHARS),
        descriptionFull: cleanDescriptionForExtraction(j.snippet),
        apply_url: j.url,
        source_url: j.url,
        salary_text: null,
        salary_min: null,
        salary_max: null,
        category: source.category || detectCategory(j.title, [j.fields['Category'] || '']),
        posted_at: null,
        discovered_at: nowIso,
        last_seen_at: nowIso,
        verified: true,
        verified_at: nowIso,
        is_active: true,
      };
    });
  }
}
