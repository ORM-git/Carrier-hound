/**
 * vendor-wiring-v1 glue: honest normalizers for the two vendors whose public feeds are documented (Recruitee, Personio).
 *
 * The existing adapters (scripts/adapters/{recruitee,personio}.ts) are not edited. They fill values the source never
 * states (currency 'USD', salary_period 'yearly', location 'Unspecified', title-based seniority/category, wall-clock
 * discovered_at/last_seen_at/verified_at) and miss documented fields (Recruitee locations[] and salary). This glue emits
 * only NormalizedJob keys whose value the feed states, each with evidence naming the feed path. A missing field is
 * left out. Pure: no network, no clock.
 */
import { cleanText, cleanAndTruncateDescription, normalizeDate } from '../utils/sanitizer';

export type Evidence = Record<string, string>;
export interface HonestRow {
  row: Record<string, unknown>;
  evidence: Evidence;
}
export interface Board {
  name: string;
  target: string;
}

// Identity comes from the board entry, not the feed; every other key must trace to a feed path.
export const IDENTITY_KEYS = ['source', 'source_type', 'source_job_id', 'company', 'company_slug'] as const;
const PERIODS: Record<string, 'yearly' | 'monthly' | 'hourly'> = { year: 'yearly', month: 'monthly', hour: 'hourly' };

function put(out: HonestRow, key: string, value: unknown, path: string): void {
  if (value === undefined || value === null || (typeof value === 'string' && value.trim() === '')) return;
  out.row[key] = value;
  out.evidence[key] = path;
}

function identity(source: string, board: Board, id: string | number): HonestRow {
  const slug = board.target.trim().toLowerCase();
  const out: HonestRow = { row: {}, evidence: {} };
  put(out, 'source', source, 'board entry type');
  put(out, 'source_type', 'ats', 'board entry type');
  put(out, 'source_job_id', `${slug}-${id}`, 'board target + feed id (same key as the existing adapter)');
  put(out, 'company', board.name, 'board entry name');
  put(out, 'company_slug', slug, 'board entry target');
  return out;
}

// ---- Recruitee: https://docs.recruitee.com/reference/offers ----------------------------------------------------------

export interface RecruiteeLocation { name?: string; city?: string; country?: string; country_code?: string }
export interface RecruiteeOffer {
  id: number;
  title?: string;
  careers_url?: string;
  published_at?: string;
  description?: string;
  remote?: boolean;
  locations?: RecruiteeLocation[];
  salary?: { min?: number | string; max?: number | string; period?: string; currency?: string } | null;
  [k: string]: unknown;
}

function num(v: unknown): number | null {
  const n = typeof v === 'number' ? v : typeof v === 'string' && v.trim() ? Number(v) : NaN;
  return Number.isFinite(n) && n > 0 ? n : null;
}

export function honestRecruitee(offer: RecruiteeOffer, board: Board): HonestRow | null {
  if (!offer || !offer.id || !offer.title || !offer.careers_url) return null; // no stated title or URL: no row
  const out = identity('recruitee', board, offer.id);
  put(out, 'title', cleanText(offer.title), 'offers[].title');
  put(out, 'apply_url', offer.careers_url, 'offers[].careers_url');
  put(out, 'source_url', offer.careers_url, 'offers[].careers_url');
  put(out, 'description', cleanAndTruncateDescription(offer.description, 4000), 'offers[].description');
  put(out, 'posted_at', offer.published_at ? normalizeDate(offer.published_at) : null, 'offers[].published_at');
  if (typeof offer.remote === 'boolean') put(out, 'remote', offer.remote, 'offers[].remote');
  const locs = (offer.locations || []).filter((l) => l && (l.name || l.city || l.country));
  if (locs.length) {
    const names = locs.map((l) => l.name || [l.city, l.country].filter(Boolean).join(', '));
    put(out, 'location', names.join('; '), 'offers[].locations[].name');
    const codes = [...new Set(locs.map((l) => (l.country_code || '').toUpperCase()).filter(Boolean))];
    if (codes.length === 1) put(out, 'country_code', codes[0], 'offers[].locations[].country_code');
  }
  // rule: an absent location stays absent (no default)
  const s = offer.salary;
  if (s && (num(s.min) !== null || num(s.max) !== null)) {
    put(out, 'salary_min', num(s.min), 'offers[].salary.min');
    put(out, 'salary_max', num(s.max), 'offers[].salary.max');
    put(out, 'currency', s.currency, 'offers[].salary.currency');
    const period = PERIODS[String(s.period || '').toLowerCase()];
    if (period) {
      put(out, 'salary_period', period, `offers[].salary.period (${s.period})`);
      put(out, 'salary_period_stated', true, 'offers[].salary.period');
    }
  }
  return out;
}

// ---- Personio: https://developer.personio.de/docs/retrieving-open-job-positions --------------------------------------

function tag(xml: string, name: string): string {
  const m = xml.match(new RegExp(`<${name}[^>]*>(?:<!\\[CDATA\\[)?([\\s\\S]*?)(?:\\]\\]>)?<\\/${name}>`, 'i'));
  return m ? m[1].trim() : '';
}

export function personioPositions(xml: string): string[] {
  return xml.match(/<position>[\s\S]*?<\/position>/gi) || [];
}

export function honestPersonio(positionXml: string, board: Board, host: 'de' | 'com' = 'de'): HonestRow | null {
  const id = tag(positionXml, 'id');
  const name = tag(positionXml, 'name');
  if (!id || !name) return null;
  const slug = board.target.trim().toLowerCase();
  const out = identity('personio', board, id);
  put(out, 'title', cleanText(name), 'position/name');
  // The docs give the detail link pattern https://{company}.jobs.personio.de/job/{id}; .com boards use the same path.
  const url = `https://${slug}.jobs.personio.${host}/job/${id}`;
  put(out, 'apply_url', url, 'documented detail link pattern + position/id');
  put(out, 'source_url', url, 'documented detail link pattern + position/id');
  put(out, 'location', cleanText(tag(positionXml, 'office')), 'position/office');
  const values = (positionXml.match(/<value[^>]*>(?:<!\[CDATA\[)?([\s\S]*?)(?:\]\]>)?<\/value>/gi) || [])
    .map((v) => v.replace(/<\/?value[^>]*>/gi, '').replace(/<!\[CDATA\[|\]\]>/gi, '').trim())
    .filter(Boolean);
  put(out, 'description', cleanAndTruncateDescription(values.join('\n\n'), 4000), 'position/jobDescriptions/jobDescription/value');
  const created = tag(positionXml, 'createdAt');
  put(out, 'posted_at', created ? normalizeDate(created) : null, 'position/createdAt');
  return out;
}

// Documented fields the glue reads, and documented fields it deliberately leaves for an owner mapping decision.
export const GLUE_FIELDS = {
  recruitee: {
    read: ['id', 'title', 'careers_url', 'description', 'published_at', 'remote', 'locations[].name|city|country|country_code', 'salary.min|max|currency|period'],
    leftForOwnerMapping: ['employment_type_code', 'experience_code', 'category_code', 'department', 'on_site', 'hybrid', 'requirements', 'close_at', 'tags'],
  },
  personio: {
    read: ['id', 'name', 'office', 'jobDescriptions/jobDescription/value', 'createdAt'],
    leftForOwnerMapping: ['employmentType', 'seniority', 'schedule', 'yearsOfExperience', 'department', 'recruitingCategory', 'subcompany', 'occupation', 'keywords'],
  },
} as const;
