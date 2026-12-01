import { SourceAdapter } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchText } from '../utils/polite-fetch';
import { cleanText, cleanAndTruncateDescription, detectCountryCode, normalizeDate } from '../utils/sanitizer';

function parseXmlTag(xml: string, tag: string): string {
  const regex = new RegExp(`<${tag}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/${tag}>`, 'i');
  const match = xml.match(regex);
  return match ? match[1].trim() : '';
}

/**
 * Honest rows: a field the feed does not state is absent (no 'Unspecified' location, no USD/yearly salary defaults,
 * no title-inferred seniority, job type, remote or category). remote is set only when tt:status says remote; a
 * country code only from a stated tt:country. NormalizedJob still types location/remote/job_type as required; writing
 * absent values is an owner follow-up (jobs.location is NOT NULL). The jobs.rss feed is not in any reachable
 * Teamtailor doc, so its field reading is unverified until a real sample exists.
 */
export class TeamtailorAdapter implements SourceAdapter {
  readonly type = 'teamtailor';

  async fetchJobs(source: SourceConfig): Promise<NormalizedJob[]> {
    const slug = source.target.trim().toLowerCase();
    const url = `https://${slug}.teamtailor.com/jobs.rss`;
    const xml = await politeFetchText(url);

    if (!xml || !xml.includes('<item')) {
      return [];
    }

    const companyName = source.name.replace(/\s*\(Teamtailor\)$/i, '').trim();
    const nowIso = new Date().toISOString();

    const items: string[] = [];
    const itemRegex = /<item[\s\S]*?<\/item>/gi;
    let match: RegExpExecArray | null;
    while ((match = itemRegex.exec(xml)) !== null) {
      items.push(match[0]);
    }

    return items
      .map((itemXml): NormalizedJob | null => {
        const titleRaw = parseXmlTag(itemXml, 'title');
        const link = parseXmlTag(itemXml, 'link') || parseXmlTag(itemXml, 'guid');
        if (!titleRaw || !link) return null;

        const guid = parseXmlTag(itemXml, 'guid') || link;
        // Derive unique job ID from guid or path
        const idMatch = link.match(/\/jobs\/([0-9a-zA-Z-]+)/);
        const jobId = idMatch ? idMatch[1] : guid.replace(/[^a-zA-Z0-9-]/g, '-').slice(-32);

        const row: Record<string, unknown> = {
          source: 'teamtailor',
          source_type: 'ats',
          source_job_id: `${slug}-${jobId}`,
          title: cleanText(titleRaw),
          company: companyName,
          company_slug: slug,
          apply_url: link,
          source_url: link,
          discovered_at: nowIso,
          last_seen_at: nowIso,
          verified: true,
          verified_at: nowIso,
          is_active: true,
        };
        const city = parseXmlTag(itemXml, 'tt:city') || parseXmlTag(itemXml, 'city');
        const country = parseXmlTag(itemXml, 'tt:country') || parseXmlTag(itemXml, 'country');
        const location = cleanText([city, country].filter(Boolean).join(', '));
        if (location) row.location = location; // honest: no 'Unspecified'
        if (country) {
          const code = detectCountryCode(country); // translation of the stated country, never of free text
          if (code) row.country_code = code;
        }
        const status = (parseXmlTag(itemXml, 'tt:status') || parseXmlTag(itemXml, 'status')).toLowerCase();
        if (status === 'remote') {
          row.remote = true;
          row.remote_scope = 'remote';
        }
        const description = cleanAndTruncateDescription(parseXmlTag(itemXml, 'description'), 4000);
        if (description) row.description = description;
        const postedAt = normalizeDate(parseXmlTag(itemXml, 'pubDate'));
        if (postedAt) row.posted_at = postedAt;
        if (source.category) row.category = source.category;
        return row as unknown as NormalizedJob;
      })
      .filter((j): j is NormalizedJob => j !== null);
  }
}
