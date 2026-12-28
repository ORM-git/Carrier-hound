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
export interface KekaSalaryRange {
  minimum?: number | string | null;
  maximum?: number | string | null;
  currency?: string | null;
  salaryPeriod?: number | string | null;
}

export interface KekaJob {
  id: number | string;
  title: string;
  description?: string;
  departmentName?: string;
  publishedOn?: string;
  salaryRangeFormat?: string;
  salaryRange?: KekaSalaryRange | null;
  jobLocations?: { city?: string; countryName?: string; name?: string }[];
}

type KekaPeriod = 'hourly' | 'monthly' | 'yearly';

/**
 * Keka's salaryPeriod codes, read from the board's own careers bundle (cdn.keka.com/careers/v/2026/scripts/app/app.min.js,
 * 27 Dec 2026): {0: "Not Available", 1: "Hourly", 2: "Bi Weekly", 3: "Monthly", 4: "Annual"}. The same bundle renders a
 * posting's pay as "<currency> <minimum> - <maximum> (<period>)", which is exactly the salaryRangeFormat string this
 * adapter used to parse. jobs.salary_period can hold only hourly, monthly and yearly, so 0 (not stated) and 2
 * (bi-weekly) stay null: neither is representable and neither may be relabelled.
 */
const KEKA_PERIOD_BY_CODE: Record<string, KekaPeriod> = { '1': 'hourly', '3': 'monthly', '4': 'yearly' };

/** A positive, finite amount from the feed, or null. Strings are accepted: some tenants quote the numbers. */
function kekaAmount(raw: unknown): number | null {
  const value = typeof raw === 'string' ? Number(raw.replace(/[,\s]/g, '')) : raw;
  return typeof value === 'number' && Number.isFinite(value) && value > 0 ? Math.round(value) : null;
}

/**
 * Keka's own pay range: exact numbers, stated currency and a period code, never the rendered string.
 *
 * Measured 27 Dec 2026 on 39 live boards: 240 of 493 postings carry salaryRangeFormat, and every one of them carries
 * salaryRange beside it - the string is a rendering of the block. The numbers are in the recruiter's own unit (one
 * tenant posts "INR 7,00,000.00 - 10,00,000.00 (Annual)" and "INR 8.00 - 10.00 (Annual)", the second meaning 8 lakh),
 * and the payload has no unit flag, so a figure that cannot be the stated period's pay is refused here rather than
 * scaled by a guess.
 */
function kekaSalary(job: KekaJob): {
  min: number | null;
  max: number | null;
  currency: string | null;
  period: KekaPeriod | null;
  /** True when the payload stated bounds at all, whether they were kept or refused. */
  stated: boolean;
} {
  const range = job.salaryRange && typeof job.salaryRange === 'object' ? job.salaryRange : null;
  const empty = { min: null, max: null, currency: null, period: null, stated: false };
  if (!range) return empty;

  let min = kekaAmount(range.minimum);
  let max = kekaAmount(range.maximum);
  const currencyRaw = typeof range.currency === 'string' ? range.currency.trim().toUpperCase() : '';
  const currency = currencyRaw || null;
  const period = KEKA_PERIOD_BY_CODE[String(range.salaryPeriod ?? '')] ?? null;
  // "INR 0.00 - 0.00" (period 0, "Not Available") is Keka's empty placeholder, not a salary.
  if (min === null && max === null) return { ...empty, currency, period };
  if (min !== null && max !== null && min > max) [min, max] = [max, min];

  // An annual or monthly figure under 1,000 is not that period's pay in any currency this feed carries; it is a
  // number in the recruiter's unit (lakhs, thousands), and the unit is not in the payload. Refuse it: a number we
  // cannot interpret is worse than no number. The board's text stays for display.
  if (period !== 'hourly' && Math.max(min ?? 0, max ?? 0) < 1000) {
    return { min: null, max: null, currency, period: null, stated: true };
  }
  return { min, max, currency, period, stated: true };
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
      // Keka states the pay twice: salaryRange holds the numbers, the currency and a period code, and
      // salaryRangeFormat is that block rendered for humans. The block is read first, because the string cannot say
      // which unit the recruiter typed. A tenant that sends no block at all falls back to the old rupee-only parse,
      // which is why that path stays: it never stored a period (row 221) and still does not.
      const pay = kekaSalary(j);
      const legacyPay =
        !pay.stated && /^\s*(?:INR\b|₹|Rs\b)/i.test(j.salaryRangeFormat || '')
          ? parseSalary(j.salaryRangeFormat, { title, location, isExplicitSalaryField: true })
          : null;
      const salaryMin = pay.stated ? pay.min : legacyPay?.salary_min ?? null;
      const salaryMax = pay.stated ? pay.max : legacyPay?.salary_max ?? null;
      const salaryCurrency = pay.stated ? pay.currency : salaryMin != null ? 'INR' : null;
      const salaryPeriod = pay.stated ? pay.period : null;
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
        salary_min: salaryMin,
        salary_max: salaryMax,
        currency: salaryCurrency as any,
        salary_period: salaryPeriod as any,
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
