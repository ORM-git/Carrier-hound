import { mapEmploymentType } from '../../src/lib/jobs/employmentTypeMap';
import { SourceAdapter } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchText } from '../utils/polite-fetch';
import { cleanText, cleanAndTruncateDescription, normalizeDate } from '../utils/sanitizer';

function parseXmlTag(xml: string, tag: string): string {
  const regex = new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/${tag}>`, 'i');
  const match = xml.match(regex);
  return match ? match[1].trim() : '';
}

// Documented feed values (https://developer.personio.de/docs/retrieving-open-job-positions):
// employmentType permanent | intern | trainee | freelance; schedule full-time | part-time;
// seniority entry-level | experienced | executive | student.
const SENIORITY: Record<string, 'entry' | 'director'> = { 'entry-level': 'entry', student: 'entry', executive: 'director' };
// 'experienced' has no single matching enum value (mid? senior?), so it is left absent rather than guessed.

export function personioJobType(employmentType: string, schedule: string): string | undefined {
  const e = employmentType.trim().toLowerCase();
  const s = schedule.trim().toLowerCase();
  if (e === 'intern' || e === 'trainee') return 'internship';
  if (e === 'freelance') return 'contract';
  if (s === 'full-time' || s === 'part-time') return s;
  if (e && e !== 'permanent') return mapEmploymentType(employmentType).job_type; // stated but undocumented value
  return undefined; // 'permanent' alone, or nothing stated: absent
}

/**
 * Honest rows: a field the feed does not state is absent (no 'Unspecified' location, no USD/yearly salary defaults
 * (the feed has no salary), no title-inferred seniority, job type, remote, country or category). NormalizedJob still
 * types location/remote/job_type as required; writing absent values is an owner follow-up (jobs.location is NOT NULL).
 */
export class PersonioAdapter implements SourceAdapter {
  readonly type = 'personio';

  async fetchJobs(source: SourceConfig): Promise<NormalizedJob[]> {
    const slug = source.target.trim().toLowerCase();
    let host = 'de';
    let xml = await politeFetchText(`https://${slug}.jobs.personio.de/xml`);

    // Fallback to .com domain if .de returns empty
    if (!xml || !xml.includes('<position')) {
      host = 'com';
      xml = await politeFetchText(`https://${slug}.jobs.personio.com/xml`);
    }

    if (!xml || !xml.includes('<position')) {
      return [];
    }

    const companyName = source.name.replace(/\s*\(Personio\)$/i, '').trim();
    const nowIso = new Date().toISOString();

    const positions: string[] = [];
    const posRegex = /<position[\s\S]*?<\/position>/gi;
    let match: RegExpExecArray | null;
    while ((match = posRegex.exec(xml)) !== null) {
      positions.push(match[0]);
    }

    return positions
      .map((posXml): NormalizedJob | null => {
        const id = parseXmlTag(posXml, 'id');
        const nameRaw = parseXmlTag(posXml, 'name');
        if (!id || !nameRaw) return null;

        // The documented detail link is https://{company}.jobs.personio.de/job/{id}; a .com board keeps its own host.
        const applyUrl = `https://${slug}.jobs.personio.${host}/job/${id}`;
        const row: Record<string, unknown> = {
          source: 'personio',
          source_type: 'ats',
          source_job_id: `${slug}-${id}`,
          title: cleanText(nameRaw),
          company: companyName,
          company_slug: slug,
          apply_url: applyUrl,
          source_url: applyUrl,
          discovered_at: nowIso,
          last_seen_at: nowIso,
          verified: true,
          verified_at: nowIso,
          is_active: true,
        };
        const office = cleanText(parseXmlTag(posXml, 'office'));
        if (office) row.location = office; // honest: no 'Unspecified'
        const jobType = personioJobType(parseXmlTag(posXml, 'employmentType'), parseXmlTag(posXml, 'schedule'));
        if (jobType) row.job_type = jobType;
        const seniority = SENIORITY[parseXmlTag(posXml, 'seniority').toLowerCase()];
        if (seniority) row.seniority = seniority;
        const descMatches = posXml.match(/<value[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/value>/gi) || [];
        const combinedDesc = descMatches
          .map((v) => v.replace(/<\/?value[^>]*>/gi, '').replace(/<!\[CDATA\[|\]\]>/gi, '').trim())
          .join('\n\n');
        const description = cleanAndTruncateDescription(combinedDesc, 4000);
        if (description) row.description = description;
        const postedAt = normalizeDate(parseXmlTag(posXml, 'createdAt'));
        if (postedAt) row.posted_at = postedAt;
        if (source.category) row.category = source.category;
        return row as unknown as NormalizedJob;
      })
      .filter((j): j is NormalizedJob => j !== null);
  }
}
