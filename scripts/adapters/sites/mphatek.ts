import type { NormalizedJob } from '../../types';
import { cleanText, detectRemote, detectJobType, detectCategory, detectSeniority, detectRemoteEligibility } from '../../utils/sanitizer';
import { jobId, squash } from './common';
import type { SiteAdapter } from './types';

/**
 * mPHATEK (mphatek.com/careers.html) - a hand-written static careers page.
 *
 * The whole board is one `<script type="application/json" id="jobs-data">` block the owner edits by hand:
 * { defaultEmail, jobs: [{ title, experience, experienceMin, location, noticePeriod, jdFile, skillsLabel, skills }] }.
 * There is no per-role URL and no ATS. The application goes by email, so the row carries the careers page as
 * its apply URL (that is where the mailto lives) and the address the page prints in the description, the same
 * convention careerspage uses for an email application.
 *
 * The block is the only source of truth here: if it is missing, not JSON, or lists no titled job, this throws.
 */

const SITE = 'mphatek';
const PAGE = 'https://mphatek.com/careers.html';

interface MphatekJob {
  title?: string;
  experience?: string;
  location?: string;
  noticePeriod?: string;
  jdFile?: string;
  skills?: string;
  skillsLabel?: string;
}

export function parseMphatek(html: string, pageUrl: string = PAGE): NormalizedJob[] {
  const block = /<script[^>]*\bid=["']jobs-data["'][^>]*>([\s\S]*?)<\/script>/i.exec(html);
  if (!block) throw new Error('jobs-data block not found');
  let data: { defaultEmail?: string; jobs?: MphatekJob[] };
  try {
    data = JSON.parse(block[1]);
  } catch {
    throw new Error('jobs-data block is not valid JSON');
  }
  if (!Array.isArray(data?.jobs)) throw new Error('jobs-data has no jobs array');
  const email = typeof data.defaultEmail === 'string' && /@/.test(data.defaultEmail) ? data.defaultEmail.trim() : null;
  const rows = data.jobs.filter((j) => j && typeof j.title === 'string' && j.title.trim().length > 0);
  if (rows.length === 0) throw new Error('jobs-data lists no titled job');

  const nowIso = new Date().toISOString();
  return rows.map((j) => {
    const title = cleanText(squash(j.title!));
    const location = j.location ? squash(j.location) : 'Unspecified';
    const remote = detectRemote(title, location);
    const lines: string[] = [];
    if (j.experience) lines.push(`Experience: ${squash(j.experience)}`);
    if (j.noticePeriod) lines.push(`Notice period: ${squash(j.noticePeriod)}`);
    if (j.skills) lines.push(`${j.skillsLabel ? squash(j.skillsLabel) : 'Skills'}: ${squash(j.skills)}`);
    if (email) lines.push(`Apply: email your CV to ${email}`);
    return {
      source: SITE,
      source_type: 'direct',
      source_job_id: jobId(SITE, title.toLowerCase(), location.toLowerCase()),
      title,
      company: 'mPHATEK Systems',
      company_slug: 'mphatek',
      location,
      country_code: null,
      remote,
      remote_scope: remote ? 'remote' : 'onsite',
      remote_eligibility: detectRemoteEligibility(location, remote),
      job_type: detectJobType(title, ''),
      seniority: detectSeniority(title),
      description: lines.join('\n'),
      apply_url: pageUrl,
      source_url: pageUrl,
      salary_text: null,
      salary_min: null,
      salary_max: null,
      currency: 'INR',
      salary_period: 'yearly',
      category: detectCategory(title, []),
      posted_at: null,
      discovered_at: nowIso,
      last_seen_at: nowIso,
      verified: true,
      verified_at: nowIso,
      is_active: true,
    };
  });
}

export const mphatekSite: SiteAdapter = {
  key: SITE,
  company: 'mPHATEK Systems',
  url: PAGE,
  fixture: 'mphatek-careers.html',
  parse: parseMphatek,
};
