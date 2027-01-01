/**
 * Canonical classification of source types.
 *
 * An employer ATS source is one board that belongs to a single named employer and is read from
 * that employer's own applicant-tracking tenant. Those sources are authoritative: their jobs
 * outrank aggregator rows, they get a company record, and their boards carry health and
 * disappearance tracking (see scripts/ingest.ts).
 *
 * Aggregator feeds (Remotive, Arbeitnow, RemoteOK, We Work Remotely) and the generic site
 * scrapers (jsonld, htmllist, embeddedjson, jsonapi, wpjobs) are deliberately not in this list.
 * The generic-scraper boards are single-employer careers pages; they are out of scope HERE because
 * their targets are page URLs rather than a board token, so their health, robots and expiry
 * semantics are different. That was never a judgement that they are not employer pages, and the
 * company resolve now asks the other question directly: see EMPLOYER_CAREERS_PAGE_SOURCE_TYPES and
 * isEmployerBoardSourceType below.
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
 * Employer careers pages read by the generic site scrapers (1 Jan 2027).
 *
 * These are not ATS tenants: a board's target is a page URL rather than a board token, which is why they stay out of
 * EMPLOYER_ATS_SOURCE_TYPES. They are still one employer's own careers page, and the name on that page is the
 * employer's name, so a company row derived from it is a company row and not a guess. This list is that second half of
 * the population, and it exists for one question: may the company resolve create a company row from this source's
 * name?
 *
 * The aggregator feeds (remotive, arbeitnow, remoteok, weworkremotely) and jobspy are deliberately absent. Their
 * `company` field is a per-job employer name harvested from a feed, not the employer whose board this is, so creating
 * a companies row from it is how the companies table fills with rows that are not employers here. Those feeds resolve
 * on the python lane instead (scripts/scraper/engine.py sync_companies), which is not type-gated.
 *
 * This is the wired set as of 1 Jan 2027 (htmllist 371 boards, wpjobs 201, jsonld 78, careerspage 28, embeddedjson 10,
 * jsonapi 7). A newly registered generic adapter must be added here, exactly as a new ATS adapter must be added above,
 * or it resolves no company.
 */
export const EMPLOYER_CAREERS_PAGE_SOURCE_TYPES = [
  'jsonld',
  'htmllist',
  'careerspage',
  'embeddedjson',
  'jsonapi',
  'wpjobs',
] as const;

export type EmployerCareersPageSourceType = (typeof EMPLOYER_CAREERS_PAGE_SOURCE_TYPES)[number];

const EMPLOYER_CAREERS_PAGE_SOURCE_TYPE_SET: ReadonlySet<string> = new Set(EMPLOYER_CAREERS_PAGE_SOURCE_TYPES);

/** True when the source type is one employer's own careers page read by a generic scraper. Case and padding insensitive. */
export function isEmployerCareersPageSourceType(type?: string | null): boolean {
  if (!type) return false;
  return EMPLOYER_CAREERS_PAGE_SOURCE_TYPE_SET.has(type.toLowerCase().trim());
}

/**
 * True when a source is one employer's own board or careers page - the population whose `name` is the employer's name,
 * so the only population the company resolve may create a company row from.
 *
 * This is deliberately NOT isEmployerAtsSourceType widened in place. Three other decisions read the ATS predicate and
 * must keep reading it: source priority (scripts/ingest.ts:4977), the cross-source dedupe that drops feed jobs already
 * covered by an ATS row (:5518), and board-failure counting (:6026). Only the company resolve asks this question.
 */
export function isEmployerBoardSourceType(type?: string | null): boolean {
  return isEmployerAtsSourceType(type) || isEmployerCareersPageSourceType(type);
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
