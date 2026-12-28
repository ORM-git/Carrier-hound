import { observedEmploymentType } from '../utils/sourceEmploymentType';
import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchText } from '../utils/polite-fetch';
import { DESCRIPTION_STORE_CHARS, cleanText, stripHtml, cleanAndTruncateDescription, cleanDescriptionForExtraction, detectRemote, detectCategory, detectSeniority, detectCountryCode, detectRemoteEligibility } from '../utils/sanitizer';
import { placePart } from '../utils/placePart';

// Comeet career pages (https://www.comeet.com/jobs/{name}/{uid}) embed the whole board as
// `POSITIONS_DATA = [...]` in the server-rendered HTML. target = "{name}/{uid}". One GET per run on www.comeet.com
// (its own robots.txt applies, see ROBOTS_OWN_HOSTS). No token, login or API call is used. A page whose data block is missing
// throws (changed page = failed board, never "0 jobs").
export const COMEET_TARGET_RE = /^[a-z0-9][a-z0-9-]{0,60}\/[A-Z0-9]{2}\.[0-9A-Z]{3}$/i;

export interface ComeetPosition {
  name?: string;
  uid?: string;
  department?: string;
  employment_type?: string;
  workplace_type?: string;
  time_updated?: string;
  url_comeet_hosted_page?: string;
  location?: { name?: string; city?: string; state?: string; country?: string } | null;
  custom_fields?: { details?: { name?: string; value?: string }[] } | null;
}

export function parseComeetPositions(html: string): ComeetPosition[] {
  const marker = 'POSITIONS_DATA = ';
  const at = html.indexOf(marker);
  if (at < 0) return [];
  const start = at + marker.length;
  if (html[start] !== '[') return [];
  let depth = 0;
  let inStr = false;
  let esc = false;
  for (let i = start; i < html.length; i++) {
    const ch = html[i];
    if (inStr) {
      if (esc) esc = false;
      else if (ch === '\\') esc = true;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '[') depth++;
    else if (ch === ']') {
      depth--;
      if (depth === 0) {
        try {
          const parsed = JSON.parse(html.slice(start, i + 1));
          return Array.isArray(parsed) ? parsed.filter((p) => p && typeof p === 'object' && p.uid && p.name) : [];
        } catch {
          return [];
        }
      }
    }
  }
  return [];
}

export class ComeetAdapter implements SourceAdapter {
  readonly type = 'comeet';

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const target = source.target.trim();
    if (!COMEET_TARGET_RE.test(target)) throw new Error('comeet: target must be "{name}/{uid}"');
    const html = await politeFetchText(`https://www.comeet.com/jobs/${target}`);
    const positions = parseComeetPositions(html || '');
    if (ctx?.report) ctx.report.pages.push({ index: 0, status: 'ok', httpStatus: 200, jobsReturned: positions.length });
    if (positions.length === 0) throw new Error('comeet: no positions data found on the page');

    const slug = target.split('/')[0].toLowerCase();
    const companyName = source.name.trim();
    const nowIso = new Date().toISOString();
    return positions.map((p) => {
      const title = cleanText(p.name || '');
      const loc = p.location || {};
      const locParts = [placePart(loc.city) || placePart(loc.name), placePart(loc.state), placePart(loc.country)].filter((p): p is string => Boolean(p));
      const location = cleanText([...new Set(locParts)].join(', ') || 'Unspecified');
      const remote = /remote/i.test(p.workplace_type || '') || detectRemote(title, location);
      const rawDesc = (p.custom_fields?.details || []).map((d) => stripHtml(d.value || '')).filter(Boolean).join('\n');
      const url = p.url_comeet_hosted_page || `https://www.comeet.com/jobs/${target}/${p.uid}`;
      return {
        source: 'comeet',
        source_type: 'ats',
        source_job_id: `${slug}-${p.uid}`,
        title,
        company: companyName,
        company_slug: slug,
        location,
        country_code: detectCountryCode(location),
        remote,
        remote_scope: remote ? 'remote' : 'onsite',
        remote_eligibility: detectRemoteEligibility(location, remote),
        job_type: observedEmploymentType(title, p.employment_type),
        seniority: detectSeniority(title),
        description: cleanAndTruncateDescription(rawDesc, DESCRIPTION_STORE_CHARS),
        descriptionFull: cleanDescriptionForExtraction(rawDesc),
        apply_url: url,
        source_url: url,
        salary_text: null,
        salary_min: null,
        salary_max: null,
        currency: 'USD',
        salary_period: 'yearly',
        category: source.category || detectCategory(title, [p.department || '']),
        // The page states only time_updated, which moves on every edit. It is not a posting date, so the date is
        // unknown. The whole embedded key set was checked on 28 Dec 2026 and time_updated is the only time field there
        // is, so there is no date here to drop: the rows in the corpus that DO carry a date are legacy, written by an
        // earlier code path, and comeet is a zero-date source for the first-seen backfill. Do not add a parser for a
        // field that is not in the payload.
        posted_at: null,
        discovered_at: nowIso,
        last_seen_at: nowIso,
        verified: true,
        verified_at: nowIso,
        is_active: true,
      } as NormalizedJob;
    });
  }
}
