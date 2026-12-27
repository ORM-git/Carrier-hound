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

/**
 * The two statuses a bot-user-agent rule uses, and nothing else.
 *
 * Measured 26 Dec 2026: irbureau.com and salary-hero.com answer HTTP 403 to `CareerMonkeBot/1.0` (the user agent
 * politeFetch sends) while serving their full post lists to a browser client, so the host is refusing the agent and
 * not the request. This adapter does not disguise the agent to get past that. The refusal is reported by name
 * instead, so a board we were refused can never read as an empty board - the failure mode this pipeline has spent
 * the week removing. Whether to ask those hosts to allow the bot, use a feed they publish, or drop the boards is a
 * decision for the owner; a header set is not a decision.
 *
 * Scope, stated so nobody reads it wider: this names the user-agent class of refusal. A Cloudflare managed
 * challenge answers 403 with `cf-mitigated: challenge` (measured on ats.rippling.com, 21 Dec) and is named the same
 * way here - it is a block either way, and it is not worked around either way.
 */
export const WPJOBS_UA_REFUSALS: ReadonlySet<number> = new Set([403, 406]);

/**
 * The error a refused board throws.
 *
 * The wording says what we can see - the host refused the agent - and not more. A plain 403 is not a detected
 * challenge, and calling it one asserts an intent we cannot read; only `challenge`/`blockKind`, carried from
 * politeFetch, say a challenge was actually recognised.
 */
export function wpjobsBlockError(status: number): Error {
  return new Error(`wpjobs: refused the agent (HTTP ${status})`);
}

/**
 * The refusal, carrying the classification politeFetch already made.
 *
 * `recordSourceOutcome` reads `err.challenge` (ingest.ts:2188), so an error built from scratch here would take a
 * Cloudflare-challenged board from "blocked" on main to "failed" with a message that says refused - the message and
 * the summary disagreeing about the same board. The flags are copied, never invented: whatever politeFetch did not
 * set stays unset, which is why a plain 403 is still a failure rather than a block.
 */
export function refusedAsBlock(status: number, cause: unknown): Error {
  const from = (cause || {}) as { challenge?: boolean; blockKind?: 'declared' | 'inferred' };
  return Object.assign(wpjobsBlockError(status), {
    httpStatus: status,
    challenge: from.challenge,
    blockKind: from.blockKind,
    cause,
  });
}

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
    // politeFetch retries a 403 itself (twice, with a challenge backoff) and then throws carrying `httpStatus`; a
    // stubbed or future caller may return a non-ok Response instead. Both are handled, so a refusal cannot reach the
    // JSON parse below and read as an empty board.
    let res: Response;
    try {
      res = await politeFetch(url);
    } catch (err: any) {
      const status = Number(err?.httpStatus);
      if (WPJOBS_UA_REFUSALS.has(status)) throw refusedAsBlock(status, err);
      throw err;
    }
    if (WPJOBS_UA_REFUSALS.has(res.status)) throw refusedAsBlock(res.status, null);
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
