import { sourceEmploymentType } from '../utils/sourceEmploymentType';
import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchJson } from '../utils/polite-fetch';
import { DESCRIPTION_STORE_CHARS, cleanText, cleanAndTruncateDescription, cleanDescriptionForExtraction, detectRemote, detectCategory, detectSeniority, detectCountryCode, detectRemoteEligibility, normalizeDate, parseSalary } from '../utils/sanitizer';

// Live since before 2026-12-10: 81 configured boards, 77 answering, 1,439 postings in the 10 Dec health file. The earlier
// "DRAFT, owner-gated, flag OFF" header was stale and cost a reader an hour on 2026-12-12; if this ever stops being true,
// say so here with the date. Primary: GET https://{tenant}.keka.com/careers/api/jobs/default/active (no guid needed;
// same row shape as the embed feed, checked on techdome 2026-12-02: 32 vs 32 rows, same ids and keys).
// Fallback (only when the target carries a guid): GET https://{tenant}.keka.com/careers/api/embedjobs/default/active/{org_guid}
// SourceConfig.target = "{tenant}" or "{tenant}:{org_guid}" (a ".keka.com" suffix is accepted). A guid can be read from
// https://{tenant}.keka.com/careers (text '/ats/documents/{guid}/') at seed time. Never request /ats/documents/ (robots Disallow).
// robots.txt: Disallow / ; Allow /careers. One array, no paging. A wrong guid answers 200 [] so an empty board must never close jobs.
// Source: https://jobsweep.works/coverage/keka. Field names confirmed on live tenants (techdome 2026-12-02, and 77 boards
// answering in the 10 Dec health file) - no longer "confirm on a real tenant".
export interface KekaJob {
  id: number | string;
  title: string;
  description?: string;
  departmentName?: string;
  publishedOn?: string;
  salaryRangeFormat?: string;
  jobLocations?: { city?: string; countryName?: string; name?: string }[];
}

export class KekaAdapter implements SourceAdapter {
  readonly type = 'keka';

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const [tenantRaw, guidRaw] = source.target.split(':');
    const tenant = (tenantRaw || '').trim().toLowerCase().replace(/\.keka\.com$/, '');
    const guid = (guidRaw || '').trim().toLowerCase();
    if (!/^[a-z0-9-]+$/.test(tenant) || (guid && !/^[0-9a-f-]{32,36}$/.test(guid))) {
      throw new Error('keka: target must be "{tenant}" or "{tenant}:{org_guid}"');
    }
    let data: KekaJob[];
    try {
      const primary = await politeFetchJson<KekaJob[]>(`https://${tenant}.keka.com/careers/api/jobs/default/active`);
      if (!Array.isArray(primary)) throw new Error('keka: response is not an array');
      data = primary;
    } catch (err) {
      if (!guid) throw err; // no fallback path without a guid; never report a failed fetch as an empty board
      // A wrong guid answers 200 [] on the embed feed, so an empty fallback is only trusted with a guid read from the tenant.
      const fallback = await politeFetchJson<KekaJob[]>(`https://${tenant}.keka.com/careers/api/embedjobs/default/active/${guid}`);
      if (!Array.isArray(fallback)) throw new Error('keka: response is not an array');
      data = fallback;
    }
    if (ctx?.report) ctx.report.pages.push({ index: 0, status: 'ok', httpStatus: 200, jobsReturned: data.length });

    const companyName = source.name.replace(/\s*\(Keka\)$/i, '').trim();
    const nowIso = new Date().toISOString();
    const seen = new Set<string>();
    const out: NormalizedJob[] = [];
    for (const j of data) {
      if (!j || j.id == null || !j.title) continue;
      const id = String(j.id);
      if (seen.has(id)) throw new Error(`keka: duplicate job id ${id}`);
      seen.add(id);
      const locs = Array.from(new Set((j.jobLocations || []).map((l) => {
        const city = l.city && /\p{L}/u.test(l.city) ? l.city.trim() : null; // some tenants send "." for Remote
        return city ? [city, l.countryName].filter(Boolean).join(', ') : l.name || '';
      }).filter(Boolean)));
      const title = cleanText(j.title);
      const location = cleanText(locs.join('; ') || 'Unspecified');
      const remote = detectRemote(title, location); // no work-mode field in this feed
      const url = `https://${tenant}.keka.com/careers/jobdetails/${id}`;
      // Rupee text only: the parser refuses an amount that cannot be yearly pay, and it does not know the Gulf currencies.
      // The numbers serve the salary filter. The text names no period, so none is stored and the card keeps the text (row 221).
      const pay = /^\s*(?:INR\b|₹|Rs\b)/i.test(j.salaryRangeFormat || '')
        ? parseSalary(j.salaryRangeFormat, { title, location, isExplicitSalaryField: true })
        : null;
      out.push({
        source: 'keka',
        source_type: 'ats',
        source_job_id: `${tenant}-${id}`,
        title,
        company: companyName,
        company_slug: tenant,
        location,
        country_code: detectCountryCode(location),
        remote,
        remote_scope: remote ? 'remote' : 'onsite',
        remote_eligibility: detectRemoteEligibility(location, remote),
        job_type: sourceEmploymentType(title, undefined), // jobType is an unlabeled integer code
        seniority: detectSeniority(title),
        description: cleanAndTruncateDescription(j.description, DESCRIPTION_STORE_CHARS),
        descriptionFull: cleanDescriptionForExtraction(j.description),
        apply_url: url,
        source_url: url,
        salary_text: j.salaryRangeFormat || null,
        salary_min: pay?.salary_min ?? null,
        salary_max: pay?.salary_max ?? null,
        currency: (pay?.salary_min != null ? 'INR' : null) as any,
        salary_period: null as any,
        category: source.category || detectCategory(title, [j.departmentName || '']),
        posted_at: normalizeDate(j.publishedOn),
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
