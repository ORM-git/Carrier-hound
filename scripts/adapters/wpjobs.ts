import { observedEmploymentType } from '../utils/sourceEmploymentType';
import { createHash } from 'crypto';
import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetch } from '../utils/polite-fetch';
import {
  DESCRIPTION_STORE_CHARS,
  cleanText,
  stripHtml,
  cleanAndTruncateDescription,
  cleanDescriptionForExtraction,
  detectRemote,
  detectCategory,
  detectSeniority,
  detectCountryCode,
  detectRemoteEligibility,
  normalizeDate,
} from '../utils/sanitizer';

// Public WordPress REST list of an employer's own job posts (WP Job Openings plugin "awsm_job_openings", WP Job Manager
// "job-listings"/"job_listing", plus a fixed list of the employer-specific job post types seen in the wild). target = "host/<rest_base>", e.g. "example.com/awsm_job_openings". ONE GET per run:
// /wp-json/wp/v2/<rest_base>?per_page=100&_embed=1. More than 100 posts throws (never a silent truncation), a non-array
// body throws (never "0 jobs"). Nothing is invented: no salary, location only from WP Job Manager's _job_location meta.
// Probing note (20 Dec, singhi.com): some WordPress hosts behind Mod_Security answer 406 "Not Acceptable!" to a plain
// bot user agent on EVERY path, root included. A probe that reads that 406 as a dead board retires a live host. singhi.com
// was 406 on root, /careers/ and /current_openings alike, and 200 on root and /careers/ with browser-shaped headers, with
// only the configured target path (/current_openings, no slug) genuinely 404. Re-test a 406 with browser headers before
// calling a target dead, and treat "404 with an empty body that matches a bogus-path control on the same host" as a real 404.
export const WPJOBS_TARGET_RE = /^[a-z0-9-]+(\.[a-z0-9-]+)+\/(awsm_job_openings|career|career-post|career_job|careers|cbt_job|current-openings|current_openings|fm_job-openings|folks_job|hs_job|job|job-listings|job-management|job-opening|job-openings|job-opning|job-posting|job_listing|job_opening|jobpost|jobs|metley_job|notus_job|open_position|position|qfc_job|quiety_job|royal_job|talentora_job|vacancies|vacancy)$/;

function str(v: any): string {
  return typeof v === 'string' ? v.trim() : typeof v === 'number' ? String(v) : '';
}

export class WpJobsAdapter implements SourceAdapter {
  readonly type = 'wpjobs';

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const target = source.target.trim().toLowerCase();
    if (!WPJOBS_TARGET_RE.test(target)) throw new Error('wpjobs: bad target');
    const [host, restBase] = target.split('/');
    const url = `https://${host}/wp-json/wp/v2/${restBase}?per_page=100&_embed=1`;
    const res = await politeFetch(url);
    const totalPages = parseInt(res.headers.get('x-wp-totalpages') || '1', 10);
    const body: any = await res.json();
    if (!Array.isArray(body)) throw new Error('wpjobs: response is not a post list');
    if (totalPages > 1) throw new Error('wpjobs: more than 100 posts, pagination not supported');
    if (ctx?.report) ctx.report.pages.push({ index: 0, status: 'ok', httpStatus: 200, jobsReturned: body.length });

    const root = host.replace(/^www\./, '');
    const companyName = source.name.trim();
    const nowIso = new Date().toISOString();
    const slug = host.replace(/[^a-z0-9]+/g, '-');
    const seen = new Set<string>();
    const out: NormalizedJob[] = [];
    for (const p of body) {
      if (!p || typeof p !== 'object' || str(p.status) !== 'publish') continue;
      // WordPress sends titles HTML-escaped (&#038; &#8211; &amp;): decode them, the UI shows titles as plain text.
      const title = cleanText(stripHtml(str(p.title && p.title.rendered)));
      if (!title) continue;
      const meta = p.meta && typeof p.meta === 'object' ? p.meta : {};
      if (str(meta._filled) === '1') continue; // WP Job Manager: position filled
      const expiryRaw = str(meta.awsm_job_expiry); // WP Job Openings: "YYYY-MM-DD hh:mm:ss"
      const expiresAt = expiryRaw ? normalizeDate(expiryRaw.replace(' ', 'T')) : null;
      if (expiresAt && new Date(expiresAt).getTime() < Date.now()) continue;

      // Apply URL must be on the employer's own host (or a subdomain); a post without such a link is skipped.
      let applyUrl = '';
      try {
        const parsed = new URL(str(p.link));
        const h = parsed.hostname.toLowerCase();
        if (/^https?:$/.test(parsed.protocol) && (h === root || h === host || h.endsWith(`.${root}`))) applyUrl = parsed.toString();
      } catch { /* skipped below */ }
      if (!applyUrl) continue;
      const jobId = createHash('sha1').update(`${host}|${str(p.id) || applyUrl}`).digest('hex').slice(0, 16);
      if (seen.has(jobId)) continue;
      seen.add(jobId);

      const terms: any[] = ((p._embedded && p._embedded['wp:term']) || []).flat();
      const typeNames = terms.filter((t) => t && /type/.test(str(t.taxonomy))).map((t) => str(t.name)).filter(Boolean);
      const location = cleanText(stripHtml(str(meta._job_location))) || 'Unspecified';
      const remote = str(meta._remote_position) === '1' || detectRemote(title, location);
      out.push({
        source: 'wpjobs',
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
        job_type: observedEmploymentType(title, typeNames),
        seniority: detectSeniority(title),
        description: cleanAndTruncateDescription(str(p.content && p.content.rendered), DESCRIPTION_STORE_CHARS),
        descriptionFull: cleanDescriptionForExtraction(str(p.content && p.content.rendered)),
        apply_url: applyUrl,
        source_url: applyUrl,
        salary_text: null,
        salary_min: null,
        salary_max: null,
        currency: 'USD',
        salary_period: 'yearly',
        category: source.category || detectCategory(title, []),
        posted_at: normalizeDate(str(p.date_gmt) ? `${str(p.date_gmt)}Z` : str(p.date)),
        expires_at: expiresAt,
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
