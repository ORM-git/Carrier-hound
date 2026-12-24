import { sourceEmploymentType } from '../utils/sourceEmploymentType';
import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchText } from '../utils/polite-fetch';
import { DESCRIPTION_STORE_CHARS, cleanText, cleanAndTruncateDescription, cleanDescriptionForExtraction, detectRemote, detectCategory, detectSeniority, detectCountryCode, detectRemoteEligibility, normalizeDate } from '../utils/sanitizer';

// Live since before 2026-12-10: 58 configured boards, 53 answering, 832 postings in the 10 Dec health file. The earlier
// "DRAFT, owner-gated, flag OFF" header was stale (corrected 2026-12-12). GET https://{slug}.zohorecruit.com/jobs/Careers (.eu/.in: put the full host in
// SourceConfig.target, e.g. "acme.zohorecruit.eu"; a bare slug means .com). The roles are entity-encoded JSON in a hidden
// <input id="jobs" value="...">. Fragile by nature: a missing/invalid input throws rather than returning [] so the
// board is recorded as failed, not empty. Field names from https://github.com/ever-jobs/ever-jobs/blob/6eedb2ed/docs/ATS_INTEGRATIONS.md
// (Posting_Title/Job_Opening_Name, City/State/Country, Date_Opened, Remote_Job, Job_Type, Publish, Is_Locked). Confirmed on
// live tenants: 53 boards answering in the 10 Dec health file, and the adapter suite runs captured live payloads.
const decode = (s: string) =>
  s.replace(/&quot;/g, '"').replace(/&#39;|&apos;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&#(\d+);/g, (_, n) => String.fromCodePoint(Number(n))).replace(/&amp;/g, '&');

export function extractZohoRows(html: string): any[] | null {
  // Attribute-aware: a quoted value may itself contain '>' (raw HTML in the JSON).
  const tags = html.match(/<input\b(?:[^>"']|"[^"]*"|'[^']*')*>/gi) || [];
  const tag = tags.find((t) => /\bid=["']jobs["']/i.test(t));
  const val = tag?.match(/\bvalue=(?:"([^"]*)"|'([^']*)')/i);
  if (!val) return null;
  try {
    const parsed = JSON.parse(decode(val[1] ?? val[2] ?? ''));
    return Array.isArray(parsed) ? parsed : null;
  } catch {
    return null;
  }
}
const slugify = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '');

/**
 * A Date_Opened more than a day ahead of the fetch is a placeholder or a scheduled opening, not a posting
 * time: newest-sort would pin the row to the top of the guest feed until that date arrives. Keep the fetch
 * time (the row's first seen) instead. A date in the past, midnight or not, is returned unchanged.
 */
export function clampFutureDate(iso: string | null, firstSeenIso: string): string | null {
  if (!iso) return iso;
  const posted = Date.parse(iso);
  if (Number.isNaN(posted)) return iso;
  return posted > Date.parse(firstSeenIso) + 24 * 60 * 60 * 1000 ? firstSeenIso : iso;
}

export class ZohoRecruitAdapter implements SourceAdapter {
  readonly type = 'zoho_recruit';

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const t = source.target.trim().toLowerCase();
    const host = t.includes('.') ? t : `${t}.zohorecruit.com`;
    if (!/^[a-z0-9-]+\.zohorecruit\.(com|eu|in|com\.au|com\.cn|jp)$/.test(host)) throw new Error('zoho_recruit: bad host');
    const html = await politeFetchText(`https://${host}/jobs/Careers`);
    const rows = extractZohoRows(html);
    if (!rows) throw new Error('zoho_recruit: jobs input not found or unparsable');
    if (ctx?.report) ctx.report.pages.push({ index: 0, status: 'ok', httpStatus: 200, jobsReturned: rows.length });

    const slug = host.split('.')[0];
    const companyName = source.name.replace(/\s*\(Zoho Recruit\)$/i, '').trim();
    const nowIso = new Date().toISOString();
    const out: NormalizedJob[] = [];
    for (const j of rows) {
      if (!j || j.Publish === false || j.Is_Locked === true) continue;
      const rawTitle = String(j.Posting_Title ?? j.Job_Opening_Name ?? '').trim();
      if (!j.id || !rawTitle) continue;
      const title = cleanText(rawTitle);
      const location = cleanText([j.City, j.State, j.Country].filter((x) => typeof x === 'string' && x.trim()).join(', ') || 'Unspecified');
      const remote = j.Remote_Job === true || detectRemote(title, location);
      const url = `https://${host}/jobs/Careers/${j.id}/${slugify(rawTitle)}`;
      out.push({
        source: 'zoho_recruit',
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
        job_type: sourceEmploymentType(title, j.Job_Type),
        seniority: detectSeniority(title),
        description: cleanAndTruncateDescription(j.Job_Description, DESCRIPTION_STORE_CHARS),
        descriptionFull: cleanDescriptionForExtraction(j.Job_Description),
        apply_url: url,
        source_url: url,
        salary_text: null,
        salary_min: null,
        salary_max: null,
        currency: null as any,
        salary_period: null as any,
        category: source.category || detectCategory(title, []), // Industry (e.g. Automotive) is not a department; not used
        posted_at: clampFutureDate(normalizeDate(j.Date_Opened), nowIso),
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
