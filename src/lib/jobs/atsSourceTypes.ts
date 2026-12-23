/**
 * Canonical classification of source types.
 *
 * An employer ATS source is one board that belongs to a single named employer and is read from
 * that employer's own applicant-tracking tenant. Those sources are authoritative: their jobs
 * outrank aggregator rows, they get a company record, and their boards carry health and
 * disappearance tracking (see scripts/ingest.ts).
 *
 * Aggregator feeds (Remotive, Arbeitnow, RemoteOK, We Work Remotely) and the generic site
 * scrapers (jsonld, htmllist, embeddedjson, jsonapi, wpjobs, custom_rss) are deliberately not in
 * this list. The 605 generic-scraper boards are single-employer careers pages and belong to the
 * same defect class; they are out of scope here because their targets are page URLs rather than a
 * board token, so their health, robots and expiry semantics are different. That is the next step,
 * not a judgement that they are not employer pages.
 *
 * Keep this list as the single source of truth. Ingest, source priority and the board health path
 * all read it, so a newly registered adapter cannot end up treated as an aggregator by one of them
 * and as an employer board by another.
 */
export const EMPLOYER_ATS_SOURCE_TYPES = [
  'greenhouse',
  'lever',
  'ashby',
  'smartrecruiters',
  'recruitee',
  'workable',
  'breezy',
  'teamtailor',
  'personio',
  'bamboohr',
  'join',
  'gem',
  'keka',
  'zoho_recruit',
  'jazzhr',
  'rippling',
  'eightfold',
  'oracle',
  'pinpoint',
  'icims',
  'successfactors',
  'kula',
  'comeet',
  'paylocity',
  'manatal',
  'careerplug',
  'softgarden',
  'greythr',
  'freshteam',
  'recruiterbox',
] as const;

export type EmployerAtsSourceType = (typeof EMPLOYER_ATS_SOURCE_TYPES)[number];

const EMPLOYER_ATS_SOURCE_TYPE_SET: ReadonlySet<string> = new Set(EMPLOYER_ATS_SOURCE_TYPES);

/** True when the source type is one employer's own ATS board. Case and padding insensitive. */
export function isEmployerAtsSourceType(type?: string | null): boolean {
  if (!type) return false;
  return EMPLOYER_ATS_SOURCE_TYPE_SET.has(type.toLowerCase().trim());
}

/**
 * Careers pages read by the generic scrapers. Each target is one employer's own page and the adapter names every job
 * after the source, so the source has one company; the aggregator feeds (RemoteOK, Arbeitnow, We Work Remotely) do
 * not and must never be added here - one company id would be written onto jobs from hundreds of employers.
 */
export const SINGLE_EMPLOYER_PAGE_SOURCE_TYPES = ['jsonld', 'htmllist', 'embeddedjson', 'jsonapi', 'wpjobs', 'careerspage'] as const;

const SINGLE_EMPLOYER_PAGE_SOURCE_TYPE_SET: ReadonlySet<string> = new Set(SINGLE_EMPLOYER_PAGE_SOURCE_TYPES);

/** True when the source is one employer's careers page read by a generic scraper. */
export function isSingleEmployerPageSourceType(type?: string | null): boolean {
  return Boolean(type) && SINGLE_EMPLOYER_PAGE_SOURCE_TYPE_SET.has(String(type).toLowerCase().trim());
}

/** Whether two employer names are the same name, ignoring case, accents and punctuation. */
export function sameEmployerName(a?: string | null, b?: string | null): boolean {
  const left = slugifyName(a);
  return left !== '' && left === slugifyName(b);
}

/**
 * Display labels that appear as a trailing parenthetical on board config names, e.g.
 * "Acme (Greenhouse)". Only an exact trailing label is stripped; a real parenthetical such as
 * "Acme (India)" is left alone.
 */
const BOARD_NAME_TYPE_LABELS = [
  'Greenhouse',
  'Lever',
  'Ashby',
  'SmartRecruiters',
  'Recruitee',
  'Workable',
  'Breezy',
  'Teamtailor',
  'Personio',
  'BambooHR',
  'Join',
  'Gem',
  'Keka',
  'Zoho Recruit',
  'JazzHR',
  'Rippling',
  'Eightfold',
  'Oracle',
  'Pinpoint',
  'iCIMS',
  'SuccessFactors',
  'Kula',
  'Comeet',
  'Paylocity',
  'Manatal',
  'CareerPlug',
  'Softgarden',
];

function escapeForRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const BOARD_NAME_TYPE_SUFFIX = new RegExp(
  `\\s*\\((?:${BOARD_NAME_TYPE_LABELS.map(escapeForRegExp).join('|')})\\)$`,
  'i'
);

/** The board's employer name without a trailing ATS label: "Acme (Greenhouse)" -> "Acme". */
export function stripBoardTypeSuffix(name?: string | null): string {
  if (!name) return '';
  return name.replace(BOARD_NAME_TYPE_SUFFIX, '').trim();
}

/** A plain slug: letters, digits, underscore and hyphen, starting with a letter or digit. */
const BOARD_SLUG_SHAPE = /^[A-Za-z0-9][A-Za-z0-9_-]*$/;

function slugifyName(text?: string | null): string {
  if (!text) return '';
  return text
    .normalize('NFKD')
    .replace(/[\u0300-\u036f]/g, '') // accents drop out instead of splitting the word
    .toLowerCase()
    .trim()
    .replace(/[\u2010-\u2015]/g, ' ') // dashes separate words, they do not join them
    .replace(/[^\w\s-]/g, ' ')
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/**
 * The slug a board's company would be inserted with.
 *
 * Most ATS targets already are a slug ("acme"), and that stays the company slug. 834 boards carry
 * a host, a path or a site key instead (Oracle "host.fa.us2.oraclecloud.com:CX", Comeet
 * "checkmarx/C0.008", Zoho "acme.zohorecruit.in", 70 dotted ashby targets), which is not usable as
 * a company slug, so those derive one from the employer name.
 *
 * This is the insert slug only. Resolution looks the raw board target up first, because discovery
 * creates a company with slug = target for every board it finds; see getOrCreateCompany in
 * scripts/ingest.ts.
 */
export function boardCompanySlug(
  target?: string | null,
  companyName?: string | null
): string {
  const t = (target || '').trim();
  if (t && BOARD_SLUG_SHAPE.test(t)) return t;
  const fromName = slugifyName(companyName);
  return fromName || t;
}
