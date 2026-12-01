import { sourceEmploymentType } from '../utils/sourceEmploymentType';
import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchJson } from '../utils/polite-fetch';
import { cleanText, cleanAndTruncateDescription, detectRemote, detectCategory, detectSeniority, detectCountryCode, detectRemoteEligibility, normalizeDate } from '../utils/sanitizer';

// DRAFT, owner-gated, flag OFF. GET https://{tenant}.keka.com/careers/api/embedjobs/default/active/{org_guid}
// SourceConfig.target = "{tenant}:{org_guid}". org_guid is NOT derivable from the tenant: read it from
// https://{tenant}.keka.com/careers (text '/ats/documents/{guid}/') at seed time. Never request /ats/documents/ (robots Disallow).
// robots.txt: Disallow / ; Allow /careers. One array, no paging. A wrong guid answers 200 [] so an empty board must never close jobs.
// Source: https://jobsweep.works/coverage/keka (field names; confirm on a real tenant).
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
    const tenant = (tenantRaw || '').trim().toLowerCase();
    const guid = (guidRaw || '').trim().toLowerCase();
    if (!/^[a-z0-9-]+$/.test(tenant) || !/^[0-9a-f-]{32,36}$/.test(guid)) {
      throw new Error('keka: target must be "{tenant}:{org_guid}"');
    }
    const data = await politeFetchJson<KekaJob[]>(`https://${tenant}.keka.com/careers/api/embedjobs/default/active/${guid}`);
    if (!Array.isArray(data)) throw new Error('keka: response is not an array');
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
        description: cleanAndTruncateDescription(j.description, 4000),
        apply_url: url,
        source_url: url,
        salary_text: j.salaryRangeFormat || null, // formatted text only: period and units are not reliable
        salary_min: null,
        salary_max: null,
        currency: null as any,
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
