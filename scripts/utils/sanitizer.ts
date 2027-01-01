import { normalizeDateWithProvenance, padTrailingOffset, resolveNamedZone } from '@/lib/jobs/dateProvenance';
import { COUNTRY_REMOTE_ANYWHERE_CODE } from '@/lib/countries';
/**
 * Text and metadata sanitization & normalization utilities
 */

/**
 * Removes <script> and <style> blocks together with their contents.
 *
 * Shared by stripHtml and cleanAndTruncateDescription so the two agree about what "strip" means: before this,
 * stripHtml removed only the tags and left the code behind, so "<script>alert(1)</script>x" became "alert(1) x"
 * while cleanAndTruncateDescription returned "x". A block whose closing tag is missing is left alone on purpose -
 * dropping the rest of a description because of one stray "<script" would lose more than it protects.
 */
function stripScriptAndStyleBlocks(html: string): string {
  return html
    .replace(/<script\b[^<]*(?:(?!<\/script>)<[^<]*)*<\/script>/gi, '')
    .replace(/<style\b[^<]*(?:(?!<\/style>)<[^<]*)*<\/style>/gi, '');
}

/**
 * Strips HTML tags and unescapes common HTML entities into clean plain text.
 */
export function stripHtml(input: string | null | undefined): string {
  if (!input) return '';
  let text = stripScriptAndStyleBlocks(input);

  // Replace block elements and <br> with newlines
  text = text.replace(/<(?:br|\/p|\/div|\/li|h[1-6]|\/h[1-6])\s*\/?>/gi, '\n');

  // Strip all other HTML tags
  text = text.replace(/<[^>]+>/g, ' ');

  // Decode common HTML entities
  text = text
    .replace(/&nbsp;/gi, ' ')
    .replace(/&amp;/gi, '&')
    .replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>')
    .replace(/&quot;/gi, '"')
    .replace(/&#39;/gi, "'")
    .replace(/&apos;/gi, "'")
    .replace(/&#x2F;/gi, '/')
    .replace(/&#(\d+);/g, (_, dec) => String.fromCharCode(parseInt(dec, 10)))
    .replace(/&#x([0-9a-f]+);/gi, (_, hex) => String.fromCharCode(parseInt(hex, 16)));

  // Normalize consecutive whitespace and carriage returns
  text = text.replace(/\r\n/g, '\n').replace(/\r/g, '\n');
  text = text.replace(/[ \t]+/g, ' ');
  text = text.replace(/\n\s*\n\s*\n+/g, '\n\n');

  return text.trim();
}

/**
 * Trims and limits text length safely.
 */
/** SuccessFactors boards put the employer's internal grade in front of the title - "P2 Associate Manager - RiskOps",
 *  "P4 Key Account Manager - Sales". It is a payroll band, not part of the job's name, and a reader sees it as noise.
 *
 *  The guard is the word AFTER the prefix, not the prefix itself: "P6 EPPM Developer" is a product code that belongs to
 *  the title, and stripping it would rename the job. Only a grade prefix followed by a role or a seniority qualifier is
 *  a grade prefix. The caller scopes this to SuccessFactors, because the same letters on another board can mean
 *  something else entirely (a "P2 Mechanic" on a BambooHR board is a mechanic, not a band 2).
 */
const SF_GRADE_NEXT_WORDS = new Set<string>([
  // roles
  'manager', 'engineer', 'developer', 'analyst', 'lead', 'director', 'specialist', 'consultant', 'associate',
  'assistant', 'deputy', 'head', 'officer', 'executive', 'architect', 'designer', 'administrator', 'coordinator',
  'technician', 'mechanic', 'intern', 'sales',
  // qualifiers that can stand between the grade and the role: "P4 Key Account Manager", "P5 Senior Key Account Manager"
  'senior', 'junior', 'key', 'principal', 'staff', 'chief',
]);

export function stripSuccessFactorsGradePrefix(title: string | null | undefined, sourceType?: string | null): string {
  const text = (title ?? '').trim();
  if (!text) return '';
  if (sourceType && sourceType !== 'successfactors') return text;
  const match = /^P\d+\s+(.*)$/i.exec(text);
  if (!match) return text;
  const rest = match[1].trim();
  if (!rest) return text;
  const next = rest.split(/\s+/)[0].toLowerCase().replace(/[^a-z]/g, '');
  if (!SF_GRADE_NEXT_WORDS.has(next)) return text;
  return rest;
}

export function cleanText(input: string | null | undefined, maxLength?: number): string {
  if (!input) return '';
  const cleaned = input.trim();
  if (maxLength === undefined || maxLength === null) return cleaned;
  // maxLength is a real cap: the returned string, ellipsis included, is never longer than it. 0 is a real zero, and
  // so is anything else that cannot describe a length - a caller that wants no limit passes nothing. Before this,
  // maxLength 5 returned 8 characters (slice then append "...") and maxLength 0 meant "unlimited".
  if (!Number.isFinite(maxLength) || maxLength <= 0) return '';
  if (cleaned.length <= maxLength) return cleaned;
  if (maxLength <= 3) return cleaned.slice(0, maxLength); // no room for an ellipsis
  return cleaned.slice(0, maxLength - 3).trimEnd() + '...';
}

/**
 * Half of a surrogate pair with no partner. JSON.stringify escapes it as \udXXX, and Postgres refuses the whole request
 * body with "invalid input syntax for type json", so one such row loses its batch. Whole pairs never match.
 */
const LONE_SURROGATE = /[\ud800-\udbff](?![\udc00-\udfff])|(?<![\ud800-\udbff])[\udc00-\udfff]/g;

/** `text` cut to `maxChars` with a "..." marker, or cut bare where the marker itself would not fit beside any text. */
function truncateWithMarker(text: string, maxChars: number): string {
  if (maxChars <= 3) return dropLoneSurrogates(text.slice(0, Math.max(0, maxChars)));
  // The cut can split a pair, so the half it leaves behind is dropped after it, not before.
  return dropLoneSurrogates(text.slice(0, maxChars - 3)).trim() + '...';
}
function dropLoneSurrogates(text: string): string {
  return text.replace(LONE_SURROGATE, '');
}

/**
 * Strips HTML, scripts, and extra whitespace, strictly capping at maxChars (default DESCRIPTION_STORE_CHARS).
 * Prevents bloated database storage for 100k jobs scale.
 */
export function cleanAndTruncateDescription(raw: string | null | undefined, maxChars = DESCRIPTION_STORE_CHARS): string | null {
  if (!raw || !raw.trim()) return null;
  // Remove script and style blocks with their contents, then strip the remaining markup
  const text = dropLoneSurrogates(stripHtml(stripScriptAndStyleBlocks(raw)));
  if (!text) return null;
  // Measured 22 Dec 2026: bamboohr kintiga, koltin and euna plus workable huzzle all truncated at 3,997 in the middle of
  // an emoji, and every fire lost those boards' whole batch - 102 rows in one fire - while the jobs reported success. A
  // description that is a code unit shorter is not a loss; a batch that cannot be written at all is.
  if (text.length > maxChars) return truncateWithMarker(text, maxChars);
  return text;
}

/**
 * Detects role seniority level matching database enum/check constraint.
 * Supported: 'entry' | 'mid' | 'senior' | 'staff' | 'lead' | 'director' | 'unknown'
 *
 * V2 Rules Alignment:
 * - director: only matches director, vp, vice president, head of, chief [X] officer, cto, cpo, ceo, cfo, executive director.
 *   Bare "executive", "Account Executive", and "Executive Assistant" are excluded.
 * - staff: matches staff, principal, distinguished.
 *   Excludes blocklisted non-tech/institutional roles: chief of staff, member of technical staff,
 *   nurse, accountant, fellow, fellowship, teacher, teaching, school, professor, attorney,
 *   transaction principal, principal (school), staff writer.
 *   Counsel, TPM, recruiter, UX researcher remain staff.
 * - senior: matches senior, sr, sr., level 3, sde 3, sde iii, software engineer iii BEFORE manager/lead.
 *   Mistakes removed: "specialist", "expert", bare "iii/iv", and bare "l3".
 * - mid management exemptions: "associate manager" and "assistant manager" map to 'mid' before manager/lead.
 * - lead: matches manager and contextual/role-word lead, excluding "lead gen", "lead generation", "leads", "lead capture".
 * - mid: matches mid-level, intermediate, level 2, l2, sde 2, sde ii, software engineer ii, and bare mid excluding "Mid-Market".
 * - entry: matches intern, internship, fresher, graduate, trainee, apprentice, junior, jr., level 1, l1, sde 1, and associate (excluding account/sales/consulting executives).
 *   "Data Entry" is strictly excluded from matching entry.
 * - unknown: default fallback.
 */
/**
 * What we STORE per posting.
 *
 * Raised from 4,000 to 16,000 on 24 Dec 2026, the owner's decision. Measured on 1,557 live postings: p50 4,956,
 * p95 8,209, p99 9,661, max 14,469 characters. 75.9% of postings were over the old 4,000, so most of the corpus was
 * a cut rather than a posting, and the requirement that a reader came for was frequently the part that was gone.
 * 16,000 covers the observed tail and cuts only a pathological page.
 *
 * Storage cost, stated: 4,000 kept job_descriptions under ~2.1 GB for ~710k rows, so the ceiling is now ~8.4 GB.
 * That is a ceiling and not a forecast - the p50 body is 4,956, and only the tail approaches the cap.
 */
export const DESCRIPTION_STORE_CHARS = 16000;

/**
 * What extraction may READ per posting. Deliberately larger than what we store, and only a safety
 * bound: measured 22 Dec on 37 live postings, full text is p50 3,846, p90 9,761, max 29,429 chars, and
 * 8-18% of the postings that hit the stored cap name a technology only past it. The cap belongs on
 * storage, not on what the parser is allowed to see.
 *
 * 20,000 while we store 16,000, for the same reason the old pair was 12,000 against 4,000: the parser is allowed to
 * see what storage does not keep, so the invariant stays "extraction reads more than we store" rather than becoming
 * an equality that would quietly forbid it. The measured maximum body is 14,469, so in practice the two agree on
 * every posting we have seen and the headroom is for the page we have not.
 */
export const DESCRIPTION_EXTRACT_MAX_CHARS = 20000;

/**
 * The cleaned body at extraction length: same cleaning as cleanAndTruncateDescription, no storage cap.
 * Callers keep storing cleanAndTruncateDescription(raw) exactly as today; this value is carried
 * alongside as `descriptionFull` and is used only to derive skills and stated years.
 */
export function cleanDescriptionForExtraction(
  raw: string | null | undefined,
  maxChars = DESCRIPTION_EXTRACT_MAX_CHARS
): string | null {
  if (!raw || !raw.trim()) return null;
  const text = dropLoneSurrogates(stripHtml(stripScriptAndStyleBlocks(raw)));
  if (!text) return null;
  return text.length <= maxChars ? text : truncateWithMarker(text, maxChars);
}

/**
 * What the write path should store for a seniority answer (27 Dec 2026).
 *
 * `detectSeniority` returns the literal 'unknown' when a title states no level, and every write site passed that
 * straight through - two of them as `j.seniority || 'unknown'`, and the column itself carried DEFAULT 'unknown'. So
 * 66.7% of active rows store a string that means "no answer" and every downstream count reads it as data: seniority
 * looked like 100% coverage carrying 34% real levels, when the honest figure is 33% coverage and 67% absent.
 *
 * 'unknown' is not a level, it is the absence of one, so it is written as NULL. The column is nullable and the
 * canonical `seniority_level` column already works this way.
 */
export function seniorityForWrite(
  value: string | null | undefined
): 'entry' | 'mid' | 'senior' | 'staff' | 'lead' | 'director' | null {
  if (!value || typeof value !== 'string') return null;
  const v = value.trim().toLowerCase();
  if (v === '' || v === 'unknown') return null;
  if (v === 'entry' || v === 'mid' || v === 'senior' || v === 'staff' || v === 'lead' || v === 'director') return v;
  // A value outside the vocabulary is not a level either. Storing it would be the same mistake in a new shape.
  return null;
}

export function detectSeniority(title: string = ''): 'entry' | 'mid' | 'senior' | 'staff' | 'lead' | 'director' | 'unknown' {
  if (!title || typeof title !== 'string') return 'unknown';
  const t = title.trim();

  // 1. Director & Executive level
  // Matches: director, vp, vice president, head of, chief [X] officer, cto, cpo, ceo, cfo, coo, ciso, executive director.
  // EXCLUDES: bare "executive", "Account Executive", "Sales Executive", "Executive Assistant", "CRO" (e.g. CRO Specialist).
  if (
    /\b(director|vp|vice president|head of|executive director)\b/i.test(t) ||
    /\bchief\s+[a-z]+\s+officer\b/i.test(t) ||
    (/\bchief\b/i.test(t) && /\b(executive|technology|operating|financial|information|product|revenue|marketing)\b/i.test(t)) ||
    /\b(cto|cpo|ceo|cfo|coo|ciso)\b/i.test(t)
  ) {
    if (!/\bexecutive assistant\b/i.test(t) || /\b(director|vp|vice president)\b/i.test(t)) {
      return 'director';
    }
  }

  // 2. Staff & Principal level
  // Matches: staff, principal, distinguished.
  // EXCLUDES: Blocklisted non-tech/institutional roles:
  // - chief of staff, member of technical staff
  // - nurse, accountant, fellow, fellowship, teacher, teaching, school, professor, attorney
  // - "transaction principal", "principal (school)", "staff writer"
  // Note: "Principal Counsel", "Staff Technical Program Manager", "Staff UX Researcher",
  // "Principal Threat Researcher", "Senior Staff Program Manager", "Principal Recruiter" remain 'staff'.
  if (
    /\b(staff|principal|distinguished)\b/i.test(t) &&
    !/\b(chief of staff|member of technical staff|nurses?|accountants?|fellows?|fellowships?|teachers?|teaching|schools?|professors?|attorneys?|transaction principal|staff writer)\b/i.test(t) &&
    !/\bprincipal\s*\(\s*school\s*\)/i.test(t)
  ) {
    return 'staff';
  }

  // 3. Senior level (BEFORE manager/lead)
  // "Senior" wins over manager (Senior Engineering Manager -> senior) and account executive.
  // Removed mistakes: specialist, expert, bare iii/iv, bare l3.
  if (/\b(senior|sr\.?|level 3|sde 3|sde iii|software engineer iii)\b/i.test(t)) {
    return 'senior';
  }

  // 4. Mid-level management exemptions
  // Associate Manager and Assistant Manager win over general manager -> 'mid'
  if (/\b(associate manager|assistant manager)\b/i.test(t)) {
    return 'mid';
  }

  // 5. Manager titles & contextual role Leads -> 'lead'
  // EXCLUDES: "Lead Generation", "Lead Gen", "Leads", "Lead Capture".
  const isManager = /\b(manager|general manager)\b/i.test(t);
  const isRoleLead = (
    /(^|[,\-\/:|]\s*)lead\b/i.test(t) ||
    /\blead($|[,\-\/:|])/i.test(t) ||
    /\b(team lead|tech lead|engineering lead|product lead|shift lead|alliance lead|lead engineer|lead developer|lead architect|lead data scientist)\b/i.test(t)
  );
  const isLeadGen = /\b(lead gen(eration)?|leads|lead capture)\b/i.test(t);

  if ((isManager || isRoleLead) && !isLeadGen) {
    return 'lead';
  }

  // 6. Mid level (explicit mid / intermediate)
  // EXCLUDES: "Mid-Market" (e.g. "Sales Manager, Mid-Market - APAC" must not match mid).
  if (
    /\b(mid-level|intermediate|level 2|l2|sde 2|sde ii|software engineer ii)\b/i.test(t) ||
    (/\bmid\b/i.test(t) && !/\bmid-?market\b/i.test(t))
  ) {
    return 'mid';
  }

  // 7. Entry level & Internships
  // EXCLUDES: "Data Entry" (Data Entry Clerk -> unknown).
  // EXCLUDES: Sales/Account/Consulting Executives when matching "associate".
  if (/\b(intern|internship|fresher|graduate|grad|trainee|apprentice|co-op|campus|new grad)\b/i.test(t)) {
    return 'entry';
  }
  if (
    (/\b(junior|entry|entry-level|jr\.?|level 1|l1|sde 1|sde i|software engineer i)\b/i.test(t) ||
     (/\bassociate\b/i.test(t) && !/\b(account executive|sales executive|consulting executive)\b/i.test(t))) &&
    !/\bdata entry\b/i.test(t)
  ) {
    return 'entry';
  }

  // 8. Default unranked roles to unknown
  return 'unknown';
}

/**
 * Valid ISO 3166-1 alpha-2 2-letter country code set
 */
export const ISO_ALPHA2_CODES = new Set([
  'AD', 'AE', 'AF', 'AG', 'AI', 'AL', 'AM', 'AO', 'AQ', 'AR', 'AS', 'AT', 'AU', 'AW', 'AX', 'AZ',
  'BA', 'BB', 'BD', 'BE', 'BF', 'BG', 'BH', 'BI', 'BJ', 'BL', 'BM', 'BN', 'BO', 'BQ', 'BR', 'BS',
  'BT', 'BV', 'BW', 'BY', 'BZ', 'CA', 'CC', 'CD', 'CF', 'CG', 'CH', 'CI', 'CK', 'CL', 'CM', 'CN',
  'CO', 'CR', 'CU', 'CV', 'CW', 'CX', 'CY', 'CZ', 'DE', 'DJ', 'DK', 'DM', 'DO', 'DZ', 'EC', 'EE',
  'EG', 'EH', 'ER', 'ES', 'ET', 'FI', 'FJ', 'FK', 'FM', 'FO', 'FR', 'GA', 'GB', 'GD', 'GE', 'GF',
  'GG', 'GH', 'GI', 'GL', 'GM', 'GN', 'GP', 'GQ', 'GR', 'GS', 'GT', 'GU', 'GW', 'GY', 'HK', 'HM',
  'HN', 'HR', 'HT', 'HU', 'ID', 'IE', 'IL', 'IM', 'IN', 'IO', 'IQ', 'IR', 'IS', 'IT', 'JE', 'JM',
  'JO', 'JP', 'KE', 'KG', 'KH', 'KI', 'KM', 'KN', 'KP', 'KR', 'KW', 'KY', 'KZ', 'LA', 'LB', 'LC',
  'LI', 'LK', 'LR', 'LS', 'LT', 'LU', 'LV', 'LY', 'MA', 'MC', 'MD', 'ME', 'MF', 'MG', 'MH', 'MK',
  'ML', 'MM', 'MN', 'MO', 'MP', 'MQ', 'MR', 'MS', 'MT', 'MU', 'MV', 'MW', 'MX', 'MY', 'MZ', 'NA',
  'NC', 'NE', 'NF', 'NG', 'NI', 'NL', 'NO', 'NP', 'NR', 'NU', 'NZ', 'OM', 'PA', 'PE', 'PF', 'PG',
  'PH', 'PK', 'PL', 'PM', 'PN', 'PR', 'PS', 'PT', 'PW', 'PY', 'QA', 'RE', 'RO', 'RS', 'RU', 'RW',
  'SA', 'SB', 'SC', 'SD', 'SE', 'SG', 'SH', 'SI', 'SJ', 'SK', 'SL', 'SM', 'SN', 'SO', 'SR', 'SS',
  'ST', 'SV', 'SX', 'SY', 'SZ', 'TC', 'TD', 'TF', 'TG', 'TH', 'TJ', 'TK', 'TL', 'TM', 'TN', 'TO',
  'TR', 'TT', 'TV', 'TW', 'TZ', 'UA', 'UG', 'UM', 'US', 'UY', 'UZ', 'VA', 'VC', 'VE', 'VG', 'VI',
  'VN', 'VU', 'WF', 'WS', 'YE', 'YT', 'ZA', 'ZM', 'ZW',
]);

/**
 * Common country name and aliases mapped to ISO 2-letter alpha-2 codes.
 */
export const COUNTRY_MAP: Record<string, string> = {
  'united states': 'US',
  'united states of america': 'US',
  'usa': 'US',
  'u.s.a.': 'US',
  'u.s.': 'US',
  'us': 'US',
  'india': 'IN',
  'united kingdom': 'GB',
  'great britain': 'GB',
  'england': 'GB',
  'scotland': 'GB',
  'wales': 'GB',
  'northern ireland': 'GB',
  'uk': 'GB',
  'u.k.': 'GB',
  // Names the map was missing, found by the country_code backfill on 13 Dec: detectCountryCode("China") returned
  // null, so every Chinese posting in the corpus was invisible to a country filter, and "Shanghai, China" with it.
  // Hong Kong, Ivory Coast, Kazakhstan, Guatemala and the Dutch endonym were the same gap at smaller counts.
  'china': 'CN',
  'mainland china': 'CN',
  'prc': 'CN',
  'hong kong': 'HK',
  'hong kong sar': 'HK',
  'ivory coast': 'CI',
  "côte d'ivoire": 'CI',
  "cote d'ivoire": 'CI',
  'kazakhstan': 'KZ',
  'guatemala': 'GT',
  'nederland': 'NL',
  'canada': 'CA',
  'germany': 'DE',
  'deutschland': 'DE',
  'singapore': 'SG',
  'australia': 'AU',
  'france': 'FR',
  'netherlands': 'NL',
  'the netherlands': 'NL',
  'holland': 'NL',
  'ireland': 'IE',
  'republic of ireland': 'IE',
  'japan': 'JP',
  'nippon': 'JP',
  'brazil': 'BR',
  'brasil': 'BR',
  'switzerland': 'CH',
  'sweden': 'SE',
  'spain': 'ES',
  'españa': 'ES',
  'italy': 'IT',
  'italia': 'IT',
  'poland': 'PL',
  'polska': 'PL',
  'mexico': 'MX',
  'méxico': 'MX',
  'israel': 'IL',
  'uae': 'AE',
  'u.a.e.': 'AE',
  'united arab emirates': 'AE',
  'austria': 'AT',
  'denmark': 'DK',
  'norway': 'NO',
  'finland': 'FI',
  'new zealand': 'NZ',
  'portugal': 'PT',
  'philippines': 'PH',
  'belgium': 'BE',
  'czech republic': 'CZ',
  'czechia': 'CZ',
  'romania': 'RO',
  'hungary': 'HU',
  'greece': 'GR',
  'south africa': 'ZA',
  'argentina': 'AR',
  'colombia': 'CO',
  'chile': 'CL',
  'south korea': 'KR',
  'korea, republic of': 'KR',
  'republic of korea': 'KR',
  'taiwan': 'TW',
  'estonia': 'EE',
  'lithuania': 'LT',
  'latvia': 'LV',
  'ukraine': 'UA',
  'turkey': 'TR',
  'türkiye': 'TR',
  'saudi arabia': 'SA',
  'indonesia': 'ID',
  'malaysia': 'MY',
  'thailand': 'TH',
  'vietnam': 'VN',
  'viet nam': 'VN',
  'nigeria': 'NG',
  'kenya': 'KE',
  'egypt': 'EG',
  'pakistan': 'PK',
  'croatia': 'HR',
  'serbia': 'RS',
  'bulgaria': 'BG',
  'slovakia': 'SK',
  'slovenia': 'SI',
  'luxembourg': 'LU',
  'iceland': 'IS',
  'cyprus': 'CY',
  'malta': 'MT',
  'costa rica': 'CR',
  'panama': 'PA',
  'uruguay': 'UY',
  'peru': 'PE',
  'ecuador': 'EC',
  'bangladesh': 'BD',
  'sri lanka': 'LK',
  'morocco': 'MA',
  'ghana': 'GH',
  'uganda': 'UG',
};

const US_STATE_NAMES: Record<string, string> = {
  'alabama': 'US',
  'alaska': 'US',
  'arizona': 'US',
  'arkansas': 'US',
  'california': 'US',
  'colorado': 'US',
  'connecticut': 'US',
  'delaware': 'US',
  'florida': 'US',
  'hawaii': 'US',
  'idaho': 'US',
  'illinois': 'US',
  'indiana': 'US',
  'iowa': 'US',
  'kansas': 'US',
  'kentucky': 'US',
  'louisiana': 'US',
  'maine': 'US',
  'maryland': 'US',
  'massachusetts': 'US',
  'michigan': 'US',
  'minnesota': 'US',
  'mississippi': 'US',
  'missouri': 'US',
  'montana': 'US',
  'nebraska': 'US',
  'nevada': 'US',
  'new hampshire': 'US',
  'new jersey': 'US',
  'new mexico': 'US',
  'new york': 'US',
  'north carolina': 'US',
  'north dakota': 'US',
  'ohio': 'US',
  'oklahoma': 'US',
  'oregon': 'US',
  'pennsylvania': 'US',
  'rhode island': 'US',
  'south carolina': 'US',
  'south dakota': 'US',
  'tennessee': 'US',
  'texas': 'US',
  'utah': 'US',
  'vermont': 'US',
  'virginia': 'US',
  'washington': 'US',
  'west virginia': 'US',
  'wisconsin': 'US',
  'wyoming': 'US',
  'district of columbia': 'US',
};

const CANADIAN_PROVINCES: Record<string, string> = {
  'ontario': 'CA',
  'british columbia': 'CA',
  'quebec': 'CA',
  'québec': 'CA',
  'alberta': 'CA',
  'manitoba': 'CA',
  'saskatchewan': 'CA',
  'nova scotia': 'CA',
  'new brunswick': 'CA',
  'newfoundland': 'CA',
  'prince edward island': 'CA',
};

const CITY_TO_COUNTRY: Record<string, string> = {
  // US Cities
  'san francisco': 'US',
  'new york': 'US',
  'new york city': 'US',
  'nyc': 'US',
  'seattle': 'US',
  'austin': 'US',
  'boston': 'US',
  'chicago': 'US',
  'los angeles': 'US',
  'denver': 'US',
  'dallas': 'US',
  'san jose': 'US',
  'san diego': 'US',
  'portland': 'US',
  'miami': 'US',
  'washington dc': 'US',
  'washington, dc': 'US',
  'raleigh': 'US',
  'durham': 'US',
  'pittsburgh': 'US',
  'salt lake city': 'US',
  'minneapolis': 'US',
  'philadelphia': 'US',
  'phoenix': 'US',
  'houston': 'US',
  'detroit': 'US',
  'nashville': 'US',
  'charlotte': 'US',
  'orlando': 'US',
  'tampa': 'US',
  'las vegas': 'US',
  'baltimore': 'US',
  'columbus': 'US',
  'indianapolis': 'US',
  'fort wayne': 'US',
  'albuquerque': 'US',
  'santa fe': 'US',
  'wichita': 'US',
  'little rock': 'US',
  'jersey city': 'US',
  'newark': 'US',
  'hoboken': 'US',
  'kansas city': 'US',

  // Canada Cities
  'toronto': 'CA',
  'vancouver': 'CA',
  'montreal': 'CA',
  'montréal': 'CA',
  'ottawa': 'CA',
  'calgary': 'CA',
  'edmonton': 'CA',
  'waterloo': 'CA',
  'quebec city': 'CA',
  'halifax': 'CA',
  'victoria': 'CA',

  // UK Cities
  'london': 'GB',
  'manchester': 'GB',
  'edinburgh': 'GB',
  'cambridge': 'GB',
  'oxford': 'GB',
  'bristol': 'GB',
  'birmingham': 'GB',
  'glasgow': 'GB',
  'leeds': 'GB',
  'belfast': 'GB',
  'liverpool': 'GB',
  'sheffield': 'GB',
  'newcastle': 'GB',

  // India Cities
  'bengaluru': 'IN',
  'bangalore': 'IN',
  'hyderabad': 'IN',
  'mumbai': 'IN',
  'pune': 'IN',
  'gurgaon': 'IN',
  'gurugram': 'IN',
  'noida': 'IN',
  'delhi': 'IN',
  'new delhi': 'IN',
  'chennai': 'IN',
  'kolkata': 'IN',
  'ahmedabad': 'IN',
  'jaipur': 'IN',
  'kochi': 'IN',
  'trivandrum': 'IN',
  'thiruvananthapuram': 'IN',
  'indore': 'IN',
  'chandigarh': 'IN',
  'coimbatore': 'IN',
  'nagpur': 'IN',
  'lucknow': 'IN',
  'mysuru': 'IN',
  'visakhapatnam': 'IN',
  'bhubaneswar': 'IN',
  'vadodara': 'IN',
  'nashik': 'IN',
  // States a board writes on their own. Names another country also uses (Punjab, Salem, Surat) are left out on purpose.
  'karnataka': 'IN',
  'maharashtra': 'IN',
  'tamil nadu': 'IN',
  'kerala': 'IN',

  // Germany Cities
  'berlin': 'DE',
  'munich': 'DE',
  'münchen': 'DE',
  'frankfurt': 'DE',
  'hamburg': 'DE',
  'cologne': 'DE',
  'köln': 'DE',
  'stuttgart': 'DE',
  'dusseldorf': 'DE',
  'düsseldorf': 'DE',
  'leipzig': 'DE',
  'dresden': 'DE',

  // France Cities
  'paris': 'FR',
  'lyon': 'FR',
  'toulouse': 'FR',
  'marseille': 'FR',
  'nantes': 'FR',
  'bordeaux': 'FR',
  'lille': 'FR',

  // Netherlands Cities
  'amsterdam': 'NL',
  'rotterdam': 'NL',
  'utrecht': 'NL',
  'eindhoven': 'NL',
  'the hague': 'NL',
  'den haag': 'NL',
  'delft': 'NL',

  // Ireland Cities
  'dublin': 'IE',
  'cork': 'IE',
  'galway': 'IE',
  'limerick': 'IE',

  // Australia Cities
  'sydney': 'AU',
  'melbourne': 'AU',
  'brisbane': 'AU',
  'perth': 'AU',
  'adelaide': 'AU',
  'canberra': 'AU',

  // Japan Cities
  'tokyo': 'JP',
  'osaka': 'JP',
  'kyoto': 'JP',
  'yokohama': 'JP',
  'fukuoka': 'JP',
  'nagoya': 'JP',
  'sapporo': 'JP',

  // Brazil Cities
  'são paulo': 'BR',
  'sao paulo': 'BR',
  'rio de janeiro': 'BR',
  'belo horizonte': 'BR',
  'curitiba': 'BR',
  'florianópolis': 'BR',
  'florianopolis': 'BR',
  'brasilia': 'BR',
  'brasília': 'BR',
  'porto alegre': 'BR',

  // Spain Cities
  'madrid': 'ES',
  'barcelona': 'ES',
  'valencia': 'ES',
  'seville': 'ES',
  'sevilla': 'ES',
  'malaga': 'ES',
  'málaga': 'ES',
  'bilbao': 'ES',

  // Italy Cities
  'milan': 'IT',
  'milano': 'IT',
  'rome': 'IT',
  'roma': 'IT',
  'turin': 'IT',
  'torino': 'IT',
  'bologna': 'IT',

  // Israel Cities
  'tel aviv': 'IL',
  'jerusalem': 'IL',
  'haifa': 'IL',
  'herzliya': 'IL',

  // Poland Cities
  'warsaw': 'PL',
  'warszawa': 'PL',
  'krakow': 'PL',
  'kraków': 'PL',
  'wroclaw': 'PL',
  'wrocław': 'PL',
  'gdansk': 'PL',
  'gdańsk': 'PL',

  // Sweden Cities
  'stockholm': 'SE',
  'gothenburg': 'SE',
  'göteborg': 'SE',
  'malmo': 'SE',
  'malmö': 'SE',

  // Switzerland Cities
  'zurich': 'CH',
  'zürich': 'CH',
  'geneva': 'CH',
  'genève': 'CH',
  'basel': 'CH',
  'lausanne': 'CH',
  'bern': 'CH',

  // Austria Cities
  'vienna': 'AT',
  'wien': 'AT',
  'graz': 'AT',
  'salzburg': 'AT',

  // Portugal Cities
  'lisbon': 'PT',
  'lisboa': 'PT',
  'porto': 'PT',

  // Denmark Cities
  'copenhagen': 'DK',
  'københavn': 'DK',
  'aarhus': 'DK',

  // Finland Cities
  'helsinki': 'FI',
  'espoo': 'FI',

  // Norway Cities
  'oslo': 'NO',
  'bergen': 'NO',

  // New Zealand Cities
  'auckland': 'NZ',
  'wellington': 'NZ',
  'christchurch': 'NZ',

  // Philippines Cities
  'manila': 'PH',
  'quezon city': 'PH',
  'cebu city': 'PH',
  'makati': 'PH',
  'taguig': 'PH',

  // Mexico Cities
  'mexico city': 'MX',
  'ciudad de méxico': 'MX',
  'cdmx': 'MX',
  'guadalajara': 'MX',
  'monterrey': 'MX',
  'cancun': 'MX',
  'cancún': 'MX',
  'tijuana': 'MX',
  'puebla': 'MX',

  // UAE
  'dubai': 'AE',
  'abu dhabi': 'AE',

  // Others
  'belgrade': 'RS',
  'beograd': 'RS',
  'bucharest': 'RO',
  'bucuresti': 'RO',
  'budapest': 'HU',
  'prague': 'CZ',
  'praha': 'CZ',
  'brussels': 'BE',
  'kyiv': 'UA',
  'kiev': 'UA',
  'istanbul': 'TR',
  'seoul': 'KR',
  'taipei': 'TW',
  'buenos aires': 'AR',
  'santiago': 'CL',
  'bogota': 'CO',
  'bogotá': 'CO',
  'cairo': 'EG',
  'lagos': 'NG',
  'nairobi': 'KE',
  'jakarta': 'ID',
  'kuala lumpur': 'MY',
  'bangkok': 'TH',
  'ho chi minh city': 'VN',
  'saigon': 'VN',
  'hanoi': 'VN',
  'karachi': 'PK',
};

/**
 * Resolves safe traps before generic lookups:
 * - New Mexico (US) vs Mexico (MX)
 * - Indiana (US) vs India (IN)
 * - Georgia state (US) vs Georgia country (GE) vs standalone Georgia (null)
 * - New Jersey (US) vs Jersey Channel Island (JE) vs standalone Jersey (null)
 * - Guinea (GN) vs New Guinea / Papua New Guinea (PG) vs Equatorial Guinea (GQ) vs Guinea-Bissau (GW)
 * - Arkansas (US) vs Kansas (US) vs Kansas City (US)
 */
function resolveTrapCases(lower: string): { code?: string; ambiguous?: boolean } | null {
  // Trap 5: Guinea vs New Guinea vs Equatorial Guinea vs Guinea-Bissau
  if (/\b(?:papua\s+new\s+guinea|new\s+guinea|port\s+moresby)\b/i.test(lower)) {
    return { code: 'PG' };
  }
  if (/\b(?:equatorial\s+guinea|malabo)\b/i.test(lower)) {
    return { code: 'GQ' };
  }
  if (/\b(?:guinea[- ]bissau|bissau)\b/i.test(lower)) {
    return { code: 'GW' };
  }
  if (/\b(?:republic\s+of\s+guinea|conakry)\b/i.test(lower)) {
    return { code: 'GN' };
  }
  if (/\bguinea\b/i.test(lower)) {
    return { code: 'GN' };
  }

  // Trap 2: New Mexico vs Mexico
  if (/\bnew\s+mexico\b/i.test(lower) || /\b(albuquerque|santa fe|las cruces)\b/i.test(lower)) {
    return { code: 'US' };
  }
  if (/\b(?:mexico\s+city|ciudad\s+de\s+m[eé]xico|cdmx|guadalajara|monterrey|canc[uú]n|tijuana|puebla)\b/i.test(lower)) {
    return { code: 'MX' };
  }
  if (/\b(?:mexico|m[eé]xico)\b/i.test(lower)) {
    return { code: 'MX' };
  }

  // Trap 1: India vs Indiana
  if (/\bindiana\b/i.test(lower) || /\b(indianapolis|fort wayne|bloomington|evansville|south bend)\b/i.test(lower)) {
    return { code: 'US' };
  }
  // Standalone "IN" or "Remote - IN", "Remote, IN" without city/qualifier is ambiguous (could be US state IN or ISO code for India)
  if (/^(?:remote\s*(?:[-–—:,]|in)?\s*)?in$/i.test(lower.trim())) {
    return { ambiguous: true };
  }
  // Standalone 2-letter "DE" or "CA" (including "Remote, CA", "Remote, DE", etc.) without US state context is ambiguous:
  // "DE" could be Germany (ISO) or Delaware (US state)
  // "CA" could be Canada (ISO) or California (US state)
  if (/^(?:remote\s*(?:[-–—:,]|in)?\s*)?(?:de|ca)$/i.test(lower.trim())) {
    return { ambiguous: true };
  }
  if (/\bindia\b/i.test(lower)) {
    return { code: 'IN' };
  }

  // Trap 3: Georgia state vs Georgia country
  // Georgia country indicators
  if (
    /\b(tbilisi|batumi|kutaisi|rustavi)\b/i.test(lower) ||
    /\bgeorgia\s*\((?:country|sakartvelo)\)/i.test(lower) ||
    /\bcountry\s+of\s+georgia\b/i.test(lower) ||
    /\bgeorgia\s*,\s*ge\b/i.test(lower)
  ) {
    return { code: 'GE' };
  }
  // Georgia state indicators: US context only (city list, athens, georgia, georgia, us/usa/united states, or , GA)
  if (
    /\b(atlanta|savannah|alpharetta|augusta|marietta|macon|roswell)\b/i.test(lower) ||
    /\bathens\s*,\s*georgia\b/i.test(lower) ||
    /\bgeorgia\s*,\s*(?:us|usa|united states)\b/i.test(lower) ||
    /\bga\s*,\s*(?:us|usa|united states)\b/i.test(lower) ||
    /(?:,\s*)ga(?:\s*|\b|$)/i.test(lower)
  ) {
    return { code: 'US' };
  }
  // Standalone "Georgia", "Remote, Georgia", "Remote in Georgia", etc. is ambiguous
  if (/^(?:remote\s*(?:[-–—:,]|in)?\s*)?georgia$/i.test(lower.trim())) {
    return { ambiguous: true };
  }

  // Trap 4: Jersey (New Jersey vs Island of Jersey)
  if (
    /\bnew\s+jersey\b/i.test(lower) ||
    /\b(jersey\s+city|newark|hoboken|trenton|princeton|camden|paterson)\b/i.test(lower) ||
    /\bnj\s*,\s*(?:us|usa|united states)\b/i.test(lower)
  ) {
    return { code: 'US' };
  }
  if (
    /\b(saint\s+helier|st\.?\s*helier)\b/i.test(lower) ||
    /\bjersey\s*,\s*(?:channel\s+islands?|uk|je)\b/i.test(lower) ||
    /\bchannel\s+islands?\b/i.test(lower)
  ) {
    return { code: 'JE' };
  }
  // Standalone "Jersey" or "Remote - Jersey" is ambiguous
  if (/^(?:remote\s*[-–—:]\s*)?jersey$/i.test(lower.trim())) {
    return { ambiguous: true };
  }

  // Trap 6: Kansas vs Kansas-like names
  if (/\barkansas\b/i.test(lower) || /\b(little rock|fayetteville|fort smith|springdale)\b/i.test(lower)) {
    return { code: 'US' };
  }
  if (/\bkansas\s+city\b/i.test(lower)) {
    return { code: 'US' };
  }
  if (/\bkansas\b/i.test(lower) || /\b(wichita|overland park|topeka|olathe)\b/i.test(lower)) {
    return { code: 'US' };
  }

  return null;
}

export type AtsCountryInput =
  | string
  | {
      country?: string | null;
      countryCode?: string | null;
      location?: string | null;
    }
  | null
  | undefined;

/**
 * Extracts 2-letter ISO country code from location string and/or ATS source fields.
 * Safe against known geographical traps:
 * - India vs Indiana
 * - Mexico vs New Mexico
 * - Georgia state vs Georgia country
 * - Jersey vs New Jersey
 * - Guinea vs New Guinea / Equatorial Guinea / Guinea-Bissau
 * - Kansas vs Arkansas vs Kansas City
 * Ambiguous locations strictly remain null (never guesses).
 */
export function detectCountryCode(
  location: string = '',
  atsField?: AtsCountryInput
): string | null {
  // Step 1: Parse ATS country field if provided
  let atsCountryCode: string | null = null;
  if (atsField) {
    let rawAts: string | null = null;
    if (typeof atsField === 'string') {
      rawAts = atsField.trim();
    } else if (typeof atsField === 'object' && atsField !== null) {
      if (atsField.countryCode && typeof atsField.countryCode === 'string') {
        const directCode = atsField.countryCode.trim().toUpperCase();
        if (ISO_ALPHA2_CODES.has(directCode)) {
          atsCountryCode = directCode;
        }
      }
      if (!atsCountryCode && atsField.country && typeof atsField.country === 'string') {
        rawAts = atsField.country.trim();
      }
    }

    if (!atsCountryCode && rawAts) {
      const upper = rawAts.toUpperCase();
      if (ISO_ALPHA2_CODES.has(upper)) {
        atsCountryCode = upper;
      } else {
        const lower = rawAts.toLowerCase();
        const nonCountryStubs = new Set([
          'remote', 'worldwide', 'global', 'anywhere', 'hybrid', 'in-office', 'onsite', 'none', 'n/a'
        ]);
        if (!nonCountryStubs.has(lower)) {
          const trap = resolveTrapCases(lower);
          if (trap?.code) {
            atsCountryCode = trap.code;
          } else if (!trap?.ambiguous && COUNTRY_MAP[lower]) {
            atsCountryCode = COUNTRY_MAP[lower];
          }
        }
      }
    }
  }

  // Step 2: Location parsing
  if (!location || typeof location !== 'string') {
    return atsCountryCode;
  }
  let loc = location.trim();
  // "Country - Remote" (21 Dec 2026). The parsers below read the other order - "Remote - India", "Remote (US)" -
  // and a rippling board whose label read "Belarus - Remote" stored no country at all. Rewriting the label into the
  // order they already read is what keeps this additive: the string is touched only when it names a remote with the
  // country first, and never when it is an ordinary place ("Lebanon, IN" is a town, not a country).
  const countryFirstRemote = /^(.+?)\s*[-\u2013\u2014]\s*remote$/i.exec(loc);
  if (countryFirstRemote && !/remote/i.test(countryFirstRemote[1]) && !countryFirstRemote[1].includes(';')) {
    loc = `Remote - ${countryFirstRemote[1].trim()}`;
  }
  if (!loc) {
    return atsCountryCode;
  }

  const lower = loc.toLowerCase();

  // Owner rule (9 Dec): a bare remote or region-only location that names no country is REMOTE ANYWHERE.
  // It gets the sentinel code so the country rule can find it by equality, and a NULL country_code keeps
  // meaning "we could not resolve this". A location that does name a country still resolves to it first.
  const REMOTE_ANYWHERE_LOCATIONS = new Set([
    'remote', 'worldwide', 'global', 'anywhere', 'work from anywhere', 'anywhere in the world', 'any location',
    // Spelled wrong by the source: observed on a rippling board on 21 Dec, where the label was "Wordwide" and the
    // row stored no country at all. A misspelling is not ambiguity, so it resolves the way the word it means does.
    'wordwide',
    // 'unspecified' is deliberately NOT here (29 Dec 2026). A board that gave no location at all was being
    // resolved as remote-anywhere, so the sentinel - a real code that passes every guard and matches every country
    // filter - stood for two opposite things: "Remote / Worldwide / EMEA" and "the board told us nothing". A missing
    // location is what the NULL country means, so it resolves to null now. Removing this member moves those rows out
    // of the sentinel arm of the country filter: the sentinel count falls and the null-country count rises by the
    // same rows. That is the trade - a missing location is not a worldwide one.
    'distributed', 'all regions', 'multiple locations', 'various locations', 'location tbd', 'tbd',
    'emea', 'apac', 'latam', 'americas', 'europe', 'eu', 'european union', 'north america', 'asia', 'africa',
    'middle east',
  ]);
  // Country-qualified remote names a real country: "Remote US", "Remote (US)", "Remote - India". Only names and
  // the unambiguous codes are accepted; IN / CA / DE and friends stay ambiguous (Indiana, California, Delaware).
  // The location string wins over the ATS country code here: "Remote US" with an ATS value of CA/DE/IN resolves
  // to US, because the location text is the explicit statement about where the remote sits. Do not "fix" this by
  // preferring the ATS code.
  // "Remote in US", "Remote, US only" and "Remote - Anywhere in the US" say the same thing with a word around the name
  // (31 Dec 2026: all three stored no country, so a US-only role was offered everywhere). The wording is dropped for this
  // branch alone; every rule below, the ambiguous codes included, still decides the name that is left.
  const unworded = loc
    .replace(/^(remote\s*[-\u2013\u2014:,(\[]?\s*)(?:anywhere\s+)?in\s+(?:the\s+)?/i, '$1')
    .replace(/\s+only(\s*[)\]]?)$/i, '$1');
  const qualifiedText = unworded === loc ? loc : unworded.replace(/^remote\s*,/i, 'Remote -');
  const qualified = qualifiedText.match(/^remote\s*[-\u2013\u2014:(\[]?\s*([a-z][a-z .]{0,40}?)\s*[)\]]?$/i);
  if (qualified) {
    const target = qualified[1].trim().toLowerCase();
    const trap = resolveTrapCases(target);
    if (trap?.ambiguous) return null;
    if (trap?.code) return trap.code;
    if (COUNTRY_MAP[target]) return COUNTRY_MAP[target];
    // Names COUNTRY_MAP does not carry, resolved only when a remote qualifier makes the country reading the only
    // reading: "Belarus - Remote" and "Remote - Albania" name a country, while "Lebanon, IN" and "West Macedonia
    // Region, Greece" are towns and regions and must keep resolving the way they already did. Measured on 21 Dec
    // 2026: 13 of the 33 null-country rippling rows were this shape. Kept out of COUNTRY_MAP on purpose - putting
    // them there changed "Lebanon, IN" from US to LB and "Karpero, West Macedonia Region, Greece" from GR to null.
    const qualifiedOnly: Record<string, string> = {
      belarus: 'BY', iran: 'IR', iraq: 'IQ', albania: 'AL', libya: 'LY', lebanon: 'LB',
      macedonia: 'MK', 'north macedonia': 'MK', sudan: 'SD', tajikistan: 'TJ', tunisia: 'TN',
      yemen: 'YE', azerbaijan: 'AZ', 'bosnia and herzegovina': 'BA', bosnia: 'BA',
    };
    if (qualifiedOnly[target]) return qualifiedOnly[target];
    const targetUpper = target.toUpperCase();
    if (targetUpper === 'US' || targetUpper === 'GB' || targetUpper === 'UK') {
      return targetUpper === 'UK' ? 'GB' : targetUpper;
    }
  }
  const regionKey = lower
    .replace(/^remote\s*[-\u2013\u2014:,()\[\]]*\s*/, '')
    .replace(/[)\]]$/, '')
    .trim();
  /* A country the location text does not assert is not a restriction (29 Dec 2026). The sentinel used to fire only
     when the board supplied no country field at all (`!atsCountryCode && ...`), so a row whose location read "Remote"
     and whose board also carried a country was stamped with that country. A board's country field is a fact about the
     employer's address, not about who may apply: read as a restriction it deleted every remote row that stated one from
     every other country's search. Owner's own report, 29 Dec 10:39 - "Proo me jo pills ka dikkat tha wo usko thk
     karoo" - measured as a Pro reader with job function Marketing + Remote + country India getting 24 rows, none of
     them matching, with the country params dropped and the 11 strict rows served.
     What still wins, deliberately: a country the LOCATION TEXT names - "Remote - US", "Remote (DE)" - is resolved above
     by the qualified-remote branch and is a restriction, so it never reaches this block. #4173's rule is unchanged for
     those rows; this only stops an employer's address from being read as an eligibility rule. */
  if (
    REMOTE_ANYWHERE_LOCATIONS.has(lower) || REMOTE_ANYWHERE_LOCATIONS.has(regionKey) || /^\d+\s+locations?$/.test(regionKey)
  ) {
    return COUNTRY_REMOTE_ANYWHERE_CODE;
  }

  // Pure broad region / remote indicators (return ATS country or null)
  const broadRegions = new Set([
    'remote',
    'worldwide',
    'global',
    'anywhere',
    'work from anywhere',
    'distributed',
    'flexible',
    'hybrid',
    'in-office',
    'onsite',
    'remote - worldwide',
    'remote - global',
    'remote - emea',
    'remote - apac',
    'remote - latam',
    'remote - americas',
    'remote - europe',
    'all regions',
    'multiple locations',
    'various locations',
    'emea',
    'apac',
    'latam',
    'americas',
    'europe',
    'north america',
    'eu',
    'european union',
    'asia',
    'africa',
    'middle east',
  ]);
  if (broadRegions.has(lower)) {
    return atsCountryCode;
  }

  // Multi-country delimiter check (e.g. "US or Canada", "US / UK", "US, UK, CA")
  if (/\b(?:us|usa|ca|uk|gb|eu|india|germany)\b.*(?:\/|\||\bor\b|,\s*and\b).*\b(?:us|usa|ca|uk|gb|eu|india|germany)\b/i.test(loc)) {
    return null; // Ambiguous stays null
  }

  // Check known traps first
  const trapResult = resolveTrapCases(lower);
  if (trapResult) {
    if (trapResult.ambiguous) {
      return null;
    }
    if (trapResult.code) {
      // If ATS gave an explicit conflicting country, resolve safely
      if (atsCountryCode && atsCountryCode !== trapResult.code) {
        return null;
      }
      return trapResult.code;
    }
  }

  // Collect candidate country codes from location text
  const detectedCandidates = new Set<string>();

  // Format 1: "Remote - <Country>" or "Remote: <Country>"
  const remoteMatch = loc.match(/^remote\s*[-–—:]\s*(.+)$/i);
  if (remoteMatch) {
    const target = remoteMatch[1].trim().toLowerCase();
    if (COUNTRY_MAP[target]) {
      detectedCandidates.add(COUNTRY_MAP[target]);
    }
    const targetUpper = target.toUpperCase();
    if (ISO_ALPHA2_CODES.has(targetUpper)) {
      detectedCandidates.add(targetUpper);
    }
  }

  const US_STATE_CODES = new Set([
    'AL', 'AK', 'AZ', 'AR', 'CA', 'CO', 'CT', 'DE', 'FL', 'GA', 'HI', 'ID', 'IL', 'IN', 'IA',
    'KS', 'KY', 'LA', 'ME', 'MD', 'MA', 'MI', 'MN', 'MS', 'MO', 'MT', 'NE', 'NV', 'NH', 'NJ',
    'NM', 'NY', 'NC', 'ND', 'OH', 'OK', 'OR', 'PA', 'RI', 'SC', 'SD', 'TN', 'TX', 'UT', 'VT',
    'VA', 'WA', 'WV', 'WI', 'WY', 'DC'
  ]);

  const CANADIAN_PROVINCE_CODES = new Set([
    'ON', 'BC', 'QC', 'AB', 'MB', 'SK', 'NS', 'NB', 'PE', 'NL', 'YT', 'NT', 'NU'
  ]);

  // Format 2: Segments separated by commas, semicolons, dashes, slashes, or "or"/"and"
  const parts = loc.split(/[,;\-\/|]|\s+(?:or|and)\s+/i).map((p) => p.trim()).filter(Boolean);
  for (const part of parts) {
    const partLower = part.toLowerCase();
    const partUpper = part.toUpperCase();

    if (COUNTRY_MAP[partLower]) {
      detectedCandidates.add(COUNTRY_MAP[partLower]);
    }

    // US State name
    if (US_STATE_NAMES[partLower]) {
      detectedCandidates.add('US');
    }
    // Canadian province name
    if (CANADIAN_PROVINCES[partLower]) {
      detectedCandidates.add('CA');
    }
    // City
    if (CITY_TO_COUNTRY[partLower]) {
      detectedCandidates.add(CITY_TO_COUNTRY[partLower]);
    }

    // Two-letter postal / ISO code disambiguation:
    if (partUpper.length === 2) {
      if (partUpper === 'US') {
        detectedCandidates.add('US');
      } else if (partUpper === 'UK' || partUpper === 'GB') {
        detectedCandidates.add('GB');
      } else if (partUpper === 'DE') {
        // "DE" is Germany ISO code or Delaware US state.
        // Only treat as US if US state context is present (e.g. preceded by comma: "Wilmington, DE")
        // and not preceded by "Remote, DE"
        if (
          ((/(?:,\s*)DE\b/i.test(loc) && !/\bremote\s*,\s*DE\b/i.test(loc)) || /\bDE\s*,\s*(?:US|USA)\b/i.test(loc))
        ) {
          if (!/\b(?:germany|deutschland|berlin|munich|hamburg|frankfurt)\b/i.test(loc)) {
            detectedCandidates.add('US');
          } else {
            detectedCandidates.add('DE');
          }
        } else if (/\b(?:germany|deutschland|berlin|munich|hamburg|frankfurt)\b/i.test(loc)) {
          detectedCandidates.add('DE');
        }
      } else if (partUpper === 'CA') {
        // "CA" is Canada ISO code or California US state.
        // Only treat as US if US state context is present (e.g. preceded by comma: "San Francisco, CA")
        // and not preceded by "Remote, CA"
        if (
          ((/(?:,\s*)CA\b/i.test(loc) && !/\bremote\s*,\s*CA\b/i.test(loc)) || /\bCA\s*,\s*(?:US|USA)\b/i.test(loc))
        ) {
          if (!/\b(?:canada|ontario|quebec|british columbia|alberta|toronto|vancouver|montreal|ottawa)\b/i.test(loc)) {
            detectedCandidates.add('US');
          } else {
            detectedCandidates.add('CA');
          }
        } else if (/\b(?:canada|ontario|quebec|british columbia|alberta|toronto|vancouver|montreal|ottawa)\b/i.test(loc)) {
          detectedCandidates.add('CA');
        }
      } else if (US_STATE_CODES.has(partUpper)) {
        // If it's a known US state code (e.g. NY, TX, MA, WA) attached to a city or in US postal format
        detectedCandidates.add('US');
      } else if (CANADIAN_PROVINCE_CODES.has(partUpper)) {
        detectedCandidates.add('CA');
      } else if (
        ISO_ALPHA2_CODES.has(partUpper) &&
        partUpper !== 'IN' &&
        partUpper !== 'GA' &&
        partUpper !== 'OR' &&
        partUpper !== 'ME' &&
        partUpper !== 'NO' &&
        partUpper !== 'ID' &&
        partUpper !== 'SO' &&
        partUpper !== 'IT' &&
        partUpper !== 'AT' &&
        partUpper !== 'BE'
      ) {
        detectedCandidates.add(partUpper);
      }
    }
  }

  // Format 3: Explicit US state code regex (e.g. "Austin, TX")
  if (/(?:,\s*|\b)(?:AL|AK|AZ|AR|CO|CT|FL|HI|ID|IL|IA|KS|KY|LA|MD|MA|MI|MN|MS|MO|MT|NE|NV|NH|NJ|NM|NY|NC|ND|OH|OK|PA|RI|SC|SD|TN|TX|UT|VT|VA|WA|WV|WI|WY|DC)\b/.test(loc)) {
    detectedCandidates.add('US');
  }

  // State code IN or GA preceded by a comma and not in "India"
  if (/(?:,\s*)(?:IN|GA)(?:\s*,\s*(?:US|USA|United States))?(?:\s*|\b|$)/.test(loc) && !loc.toLowerCase().includes('india')) {
    detectedCandidates.add('US');
  }

  // State code DE or CA preceded by a comma (US state context like "Wilmington, DE", "San Francisco, CA")
  // Excludes "Remote, DE" and "Remote, CA" which are ambiguous
  if (/(?:,\s*)(?:DE|CA)(?:\s*,\s*(?:US|USA|United States))?(?:\s*|\b|$)/.test(loc) && !/\bremote\s*,\s*(?:DE|CA)\b/i.test(loc)) {
    const isCanadaContext = /\b(?:canada|ontario|quebec|british columbia|alberta|toronto|vancouver|montreal)\b/i.test(loc);
    const isGermanyContext = /\b(?:germany|deutschland|berlin|munich|hamburg|frankfurt)\b/i.test(loc);
    if (!isCanadaContext && !isGermanyContext) {
      detectedCandidates.add('US');
    }
  }

  // Format 4: Canadian province codes with comma (e.g. "Vancouver, BC" or "Toronto, ON")
  if (/(?:,\s*)(?:ON|BC|QC|AB|MB|SK|NS|NB|PE)\b/.test(loc)) {
    detectedCandidates.add('CA');
  }

  // Format 5: Direct full-string country name search (word boundary)
  for (const [name, code] of Object.entries(COUNTRY_MAP)) {
    if (name.length <= 2) continue; // Skip 2-letter tokens in full search to avoid word collision
    const regex = new RegExp(`\\b${name}\\b`, 'i');
    if (regex.test(lower)) {
      detectedCandidates.add(code);
    }
  }

  // Format 6: Direct full-string city search
  for (const [city, code] of Object.entries(CITY_TO_COUNTRY)) {
    const regex = new RegExp(`\\b${city}\\b`, 'i');
    if (regex.test(lower)) {
      detectedCandidates.add(code);
    }
  }

  // Evaluation of candidates
  if (detectedCandidates.size === 1) {
    const code = Array.from(detectedCandidates)[0];
    if (atsCountryCode && atsCountryCode !== code) {
      // Conflict between location and ATS field -> ambiguous
      return null;
    }
    return code;
  }

  if (detectedCandidates.size > 1) {
    // Multiple distinct countries detected (e.g. "London or New York") -> ambiguous stays null
    return null;
  }

  return atsCountryCode || null;
}

/**
 * Detects remote eligibility: 'worldwide' | 'country_restricted' | 'unknown'
 */
export function detectRemoteEligibility(
  location: string = '',
  remote: boolean = false
): 'worldwide' | 'country_restricted' | 'unknown' {
  if (!remote) return 'unknown';
  // The country first: "Anywhere in the United States" names one, and "anywhere" alone read it as worldwide, which
  // offered a US-only role to every other country (31 Dec 2026; same order as fetchers.py). The remote-anywhere sentinel
  // means "no country could be resolved", so it is not a restriction.
  const country = detectCountryCode(location);
  if (country && country !== COUNTRY_REMOTE_ANYWHERE_CODE) {
    return 'country_restricted';
  }
  const lower = location.toLowerCase();
  if (
    lower.includes('anywhere') ||
    lower.includes('worldwide') ||
    lower.includes('global') ||
    lower.includes('all regions') ||
    lower.includes('work from anywhere')
  ) {
    return 'worldwide';
  }
  // No geography stated is not worldwide (same as scripts/scraper/fetchers.py _greenhouse_remote_eligibility).
  return 'unknown';
}

/**
 * Detects if a job is remote based on title, location, or explicit boolean flags.
 */
export function detectRemote(
  title: string = '',
  location: string = '',
  explicitFlag?: boolean
): boolean {
  if (typeof explicitFlag === 'boolean') return explicitFlag;
  // Wording that uses the word without offering remote work: a refusal ("No remote", "Not remote"), the field of remote
  // sensing, and remotely operated vehicles. Dropped first, so a second, real "remote" in the same text still counts.
  const combined = `${title} ${location}`
    .toLowerCase()
    .replace(/\b(?:no|not|non)[\s-]+remote(?:ly)?\b|\bremote[\s-]+sensing\b|\bremotely[\s-]+operated\b/g, ' ');
  return (
    combined.includes('remote') || // also covers remote-first, remote first, remote (EU)
    combined.includes('work from home') ||
    combined.includes('wfh') ||
    combined.includes('anywhere') || // also covers work from anywhere
    combined.includes('telecommute') ||
    // A distributed team is remote. The bare word is not: "Distributed Systems Engineer" and "Distributed Computing"
    // describe the systems, not the workplace, and were stored remote, which put them in remote-only searches.
    combined.includes('distributed team') ||
    combined.includes('distributed workforce') ||
    combined.includes('fully distributed')
  );
}

/**
 * Detects if a role is an internship/trainee role based on title and raw type.
 * Prevents false positives like "International" or "Internal Audit" while capturing
 * "Intern", "Co-op", "Apprentice", etc.
 */
export function detectJobType(title: string = '', rawType: string = ''): 'job' | 'internship' {
  if (!title && !rawType) return 'job';
  const cleanTitle = title.replace(/\b(international|internals?|cooperative)\b/gi, ' ');
  const cleanRaw = rawType.replace(/\b(international|internals?|cooperative)\b/gi, ' ');
  const combined = `${cleanTitle} ${cleanRaw}`;

  const isIntern = /\b(intern|interns|internship|internships|co-op|coop|trainee|trainees|apprentice|apprenticeship)\b/i.test(combined);
  if (!isIntern) return 'job';

  if (/\b(director|head|vp|vice president|manager)\s+of\s+.*intern/i.test(title)) {
    return 'job';
  }
  // The person who runs the programme is not an intern. "Internship Program Manager", "Intern Recruiting
  // Coordinator", "Campus Internship Lead": the intern word names what the role administers, not what it is.
  // Found by this suite after a title that says Intern started outranking a stated type.
  if (/\b(intern|interns|internship|internships)\b[^,;]{0,40}\b(manager|coordinator|director|lead|head)\b/i.test(title)) {
    return 'job';
  }

  return 'internship';
}

export { parseSalary, formatSalary, formatSalaryUnlessUnknown, detectStatedPayPeriod } from '../../src/lib/salary/parser';
export type { ParsedSalary, ParseSalaryOptions, SalaryPeriod } from '../../src/lib/salary/parser';
export {
  COMPANY_CATEGORIES,
  ROLE_CATEGORIES,
  detectCompanyCategory,
  detectRoleCategory,
  extractTopKeywords,
  computeDedupeHash,
  computeLegacyDedupeHash,
  computeSimilarityHashV2,
  getSourcePriority,
} from '../../src/lib/jobs/highVolumeEnrichment';
export type { CompanyCategory, RoleCategory } from '../../src/lib/jobs/highVolumeEnrichment';

/**
 * A date string that already names its zone is read as written; anything else is read as UTC.
 * Numeric offsets and a trailing Z are also caught earlier by normalizeDateWithProvenance; this covers the named
 * zones ("Jan 15, 2026 10:30 PST") that reach the legacy path, because appending " UTC" to one of those would
 * override the zone it names.
 */
const EXPLICIT_ZONE_SUFFIX = /(?:[zZ]|[+-]\d{1,2}:?\d{2}|[A-Za-z]{2,5})\s*$/;

/**
 * Parses a non-ISO date string in a fixed zone. "Jan 15, 2026" is not an instant on its own; read as local time it
 * was midnight in the runner's zone, so two scrapers on different machines disagreed about the same posting date.
 * Here it is midnight UTC, matching the naive-ISO rule.
 */
function parseLegacyDateInUtc(input: string): Date | null {
  const trimmed = input.trim();
  if (!trimmed) return null;
  // Row 168: a named zone V8 does not know ("… 10:30 IST") is rewritten to the offset it names before
  // parsing. Without this the whole string was Invalid Date and the last resort below was Invalid too, so
  // an India-first board lost posted_at on every row it dated this way. An unknown abbreviation is not
  // resolved here and still ends as null rather than a guessed instant.
  const namedZone = resolveNamedZone(trimmed);
  if (namedZone) {
    const named = new Date(namedZone.rewritten);
    if (!isNaN(named.getTime())) return named;
  }
  // A one-digit hour in an offset ("+5:30") is padded first: without it the suffix below does not look like a zone,
  // " UTC" is appended, and V8 answers the wall clock while ignoring the offset it was given.
  const padded = padTrailingOffset(trimmed);
  const withZone = EXPLICIT_ZONE_SUFFIX.test(padded) ? padded : `${padded} UTC`;
  const parsed = new Date(withZone);
  if (!isNaN(parsed.getTime())) return parsed;
  // Last resort: a format V8 reads without a zone suffix but rejects with one. Rebuild the same wall clock in UTC so
  // the answer still does not depend on where the scraper runs.
  const local = new Date(trimmed);
  if (isNaN(local.getTime())) return null;
  return new Date(
    Date.UTC(
      local.getFullYear(),
      local.getMonth(),
      local.getDate(),
      local.getHours(),
      local.getMinutes(),
      local.getSeconds(),
      local.getMilliseconds()
    )
  );
}

/**
 * Normalizes a supplied source date. Missing or invalid dates stay null, never ingestion time.
 */
export function normalizeDate(input: string | number | Date | null | undefined): string | null {
  // Row 38: deterministic parsing with explicit timezone provenance (same rule as the
  // Python fetchers' _normalize_iso_date): a naive ISO datetime is assumed UTC, never
  // the runner's local timezone.
  const r = normalizeDateWithProvenance(input);
  if (r.iso !== null) return r.iso;
  if (r.tzProvenance === 'unsupported-format' && typeof input === 'string') {
    // Legacy fallback for non-ISO formats (US-style, month names): keep the pre-contract behavior so no
    // currently-accepted source date silently becomes unknown - but resolve it in UTC, never in the runner's zone.
    const parsed = parseLegacyDateInUtc(input);
    if (parsed) return parsed.toISOString();
  }
  return null;
}

/**
 * Classifies job role into category tags compatible with CareerMonke frontend pills.
 */
/**
 * The version of the category rules in this file. Bump it whenever a rule changes: it is written to
 * `jobs.category_model_version` on every classified row so a wrong category can be traced to the rules that produced
 * it. Before this existed, `category_source` and `category_model_version` were null on all 689,468 active rows and
 * "why is this row devops" could only be answered by re-reading the rule text and guessing.
 */
export const CATEGORY_MODEL_VERSION = "2026-12-31.1";

export type CategorySource = "rules" | "source" | "unattributed";

/**
 * One classification plus the provenance of it. Prefer this over calling detectCategory and writing the category
 * alone: a category without its source and version cannot be audited.
 *
 * `sourceCategory` is what the board itself said, when the adapter has one. It wins over the rules, which is why the
 * provenance has to say so - a source-labelled category is not the classifier's opinion.
 */
export function classifyCategory(
  title: string = '',
  tags: string[] = [],
  sourceCategory?: string | null
): { category: string; category_source: CategorySource; category_model_version: string } {
  const fromSource = typeof sourceCategory === "string" && sourceCategory.trim().length > 0;
  return {
    category: fromSource ? (sourceCategory as string) : detectCategory(title, tags),
    category_source: fromSource ? "source" : "rules",
    category_model_version: CATEGORY_MODEL_VERSION,
  };
}

/**
 * "hr" as a whole word: not a pay rate ("/hr", "$17/hr", "$55-$85/hr") and not the letters inside another word
 * ("Jahr", "EHR", "Chris"). Owner, 11 Dec - the substring form labelled a slice of the hr column from pay rates alone.
 */
const HR_WORD = /(?<![/\-\d])\bhr\b/i;

/**
 * Category detection removes label words from a title's parentheticals before it reads the title (26 Dec 2026).
 *
 * A board appends labels to a title that are not role words: an event it is hiring at, a shift, a work model, a
 * contract type. "Customer Success Manager (Recruitment Event)" was landing in `hr` because "recruitment" was read out
 * of the suffix, while "Customer Success Manager" alone lands customer-support - the label was deciding the category.
 *
 * Every label is deleted from inside the parenthetical and whatever is left is kept, so a label can never take a
 * discipline with it. An event label is a PHRASE ("recruitment event", "job fair", "career fair", "hiring fair",
 * "open house") rather than the single word "event", so "Quality Inspector (Welding, Recruitment Event)" still reads
 * construction-trades while "(Recruitment Event)" on its own leaves nothing and the parenthetical drops. Work model,
 * contract, shift and urgency labels, and gender notation, are single words or short forms.
 *
 * A parenthetical that carries no label is untouched, so "(Silicon Engineering)" and "(Welding)" still decide the row.
 * If what remains after the labels are gone names no category at all, the full title is used, so a role that lives
 * inside its parentheses cannot be lost either.
 */
const PARENTHETICAL_LABEL_PHRASE =
  /\b(recruitment events?|hiring events?|job fairs?|career fairs?|hiring fairs?|open houses?|immediate start|work from home|fixed[- ]term|night shift|day shift|evening shift|rotating shift|shift work|part-?time|full-?time|on-?site|in-?office)\b/gi;
const PARENTHETICAL_LABEL_WORD =
  /\b(remote|hybrid|wfh|contract|contractor|contractual|temporary|temp|permanent|freelance|casual|seasonal|weekends?|evenings|nights|mornings|flexible|urgent|asap|m\/f\/d|m\/w\/d|all genders)\b/gi;

// A job board's name in a trailing parenthetical is metadata about where the row came from, not a role word and not
// a specialisation. "Staff Software Engineer (SmartRecruiters)" was landing in hr because the board's name was read
// as the title's subject. LinkedIn and Indeed are deliberately absent: scripts/scraper/test_activation_preflight.py
// fails if either name appears in active code, because the source policy blocks those two as sources - and Naukri
// with them, which the directory run caught after the single-file run did not - and a
// parenthetical nicety does not outrank that guard.
const JOB_BOARD_IN_PARENTHETICAL =
  /\s*\([^()]*\b(?:smartrecruiters|greenhouse|lever|workday|ashby|foundit|instahyre|cutshort)\b[^()]*\)\s*$/i;

// The buckets a title can name without naming a role. A tag keeps its vote there: "Coordinator" with a Human
// Resources tag is an HR coordinator, and operations is the generic bucket rather than a named role.
const GENERIC_TITLE_BUCKETS = new Set(['other', 'hr', 'operations']);

// The department tags this rule is about: the ones that name who hired rather than what the work is.
const HR_FAMILY_TAG = /\b(hr|human resources|recruit(?:er|ing|ment)?|talent acquisition|people ops|people operations|staffing)\b/i;

export function detectCategory(title: string = '', tags: string[] = []): string {
  const raw = (title || '').trim();
  const withoutBoard = JOB_BOARD_IN_PARENTHETICAL.test(raw)
    ? raw.replace(JOB_BOARD_IN_PARENTHETICAL, ' ').trim()
    : raw;
  const full = detectCategoryInner(withoutBoard, tags);
  const withoutLabels = (withoutBoard || '')
    .replace(/\(([^)]*)\)/g, (whole, inner: string) => {
      const kept = inner
        .replace(PARENTHETICAL_LABEL_PHRASE, ' ')
        .replace(PARENTHETICAL_LABEL_WORD, ' ')
        .replace(/[\s,;/|-]+/g, ' ')
        .trim();
      return kept ? ` (${kept})` : ' ';
    })
    .replace(/\s+/g, ' ')
    .trim();
  // A department tag cannot outvote a role the title names. Measured on the real function: the customer-success rows
  // were in hr because the board tagged them "Recruitment", and a Software Engineer tagged "Human Resources" was in
  // hr for the same reason - the tag was read as the subject. The tag keeps the vote when the title names only a
  // generic bucket, which is why hr and operations are excluded: Coordinator, Office Manager and People Operations
  // Lead are operations on the title alone and an HR tag is what makes them HR.
  // Scoped to HR-family department tags on purpose. The rule as measured is about a board tagging a row with the
  // department that hired for it - "Recruitment", "Human Resources" - which is not a role and must not decide one.
  // A tag that names a technical department is a different thing and stays as it was: categoryProvenance pins
  // "Senior Linux Systems Engineer" in a Platform department as devops, because the tag confirms the IT object the
  // title already names. Widening this to every tag would silently take that case with it.
  if (tags.length > 0 && tags.some((tag) => HR_FAMILY_TAG.test(tag))) {
    const titleRole = detectCategoryInner(withoutLabels || withoutBoard, []);
    if (!GENERIC_TITLE_BUCKETS.has(titleRole)) return titleRole;
  }
  if (withoutLabels && withoutLabels.toLowerCase() !== (withoutBoard || '').trim().toLowerCase()) {
    const fromLabelsDropped = detectCategoryInner(withoutLabels, tags);
    if (fromLabelsDropped !== 'other') return fromLabelsDropped;
  }
  return full;
}

function detectCategoryInner(title: string = '', tags: string[] = []): string {
  const combined = `${title} ${tags.join(' ')}`.toLowerCase();
  const titleOnly = (title || '').toLowerCase();
  // Owner report, 12 Dec: "Enterprise Security Sales Specialist" and "Platform Partnerships Manager" were coming
  // back under the devops chip, because the devops branch below matches a bare 'platform' or 'security' anywhere in
  // the title. A title that names a sales, partnerships or channel role IS that role, whatever domain word it also
  // contains, so this decides before any domain keyword. Whole words only: "Salesforce" is not "sales".
  //
  // Narrow on purpose: the sales word has to be the role, not a field the role works in. An internship or trainee
  // place names the role itself, so "Marketing & Sales Intern/Trainee" stays marketing (the marketing branch below)
  // and "Founder's Office Intern - Partnerships" stays other. Owner decision, 15 Dec: a rule that puts 'sales' ahead
  // of everything turns a marketing internship into a sales job, and both of those rows are pinned in the 15 Dec
  // sample.
  const namesSalesRole =
    /\b(partnerships?|business development|account executive|account manager|channel (?:manager|sales|partner|account)|pre-?sales|sales)\b/i.test(titleOnly);
  const namesInternship = /\b(intern|interns|internship|internships|trainee|trainees|apprentice|apprenticeship|co-?op)\b/i.test(titleOnly);
  // The same rule for marketing: main's marketing branch claims "Affiliate Partnerships Manager" on the affiliate
  // vocabulary (15 Dec, pinned in categoryRules15Dec), and that is partner marketing, not a sales role. The words
  // here are the marketing branch's own medium and strong vocabulary, so the two cannot drift apart.
  const namesMarketingRole =
    /\b(marketing|brand|communications|media|campaign|programmatic|affiliate|kol|sem|press|content|social|growth)\b/i.test(titleOnly);
  if (namesSalesRole && !namesInternship && !namesMarketingRole) {
    return 'sales';
  }
  // 30 Dec 2026: the platform a consultant works on is the discipline. ERP and CRM specialists were landing in `other`
  // - 1,242 SAP, 346 Salesforce, 52 ABAP, plus ServiceNow/NetSuite/Snowflake - and a 200-row sample of `other` judged
  // 27 of them engineering. Narrow on purpose: Dynamics 365 is deliberately absent, because "Dynamics 365 Supply Chain
  // Delivery Consultant" is a logistics role where the platform is the product being configured, not the work.
  // The product name is not by itself a discipline signal. It decides only when the title also names the engineering
  // work - developer, engineer, ABAP/basis, administrator, integration, technical - and never on "consultant", "lead"
  // or "head of", which is how "Salesforce Lead Consultant" and "Head of Salesforce and Client Engagement Platforms"
  // stayed out of engineering. Architect is deliberately absent too: "ES SAP Cloud Architect" was already devops and
  // the platform word must not override a discipline a later branch answers correctly. Three cells caught this after
  // the sample showed zero wrongly-moved rows - a sample with no counterexample is not a narrow rule.
  const namesErpProduct = /\b(salesforce|sap|abap|servicenow|netsuite|snowflake|peoplesoft)\b/i.test(titleOnly);
  const namesErpEngineeringWork = /\b(developers?|engineers?|abap|basis|administrators?|admins?|integration|technical)\b/i.test(
    titleOnly
  );
  if (namesErpProduct && namesErpEngineeringWork) {
    return 'engineering';
  }
  // Short guard per QA2: technician/technical/scientist are NOT technical words here, so
  // HVAC/Maintenance/Lab/Pharmacy/Veterinary Technician classify by domain.
  // 30 Dec 2026: a named stack is software work. "TECHNICAL LEAD .NET / ANGULAR" was landing in `other` because the
  // trigger list asked for a role noun and the title named only a stack; "technical lead" alone stays out, since a
  // technical lead in a plant or a lab is not software.
  const hasTechnicalWord =
    /engineer|developer|programmer|software|architect|devops|reliability/i.test(titleOnly) ||
    /\.net\b|\bc#|\bangular\b|\breact\b|\bnode\.?js\b|\bjava\b|\bpython\b|\bgolang\b|\bphp\b|\bruby\b|\btypescript\b/i.test(
      titleOnly
    );
  // 30 Dec 2026, measured on a 200-row sample: "AI" in a title is not evidence of an AI role. Five of 200 stamped rows
  // were `ai` where the title named something else - a data scientist, a product designer, a business-strategy
  // associate, a product owner, and a nurse posting for AI training - and 4,134 of the 27,456 `ai` rows carry no AI
  // signal at all. Two changes, both narrow:
  //   (a) 'data sci' alone is a data role. It stays `ai` only when the title also carries a real AI signal, which is
  //       why it is gone from this list: "AI Data Scientist" still matches \bai\b, "Senior Data Scientist" no longer
  //       matches anything here and falls through to the data branch.
  //   (b) a title that names a role in another discipline keeps that role. The AI word can be the domain the role
  //       works in ("AI Training", "AI Neobank") without being the work.
  const namesNonAiRole =
    /\b(designer|design|product (?:manager|owner|lead)|nurse|nurses|physician|psychiatr\w*|therapist|clinician|dentist|pharmacist|medical|recruiter|accountant|paralegal)\b/i.test(
      titleOnly
    );
  if (
    !namesNonAiRole &&
    (/\bai\b/i.test(combined) ||
      combined.includes('machine learning') ||
      /\bml\b/i.test(combined) ||
      combined.includes('deep learning') ||
      combined.includes('computer vision') ||
      /\b(nlp|llm)\b/i.test(combined))
  ) {
    return 'ai';
  }
  // Owner, 12 Dec: program and project management is its own family, not a kind of product management. It sits
  // before the devops rule on purpose: a "Technical Program Manager, Infrastructure" is a program role, and the
  // platform/infrastructure terms used to claim it first. Construction keeps its own project managers - a site
  // project manager is construction, not delivery.
  // 13 Dec, owner-visible decision on the counts: the DELIVERY family moves here, the PRODUCT-MANAGER family stays in
  // product. Measured on jobs_public before this rule: product holds 4,620 delivery titles and 5,743 product-manager
  // titles, so the earlier version of this change - which moved product manager too - would have gutted product and
  // filled this category with work that is not delivery.
  //
  // Dual titles are settled by this branch running before the product rule, not by a first-word heuristic: a title
  // that names a delivery role anywhere is delivery. The five rows that made this a decision rather than a guess are
  // pinned in src/lib/jobs/__tests__/programManagementCategory.test.ts with their categories, so a future reader does
  // not have to trust that the rule was arbitrary.
  if (
    !/construction/i.test((title || '').toLowerCase()) &&
    (combined.includes('program manager') ||
      combined.includes('programme manager') ||
      combined.includes('program management') ||
      combined.includes('programme management') ||
      combined.includes('technical program') ||
      combined.includes('project manager') ||
      combined.includes('project management') ||
      /\btpm\b/i.test(combined) ||
      // Bare "scrum": "Scrum Master" is the common title, "Scrum Product Owner" is still a delivery role.
      combined.includes('scrum') ||
      combined.includes('delivery manager') ||
      combined.includes('delivery lead') ||
      combined.includes('delivery management') ||
      (/\b(program|programme) director\b/i.test(combined) &&
        !/\b(school|early childhood|education|academic|faculty|university|college|student|counseling|nursing|residency)\b/i.test(titleOnly)) ||
      combined.includes('project planner') ||
      /\bpmo\b/i.test(combined) ||
      // Coordinator, lead, administrator and specialist titles are delivery unless a technical word says otherwise:
      // "Project Lead Engineer" and "Sr. Technical Project Lead (Silicon Engineering)" are engineering roles, and 23
      // of the 207 project-lead titles in the corpus carry a technical word.
      (!hasTechnicalWord &&
        (combined.includes('project coordinator') ||
          combined.includes('program coordinator') ||
          combined.includes('programme coordinator') ||
          combined.includes('project lead') ||
          combined.includes('program lead') ||
          combined.includes('project administrator') ||
          combined.includes('program administrator') ||
          combined.includes('project specialist'))) ||
      combined.includes('release train engineer') ||
      // German delivery titles: "Projektleiter*in" and "Projektmanager" are project managers, and an English-only
      // list left 16 of them in product. "Projektmanagement" covers "im Projektmanagement-Umfeld".
      combined.includes('projektleiter') ||
      combined.includes('projektmanager') ||
      combined.includes('projektmanagement'))
  ) {
    return 'program-management';
  }

  // 14 Dec: 'cloud', 'platform' and 'infrastructure' only mean DevOps when the title also names a technical role or
  // an IT object. Measured on jobs_public - 56,308 active rows in devops/data/design/product, classified by title -
  // the three words alone were pulling in "Cloud Sales Executive" (sales), "Platform Marketing Lead" (marketing),
  // "Director, Legal Counsel - Critical Infrastructure" (legal), "Strategic Advisor - Bridges and Transportation
  // Infrastructure" (other) and every "St. Cloud, Minnesota" clinical role (healthcare). Requiring the second signal
  // moves 1,805 rows out of devops: 979 into a named category and 826 into `other`, so devops goes 18,802 -> 16,997.
  // Of the 1,805 that leave, 58 still carry a technical word and 57 of those are product-manager titles (the 58th is
  // a construction program manager), which is where they belong. The five role words below are unchanged because
  // each of them is the role rather than a word that can turn up in a sales or legal title.
  // The cost is a leadership title that says nothing else technical: "Infrastructure Lead", "Director of
  // Infrastructure" and "Infrastructure Manager" now land in `other`. That is the honest bucket for a title with no
  // other content, and those rows are the description's job at ingest, not another keyword here.
  const devopsStrongSignal =
    combined.includes('devops') ||
    /\bsre\b/i.test(combined) ||
    combined.includes('site reliability') ||
    /\bnetwork engineer\b/i.test(combined) ||
    // 15 Dec: the 14 Dec tightening took the plain IT titles with it. "Systems Administrator" names no loose word, so
    // it fell through every branch to 'other', and 396 systems-administrator/sysadmin titles sit in that bucket. The
    // role word is the signal here, the same way 'network engineer' is: administering systems is the job itself.
    /\b(systems?|system) administrator\b|\bsysadmin\b/i.test(titleOnly);
  const devopsLooseWord = combined.includes('infrastructure') || combined.includes('cloud') || combined.includes('platform');
  // A department tag can confirm a devops role; it cannot create one out of a title that names no IT object. Every ATS
  // adapter feeds the source's department into `tags` (lever passes team+department, workable/ashby/bamboohr pass
  // department, smartrecruiters passes function+department), so a team called "Cloud" made "Staff Instrumentation &
  // Controls Engineer, Deployment" devops on the word 'engineer' alone. Measured 14 Dec: 2,391 of 21,170 active devops
  // rows carry no devops word in their own title, and that is how they got there.
  const devopsLooseWordInTitle = /infrastructure|cloud|platform/.test(titleOnly);
  const devopsItObjectInTitle =
    /\b(it|compute|storage|network|networking|virtualisation|virtualization|linux|kubernetes|k8s|aws|azure|gcp|oracle|database|dba|security|server|data cent(er|re)|hosting|vmware|terraform|openshift|technical|software|systems?|infra)\b/i.test(
      titleOnly
    );
  const devopsItContext =
    /\b(engineer|engineering|developer|programmer|architect|administrator|admin|sysadmin|sre|reliability|operations|ops|technician|operational|devops|automation|specialist|analyst)\b/i.test(
      titleOnly
    ) || devopsItObjectInTitle;
  // The loose word counts from a tag only when the title names an IT object. When the title says the loose word
  // itself, the role word above is corroboration enough.
  const devopsLooseCorroborated = devopsLooseWordInTitle ? devopsItContext : devopsItObjectInTitle;
  // A product, program or project title stays a delivery role: "Technical Product Manager, Platform" matched on
  // 'platform' plus the word 'technical', and it is a product role. The exclusion moves 60 more rows to `product`.
  const devopsDeliveryTitle = /\b(product|program|programme|project) (manager|owner|lead|management)\b/i.test(titleOnly);
  // 15 Dec: the security half of devops only matched the English word 'security', so a threat-intelligence analyst, a
  // GRC consultant or an "Ingénieur Sécurité" fell through to 'other' once the loose words were tightened. These terms
  // name the discipline on their own, and the non-English forms are the same discipline: two of the three rows the
  // 200-row re-measure lost were French, and the corpus carries Sicherheit, segurança, seguridad, sicurezza,
  // beveiliging and güvenlik titles.
  const devopsSecuritySignal =
    /\b(security|cyber|cybersecurity|infosec|soc|siem|penetration|pentest|threat intel(?:ligence)?|vulnerab\w*|grc|iam|zero trust)\b/i.test(
      combined
    ) || /s[ée]curit[ée]|sicherheit|seguran[çc]a|seguridad|sicurezza|beveiliging|g[üu]venlik/i.test(combined);
  // A physical guard is not an information-security role, however the title is worded.
  const devopsPhysicalSecurityTitle = /security (guards?|officers?|patrol|services)|guards?|security guard|loss prevention/i.test(titleOnly);
  // 15 Dec: a loose word beside a generic role word was still enough for a sales or clinical title. "Cloud Sales
  // Specialist" is devops today because 'cloud' sits in its own title and 'specialist' counts as the role word. When
  // the title names a discipline that is not IT, the loose path stays shut and the branch for that discipline claims
  // the row instead.
  const devopsOtherDiscipline =
    /\b(sales|account executive|business development|marketing|recruit(?:er|ing|ment)|therapist|nurse|physician|accountant|bookkeep\w*|teacher|attorney|counsel)\b/i.test(
      titleOnly
    );
  // 25 Dec 2026: the function word wins over the infrastructure or security word, on all three paths. Measured live:
  // 22,637 active rows stored devops, and every one of the 20 sampled wrong rows put a business function beside an
  // infrastructure or security word - "Senior Finance Manager, Cloud Infrastructure Operations", "General Counsel,
  // Cyber Security", "Technical Recruiter, Security", "Marketing Manager, Cybersecurity", "Senior Analyst,
  // Infrastructure Finance", "Site Reliability Operations Analyst - Legal". The guard above shut only the loose path,
  // and its list had no finance or legal word, so the security and strong paths claimed these on the domain word.
  // Precedence: a title that names a business function AND no technical role noun is that function. A technical role
  // noun keeps the row in devops ("Security Engineer, Legal Tech", "DevOps Engineer - Finance Systems"): the noun says
  // what the person does, the other word says whom they do it for. 'compliance' is not a function word here: a
  // "Security Compliance Analyst" is GRC, which is the security discipline.
  const namesBusinessFunction =
    devopsOtherDiscipline ||
    /\b(finance|financial|accounting|fp&a|controller|treasury|tax|legal|paralegal|lawyer|general counsel|talent acquisition|human resources|hr|people partner|communications|pr)\b/i.test(
      titleOnly
    );
  const namesTechnicalRole =
    /\b(engineer|engineering|developer|programmer|architect|administrator|sysadmin|sre|devops|devsecops)\b/i.test(titleOnly);
  const functionWordWins = namesBusinessFunction && !namesTechnicalRole;
  if (
    !functionWordWins &&
    (devopsStrongSignal ||
      (devopsLooseWord && devopsLooseCorroborated && !devopsDeliveryTitle && !devopsOtherDiscipline) ||
      // 'security' means cyber/infosec here; guards/officers/patrol are not devops.
      (devopsSecuritySignal && !devopsPhysicalSecurityTitle))
  ) {
    return 'devops';
  }
  // 13 Dec: a title that names an engineering discipline AND says design is an engineering role, not a visual one.
  // "Structural Design Engineer" (nine rows, plus "Civil Structural Design Engineer - Nuclear") was landing in
  // `design` while "Site Civil Engineer - Steel Structures" landed in `engineering` - the same discipline, decided by
  // whether the word "design" appears. Measured on jobs_public: 3,606 active rows in `design` carry an
  // engineering-design title, 1,404 civil/structural/mechanical and 787 hardware/electrical. The hardware rows stay in
  // engineering rather than opening `electrical-engineering`, which exists in the taxonomy but holds zero active rows:
  // 787 rows is 5.9% of one category, not worth a new destination.
  const engineeringDesignTitle =
    /\b(?:civil|structural|mechanical|electrical|electronic|hardware|pcb|vlsi|asic|fpga|analog|analogue|semiconductor|embedded|circuit|silicon|chassis|hvac|piping|thermal|geotechnical|facade|tooling|jig|fixture)\b/i.test(
      titleOnly
    );
  // The title must also say design. Two rows in the corpus name an engineering discipline without saying design and
  // are not engineering roles: "Director, UX - Hardware" is a UX role that mentions hardware, and "Master - Elektro- und
  // Informationstechnik Analog Chipdesign" does not contain the word design at all (Chipdesign is one word). Requiring
  // the design word keeps both in design, and it is what makes this a rule rather than a keyword match.
  if (engineeringDesignTitle && /\b(design|designer|designs|drafting|draftsman|\bcad\b|\bbim\b)\b/i.test(titleOnly)) {
    return 'engineering';
  }
  // 15 Dec: 'ui' and a bare 'design' outranked the engineering branch further down, so "UI Engineer", "UI Developer"
  // and "Design Engineer" were design roles - 187 active design rows carry a UI engineer or developer title. A title
  // that names an engineering role is an engineering role; the discipline-design family (civil, structural, hardware)
  // already leaves for engineering in the rule above.
  const designEngineeringRole = /\b(engineer|engineering|developer|programmer)\b/i.test(titleOnly);
  if (
    // Owner, 11 Dec: was combined.includes('design') - matched inside a word, so "Designated Hitter Coach" and
    // "Designed Structures Engineer" were design. The trailing boundary alone is what fixes those two ("designated",
    // "designed"), and the -er form is spelled out because \bdesign\b does not reach "Designer". No leading boundary
    // on purpose: main pins "Master - Elektro- und Informationstechnik Analog Chipdesign" as design, a German compound
    // whose design word starts mid-word. The designEngineeringRole guard came later on main and is kept.
    (/design(?:ers?)?\b/i.test(combined) && !designEngineeringRole) ||
    (/\b(ui|ux)\b/i.test(combined) && !designEngineeringRole) ||
    combined.includes('product design') ||
    combined.includes('graphic design') ||
    // Visual-storytelling roles are design (owner example: Hearst news
    // photographers were falling into the old engineering fallback).
    // Title-tech guard: 'Photographer Software Engineer' is engineering.
    (!hasTechnicalWord &&
      /\b(photographers?|videographers?|photo editors?|video editors?|cinematographers?|photojournalists?)\b/i.test(combined))
  ) {
    return 'design';
  }
  // 13 Dec: the product-manager family stays here and the delivery family left for program-management above. These
  // are the titles a reader who picks Product expects to see; 'technical product manager' is one of them, which is why
  // it must not be caught by the bare-tpm term in the branch above.
  if (
    combined.includes('product manager') ||
    // 13 Dec: 'product owner' was reaching 'other' here while categoryTitleFallback, occupationClassifier and
    // jobFunctionFilter all filed it under product. The program/project split moved the delivery terms out of this
    // rule; the product owner stayed behind with no rule to claim it.
    combined.includes('product owner') ||
    combined.includes('product management') ||
    combined.includes('product lead') ||
    combined.includes('head of product') ||
    combined.includes('director of product') ||
    combined.includes('vp product') ||
    combined.includes('vp of product') ||
    combined.includes('product analyst') ||
    combined.includes('product operations') ||
    combined.includes('chief product officer')
  ) {
    return 'product';
  }
  // A department label is a hint, not a verdict. When the title itself names a technical discipline, the marketing
  // words have to be in the TITLE: a tag cannot outvote it. Owner, 14 Dec - "Software Engineer" at Coface sat in
  // marketing because its department is "Strategy and Marketing - 003" while its function is Engineering, and
  // Marrina's Frontend Engineer because the department label is MARKETING. 818 active marketing rows carry
  // engineer/developer in the title; 223 of them have no marketing word in the title at all, which is this case.
  // 15 Dec: the department tag no longer decides a marketing row. Measured before this change: 6,108 active marketing
  // rows carry no marketing word in their title at all, and they sit in exactly the adapters that pass a department
  // label (ashby 1,471, smartrecruiters 1,202, workable 1,007, lever 787, bamboohr 577). A hand-check of 40 of them
  // found about half genuinely marketing (Demand Generation, KOL, Affiliate, Media) and half other disciplines
  // (Physical Therapist, Warehouse Worker, Paralegal, Zamboni Driver, Finance Officer, Sales). So the tag is not a
  // vote: the title decides. What was missing was vocabulary - "demand generation" and "campaign" were never terms in
  // this list, and "Sr. Demand Generation Manager" fell through to 'other'.
  const marketingStrongWord =
    titleOnly.includes('marketing') ||
    titleOnly.includes('growth') ||
    titleOnly.includes('content') ||
    titleOnly.includes('seo') ||
    /\binfluencer\b/i.test(titleOnly) ||
    (/\bsocial\b/i.test(titleOnly) && !/social work/i.test(titleOnly)) ||
    /\bbrand\b/i.test(titleOnly) ||
    titleOnly.includes('public relations') ||
    titleOnly.includes('demand gen');
  // A channel or a medium is not a discipline: "Communications Engineer", "Media Technician" and "Campaign Engineer"
  // are technical roles, so these words count only when the title names no technical role.
  // 'technician' and 'technical' are deliberately not technical words for the guard above (an HVAC technician is a
  // trade, not a software role), so they are excluded here by name: "Media Technician" is a hands-on job, not a
  // marketing one.
  const marketingMediumWord =
    !hasTechnicalWord &&
    !/\b(technician|technologist|technical|scientist)\b/i.test(titleOnly) &&
    (titleOnly.includes('communications') || /\b(media|campaign|programmatic|affiliate|kol|sem|press)\b/i.test(titleOnly));
  // "Community" and "culture" name a community or a medium, not a discipline, so they classify a job only when they
  // ARE the role: a Community Manager is marketing, "Software Engineers - Join our Engineering Talent Community" is
  // not, and neither is a Community Engineer. Owner, 14 Dec - the Forterro row is the second case.
  // 15 Dec: 'officer', 'coordinator', 'associate' and 'intern' are role words of other disciplines - a Community
  // Services Officer is public safety, a People & Culture Coordinator is hr - so they no longer qualify here.
  const isCommunityRole =
    /\b(community|culture)\b/i.test(titleOnly) &&
    /\b(manager|management|lead|leader|head|director|specialist|strategist|executive)\b/i.test(titleOnly);
  if (marketingStrongWord || marketingMediumWord || isCommunityRole) {
    return 'marketing';
  }
  // 13 Dec: "data center" is a building, not a discipline. Measured on jobs_public before this rule: 1,132 active
  // rows in `data` are data-center technicians and facilities roles, and the phrase hits 1,769 rows across ten
  // categories (292 engineering, 105 devops, 79 design, 77 program-management, 44 ai, 38 product).
  // Deliberately one phrase and not a place-word list: warehouse->logistics (2,079 rows), store->retail (2,828),
  // hotel/kitchen->hospitality (1,478) and site->engineering (824) all land correctly today, and a blacklist would
  // eat "site reliability" (503 devops rows) and "data warehouse" (53) along with the contamination. 'data' is the
  // only word in this taxonomy that names both a discipline and a building.
  // It sits here, immediately before the data branch, rather than at the top of the function on purpose: a title that
  // names a stronger discipline first keeps it. "Construction Project Safety Advisor - Data Center" is construction
  // work at a data center, and the corpus fixture pins that it must not become a data role.
  // A construction title at a data center is construction work: "Construction Project Safety Advisor - Data Center" is
  // a safety role on a construction site that happens to be a data center. Decided here as its own case, not as an
  // exclusion on the rule below, because the construction-trades branch that owns this shape sits after the data branch
  // and would never see the title.
  // The rule only fires when the title also names a facility role, so a job that is really another discipline keeps it:
  // "Recruiter, Data Center Infrastructure" is not claimed here.
  const dataCenterRole =
    /\b(technicians?|engineers?|operators?|managers?|facilit\w+|specialists?|supervisors?|leads?|directors?|coordinators?|associates?|apprentices?|mechanics?|electricians?|planners?|administrators?|admin|staff|analysts?|advisors?|consultants?)\b/i.test(
      titleOnly
    );
  if (/\bdata cent(?:er|re)\b/i.test(titleOnly) && dataCenterRole) {
    return /\bconstruction\b/i.test(titleOnly) ? 'construction-trades' : 'operations';
  }
  if (
    // Owner, 11 Dec: was combined.includes('data ') - the trailing space matched inside a word, so "Metadata
    // Specialist" was data. Whole word only.
    /\bdata\b/i.test(combined) ||
    combined.includes('data engineer') ||
    combined.includes('analytics') ||
    combined.includes('database') ||
    combined.includes('bi ')
  ) {
    return 'data';
  }
  if (
    // Owner, 11 Dec: was combined.includes('qa') - two letters, no boundary, no space needed, so "Qatar Operations
    // Manager" was qa-testing. Whole word only.
    /\bqas?\b/i.test(combined) ||
    combined.includes('quality assurance') ||
    combined.includes('test engineer') ||
    (/\b(quality (?:supervisor|officer|manager|inspector|control|technician|director|head|lead|vp)|(?:director|head|vp|lead) of quality|qc)\b/i.test(combined) &&
      !/\b(construction|welding|pipe|hvac|plumbing|ndt|roofing|civil|electrical)\b/i.test(titleOnly)) ||
    combined.includes('sdit')
  ) {
    return 'qa-testing';
  }
  // Title must not carry a technical word (Motor Controller Firmware Engineer,
  // Banking/Financial/Accounting Software Engineer are engineering), and Air
  // Traffic Controller is logistics, not finance.
  if (
    !hasTechnicalWord &&
    !/air traffic/i.test(titleOnly) &&
    (combined.includes('finance') ||
      combined.includes('financial') ||
      combined.includes('accountant') ||
      combined.includes('accounting') ||
      combined.includes('payroll') ||
      /\b(fp&a|tax|credit|collections)\b/i.test(combined) ||
      combined.includes('auditor') ||
      combined.includes('bookkeep') ||
      combined.includes('controller') ||
      combined.includes('loan officer') ||
      combined.includes('bank teller') ||
      combined.includes('banking') ||
      combined.includes('underwriter'))
  ) {
    return 'finance';
  }
  if (
    combined.includes('recruiter') ||
    (/\brecruit(?:ing|ment|er)\b/i.test(combined) &&
      !/\b(patient|donor|investor|clinical|study|participant)\s+recruit/i.test(titleOnly) &&
      !/\((?:open|ongoing|active)\s+recruit/i.test(titleOnly)) ||
    // 15 Dec: "Talent Community", "Talent Pool" and "Talent Network" are a sourcing funnel, not a job, so they no
    // longer make a row hr - "Software Engineers - Join our Engineering Talent Community" became an hr job that way
    // and is an engineering role. A real talent or recruiting role still matches below.
    (/\btalent\b/i.test(combined) && !/\btalent (?:community|pool|network|pipeline)\b/i.test(titleOnly)) ||
    combined.includes('human resources') ||
    combined.includes('people & culture') ||
    combined.includes('people and culture') ||
    // Owner, 11 Dec: this was `combined.includes('hr ')`, and `combined` is built as `${title} ${tags}` (line 1235),
    // so the trailing space was always there. That matched any title ending in "hr" ("$55-$85/hr", "$29/hr",
    // "$17/Hr") and any title containing "hr " inside a word (German "Jahr ", "EHR ", "Chris "). Whole word only, and
    // not behind a slash, hyphen or digit: a pay rate is not a person's job. HRBP is added because \bhr\b cannot
    // reach the glued form.
    HR_WORD.test(combined) ||
    /\bhrbp\b/i.test(combined)
  ) {
    return 'hr';
  }
  if (
    // 15 Dec: 'sales' matched inside "Salesforce", so a Salesforce Lead Consultant was a sales role (664 active sales
    // rows carry the product name). The word has to stand on its own; a title that is a real sales role and also
    // names the product ("Salesforce Sales Specialist") still matches the standalone word.
    /\bsales\b/i.test(combined) ||
    combined.includes('account executive') ||
    combined.includes('business development') ||
    (combined.includes('real estate') && !hasTechnicalWord) ||
    combined.includes('insurance agent') ||
    /\bbdrs?\b/i.test(combined) ||
    /\bsdrs?\b/i.test(combined)
  ) {
    return 'sales';
  }
  // Operations/admin titles must not fall through to the engineering fallback
  // (prod bug: 'Meetings and Events Coordinator' was categorized engineering).
  // Title-only matching: tags/department must not pull a job into operations.
  // The branch is skipped when the title carries a technical word, and
  // 'coordinator' alone only counts without one. Kept after hr so 'Recruiting
  // Coordinator' stays hr, and after the other specific branches so
  // 'Social Media Coordinator' stays marketing etc.

  // Classifier v2 (owner-approved, 8 Dec): title-first domain classes mapping ONLY to
  // canonical taxonomy slugs, then an explicit engineering branch (previously the
  // catch-all), then a neutral 'other' fallback. Engineering used to be the fallback,
  // which made every unmatched title 'engineering' (317k of 470k active jobs).
  // All v2 branches are title-only: tags/department never pull a job into a class.

  // Explicit engineering branch (software/tech titles the earlier branches miss).
  if (
    /engineer|developer|programmer|software|\bsde\b|\bsdet\b|full.?stack|front.?end|back.?end|coder|reliability/i.test(titleOnly)
  ) {
    return 'engineering';
  }

  // Domain classes (skipped when the title carries a technical word, so
  // 'Server Engineer' never lands in hospitality etc.).
  if (!hasTechnicalWord) {
    if (
      /\b(nurses?|nursing|\brn\b|\blvn\b|\blpn\b|\bcna\b|physicians?|doctors?|surgeons?|clinical|pharmac(?:ist|y)|patient care|dent(?:ist|al)|therapists?|radiolog\w*|medical (assistant|technician|technologist)|surgical technolog\w*|caregivers?|veterinar\w+|physiotherap\w+|optometr\w+|midwive?s?|paramedics?|\bemt\b|phlebotom\w+|home health aide|lab(oratory)? technician|(mental health|behavioral|behavioural|clinical|health) counselor)\b/i.test(titleOnly) ||
      // 30 Dec 2026, from the `other` sample: nouns this list was missing, added as whole words and without the bare
      // word "care" (which is why "customer care" and "care assistant" cannot leak in here). A title naming one of
      // these is a healthcare role whatever else it says: psychiatrist, audiologist, orthodontist, behaviour
      // technician, autism specialist, health coach, physical therapist assistant, CT tech, biomedical scientist,
      // medical coder, direct care worker, dental hygienist.
      /\b(psychiatr\w*|audiolog\w*|orthodont\w*|behavior(al)? technicians?|autism|health coach|physical therap\w*|\bpta\b|ct tech|radiograph\w*|biomedical scientist|medical cod\w*|medical bill\w*|direct care worker|dental hygienist|podiatr\w*|dietitian|nutritionist|speech (and language )?therap\w*|occupational therap\w*)\b/i.test(titleOnly)
    ) {
      return 'healthcare';
    }
    if (
      /\b(attorneys?|lawyers?|paralegals?|counsel|legal|compliance (officer|analyst|specialist)|litigation|contract (manager|administrator)|contracts administrator)\b/i.test(titleOnly)
    ) {
      return 'legal';
    }
    if (
      /\b(customer (support|service|success|care|experience)|call center|help ?desk|support (specialist|representative|agent)|client (support|success|service)|\bcx\b)\b/i.test(titleOnly)
    ) {
      return 'customer-support';
    }
    if (
      /\b(teachers?|teaching|professors?|lecturers?|instructors?|tutors?|curriculum|academic|adjunct|educators?|(school|academic|admissions?) (principal|counselor)|career counselor)\b/i.test(titleOnly) ||
      // 15 Dec: 2,485 active rows in 'other' name a coach. A school or sports coach is an education role; an agile,
      // scrum, sales, career or wellness coach is not, so those words keep the row out of this branch.
      (/\b(coach|coaches|coaching)\b/i.test(titleOnly) &&
        !/\b(agile|scrum|sales|career|executive|leadership|business|financial|money|life|health|wellness|fitness|nutrition|dating|studio|gym|pilates|yoga|barre|crossfit)\b/i.test(
          titleOnly
        ))
    ) {
      return 'education';
    }
    if (
      // Pilot Plant Operator is industrial, not logistics.
      !/pilot plant/i.test(titleOnly) &&
      /\b(warehouse|forklift|truck driver|\bcdl\b|supply chain|logistics|dispatchers?|shipping|receiving|couriers?|delivery (driver|associate)|freight|material handler|drivers?|route (driver|sales)|pilots?|flight attendants?|air traffic|loss prevention)\b/i.test(titleOnly)
    ) {
      return 'logistics';
    }
    if (
      /\b(electricians?|plumbers?|carpenters?|hvac|welders?|mechanics?|construction|roofers?|masons?|painters?|forem(?:a|e)n|laborers?|installers?|maintenance (technician|mechanic|worker)|landscap\w+|groundskeep\w+)\b/i.test(titleOnly)
    ) {
      return 'construction-trades';
    }
    if (
      ((/\b(chefs?|cooks?|commis|pastry|sous chef|waiters?|waitress\w*|bartenders?|baristas?|housekeep\w+|front desk|host(?:ess)?\b|dishwashers?|hotel|hospitality|restaurant (manager|supervisor)|banquets?)\b/i.test(titleOnly) && !/technical host/i.test(titleOnly)) ||
        // 'server' only as a restaurant role: explicit phrases, or bare 'server' without
        // admin-ish words (Server Administrator / Network Server Admin are not hospitality).
        /\b(food|cocktail|banquet|restaurant) server\b/i.test(titleOnly) ||
        // Event roles (owner-reported): managers/coordinators/planners/producers and
        // 'congresses and events' etc. Game producers are excluded; Event Marketing
        // already matched marketing earlier.
        (/\bevents?\b/i.test(titleOnly) && /\b(managers?|coordinators?|planners?|producers?|specialists?|directors?|congresses|venue|projects)\b/i.test(titleOnly) && !/game producer/i.test(titleOnly)) ||
        (/\bservers?\b/i.test(titleOnly) && !/admin(istrator)?|network|sql|linux|cloud|windows|system/i.test(titleOnly)))
    ) {
      return 'hospitality';
    }
    if (
      /\b(cashiers?|store (manager|associate|supervisor)|retail (associate|manager|sales)|merchandisers?|sales associates?|stockers?|grocery)\b/i.test(titleOnly)
    ) {
      return 'retail';
    }
  }

  // Writing/content-creation titles -> canonical 'writing' (marketing's 'content'
  // branch above still wins for marketing-flavored titles, which is fine).
  if (
    !hasTechnicalWord &&
    /\b(journalists?|reporters?|copywriters?|writers?|editors?|authors?|technical writer)\b/i.test(titleOnly) &&
    !/(video|photo|film) editor/i.test(titleOnly)
  ) {
    return 'writing';
  }

  // Operations/admin titles must not fall through to the fallback (prod bug:
  // 'Meetings and Events Coordinator' was categorized engineering). 'coordinator'
  // alone only counts without a technical word. Kept after hr so 'Recruiting
  // Coordinator' stays hr, and after the domain classes so 'Nursing Coordinator'
  // lands in healthcare.
  // Operations keeps the wider guard (technical/technician/scientist included), so
  // 'Technical Coordinator' and 'Lab Coordinator' do not land here even though the
  // domain classes above use the short guard.
  const hasOpsBlockingWord = /engineer|developer|programmer|software|architect|devops|reliability|technical|technician|scientist/i.test(titleOnly);
  if (
    !hasOpsBlockingWord &&
    (/\boperations?\b/i.test(titleOnly) ||
      /\bevents?\s+(coordinator|manager|specialist)\b/i.test(titleOnly) ||
      /\bevent\s+planner\b/i.test(titleOnly) ||
      titleOnly.includes('coordinator') ||
      titleOnly.includes('office manager') ||
      titleOnly.includes('executive assistant') ||
      titleOnly.includes('administrative') ||
      titleOnly.includes('facilities') ||
      titleOnly.includes('receptionist') ||
      titleOnly.includes('business analyst'))
  ) {
    return 'operations';
  }

  // --- Families that were landing in 'other' (12 Dec) ------------------------------------------------------
  // Measured on a 30,000-row random sample of the 'other' bucket (239,130 of 669,053 active rows): the branches
  // above moved 0.14% of it, so 'other' is not a near-miss pile, it is unclassified. These five families are the
  // largest unambiguous ones in it - behavioral health and the social-care family, grocery and store crew, field and
  // maintenance trades, travel and food service, and account management.
  //
  // Every branch here sits AFTER every existing one and only runs where the classifier was about to return 'other',
  // so no row that already has a category can move. Role nouns only, whole words only, and no bare seniority word
  // ("Manager", "Analyst", "Executive") - a title with no domain stays 'other' rather than guessing, because a wrong
  // category is worse than an honest one. Fitness ("Personal Trainer", 5,515 rows) is the biggest family left: there
  // is no wellness slug in the taxonomy, so it stays 'other' until the owner decides whether one should exist.
  {
    if (
      /\b(behaviou?r(al)?\s+(technician|analyst|therapist|interventionist|health)|rbt|bcba|bcaba|registered\s+behaviou?r|applied\s+behaviou?r\s+analysis|social\s+work(er)?|case\s+manage?r|care\s?giver|home\s+health\s+aide|direct\s+support\s+professional|speech[- ]language\s+pathologist|speech\s+therapist|physical\s+therap(y|ist)|occupational\s+therap(y|ist)|respiratory\s+therapist|pharmacy\s+technician|medical\s+assistant|medical\s+billing|dental\s+(assistant|hygienist)|radiologic\s+technologist|sonographer|phlebotomist|paramedic|hospice|patient\s+(care|access)|aide\s+(à|a)\s+domicile|auxiliaire\s+de\s+vie)\b/i.test(titleOnly)
    ) {
      return 'healthcare';
    }
    // No "sales associate" here: the sales branch above returns sales for any title containing the word "sales", so
    // an alternation for it in this block could never fire. A retail store's sales associate is sales by that rule,
    // which is the existing answer and not something this block changes.
    if (
      /\b(deli|bakery|meat\s+(cutter|clerk|wrapper)|seafood\s+(clerk|cutter)|produce\s+(clerk|associate)|grocery\s+(clerk|associate)|in[- ]store\s+shopper|personal\s+shopper|retail\s+(clerk|associate|assistant)|customer\s+service\s+(clerk|associate)|shift\s+(leader|supervisor)|team\s+member|crew\s+member|front\s+end\s+(associate|supervisor)|checkout\s+associate|stock\s+associate|receiving\s+(clerk|associate))\b/i.test(titleOnly)
    ) {
      return 'retail';
    }
    if (
      !/\b(software|cloud|data\s+center|network|it\s+support)\b/i.test(titleOnly) &&
      /\b(field\s+service\s+technician|service\s+technician|maintenance\s+(technician|supervisor|worker)|hvac|welder|welding|carpenter|roof(er|ing\s+(technician|installer))|estimator|quantity\s+surveyor|superintendent|heavy\s+equipment\s+operator|construction\s+(worker|labou?rer)|electrician|plumber|pipefitter|millwright|landscap(er|ing)|groundskeeper|janitor|custodian)\b/i.test(titleOnly) &&
      !/\b(school|district|academic)\b/i.test(titleOnly)
    ) {
      return 'construction-trades';
    }
    if (
      /\b(travel\s+(agent|consultant|specialist|advisor|customer\s+representative)|tour\s+(guide|operator)|front\s+desk|concierge|housekeep(er|ing)|barista|waiter|waitress|bartender|line\s+cook|prep\s+cook|dishwasher|catering|food\s+service\s+worker)\b/i.test(titleOnly)
    ) {
      return 'hospitality';
    }
    if (
      /\b(account\s+manager|key\s+account|territory\s+(manager|sales)|channel\s+(manager|sales)|sales\s+(representative|rep|consultant|specialist|executive|manager)|inside\s+sales|outside\s+sales|business\s+development\s+(representative|rep|manager|executive))\b/i.test(titleOnly)
    ) {
      return 'sales';
    }
  }

  // 30 Dec 2026: German titles, the largest single non-English group, mapped LAST - after every specific
  // discipline branch and immediately before the `other` fallback - so a title that already has a discipline answer
  // keeps it. It ran before them at first and that cost one collision per English discipline word that also appears
  // in a German compound: `Sicherheitsingenieur` is devops and the German list made it engineering. Guarding that one
  // word would leave the next one; running last is the same principle as the AI branch, applied once.
  //
  // The population it serves: German is the largest single non-English group in `other` - 6,879 rows carrying German
  // gender notation and 9,515 carrying a German role word, against French 4,418 and Spanish/Portuguese 1,672. A 200-row
  // German sample, keyed by id and hand-read before this rule existed, judged 157 of them placeable in a category the
  // frozen list already has (healthcare 61, construction-trades 35, logistics 13).
  //
  // The rule is a closed list of German role nouns mapped to existing categories, matched on the title with the
  // gender notation removed. Deliberately excluded, and the exclusions are the design:
  //   - Leiter, Leitung, Manager, Berater, Consultant on their own - the German form of the ambiguous-manager tail,
  //     which needs the description rather than the title;
  //   - Sachbearbeiter, Mitarbeiter, Kaufmann without a domain word - office admin and generic staff, which stay
  //     `other`;
  //   - KI (AI) - left to the AI branch, which now requires a real signal rather than the token;
  //   - Auszubildende, Werkstudent, Praktikant on their own - the noun that follows decides, and where it does not,
  //     the row stays `other`.
  // Compounds carry the domain in the prefix (Pflegefachkraft, Softwareentwickler, Kälteanlagenbauer), so the nouns
  // below are matched as stems rather than as whole words.
  const germanTitle = titleOnly.replace(/\(?\b[mwfdx]\s*\/\s*[mwfdx](?:\s*\/\s*[mwfdx]+)?\b\)?/gi, ' ').replace(/\*in\b|:in\b|\/-in\b/gi, ' ');
  const GERMAN_ROLE_RULES: Array<[RegExp, string]> = [
    [/pflegefach|pflegehilf|altenpflege|krankenpfleg|pflegepädagog|hebamme|oberärzt|oberarzt|facharzt|fachärzt|\bärzt|medizinisch|\bmfa\b|\bmta\b|\bmt-l\b|\bmtla\b|pharmazeut|zahntechniker|hörakustik|augenoptiker|logopäd|rettungssanitäter|wundmanager|laborhelfer|anästhesie/i, 'healthcare'],
    [/elektriker|elektroniker|mechatroniker|anlagenmechaniker|zerspanungsmechaniker|industriemechaniker|servicetechniker|servicemonteur|betriebstechniker|haustechniker|kälteanlagenbauer|lackierer|gießereimechaniker|monteur|handwerker|automatiker/i, 'construction-trades'],
    [/lagerlogistik|lagerist|lagermitarbeiter|fachlagerist|spedition|berufskraftfahrer|transportdienst|logistik/i, 'logistics'],
    [/buchhalter|anlagenbuchhaltung|steuerberater|kaufmann für versicherungen/i, 'finance'],
    [/verkäufer|verkaufsberater|vertriebsmitarbeiter|autoverkäufer|außendienstmitarbeiter/i, 'sales'],
    [/erzieher|heilerziehungspfleger|pädagogisch|nachhilfe|schulsekretär/i, 'education'],
    [/personalmanagement|personalentwicklung/i, 'hr'],
    [/entwickler|ingenieur|fachinformatiker|systemintegration|solution-architekt|lösungsarchitekt|systemarchitekt/i, 'engineering'],
    [/kundenbetreuer|kundendienstberater|serviceberater|kundenberater|anwendungsberater/i, 'customer-support'],
    [/filialleiter|kosmetiker/i, 'retail'],
    [/rezeption/i, 'hospitality'],
    [/rechtsanwält/i, 'legal'],
  ];
  // A taster placement names no role: "Schnupperpraktikum Industriemechaniker" is a week of looking, and mapping it on
  // the trade noun is the one over-reach the 200-row German sample caught.
  const germanTaster = /schnupperpraktik/i.test(germanTitle);
  // The language gate (30 Dec 2026): a closed list of foreign stems collides with English the first time it holds a
  // word both languages use. It did - `solution architect` sat in this list with no gate and moved an English devops
  // row to engineering. Without a gate every future entry needs a hand check against English, and that is the review
  // that gets skipped. With one, a bad entry can only misfire on titles that already look German.
  const germanSignal =
    /[äöüß]/i.test(titleOnly) ||
    /\b[mwfdx]\s*\/\s*[mwfdx]/i.test(titleOnly) ||
    /\b(für|und|mit|bei|im|der|die|das|zum|zur|von)\b/i.test(titleOnly) ||
    // A spelling that exists only in German. This is what the umlaut/notation test misses: "Pflegefachkraft",
    // "Buchhalter", "Servicetechniker" and "Kfz-Mechatroniker" carry none of the three signals above, and gating them
    // out cost 27 of the 128 recovered rows. None of these spellings is an English word, so they cannot collide the
    // way `solution architect` did.
    /\b(\w*(fachkraft|mitarbeiter|sachbearbeiter|werkstudent|ausbildung|auszubildende\w*|pflege\w*|pflegefach\w*|techniker\w*|mechaniker\w*|meister\w*|verkäufer\w*|buchhalter\w*|entwickler\w*|kaufmann|monteur\w*|erzieher\w*|hebamme|\w*arzt|\w*ärztin|praktik\w*|berater\w*|leiter\w*|ingenieur\w*))\b/i.test(
      titleOnly
    );
  if (germanSignal && !germanTaster) {
    for (const [pattern, category] of GERMAN_ROLE_RULES) {
      if (pattern.test(germanTitle)) return category;
    }
  }
  // 31 Dec 2026: the ambiguous tail. 83 of the 108 placeable `other` rows in sample B are still there, and what they
  // have in common is a generic role noun - manager, lead, technician, consultant, assistant - with no discipline word
  // to place them. Those nouns are not evidence of anything on their own: "Assistant General Manager" is retail,
  // "Assistant F&B Director" is hospitality, and the same word appears in both. So this block keys on tokens that name
  // a domain by themselves and never on the generic noun. Each line is a token that a person outside that domain would
  // not put in a job title; the generic words are deliberately absent, and the control sample of 200 titles carrying
  // manager/technician/consultant/lead/assistant with none of these tokens moves zero rows.
  const TAIL_RULES: Array<[RegExp, string]> = [
    [/\b(kyc|aml|fincrime|fin-crime|treasury|cost controls?|internal audit|audit senior|tax associate)\b/i, 'finance'],
    [/\b(nachhilfelehrer|learning support assistant|youth worker|summer camp|afterschool|after school)\b/i, 'education'],
    [/\b(gastgewerbe|event staff|kitchen manager|steward|tour leader|f&b|marine ticketing|concierge)\b/i, 'hospitality'],
    [/\b(shift lead|zone lead|store manager|assistant store manager|retail associate|customer assistant)\b/i, 'retail'],
    [/\b(patient services|cardiac telemetry|healthcare executive|licensed professional counselor|counselor \(lpc\)|care worker|direct care|orthopedist|orthodont|zahnarzt|audioloog|audiologist|audiolog)\b/i, 'healthcare'],
    [/\b(sailpoint|snowflake architect|wordpress|golang|cam-programmierer)\b/i, 'engineering'],
    [/\b(?:tech|team) lead\b.*\b(android|ios|backend|frontend|api|platform|core product|software)\b|\b(android|ios|backend|frontend|api|platform|software)\b.*\b(?:tech|team) lead\b/i, 'engineering'],
  ];
  for (const [pattern, category] of TAIL_RULES) {
    if (pattern.test(titleOnly)) return category;
  }
  // 30 Dec 2026: French titles, the same shape as the German fallback and for the same reason - the largest
  // non-English groups in `other` are French after German (4,418 rows carrying an H/F marker, 4,823 carrying a French
  // role word). A 200-row French sample keyed by id and hand-read before this rule existed judged 174 of them
  // placeable in a category the frozen list already has (engineering 49, construction-trades 30, sales 23).
  //
  // The trigger is the marker, not the role word. `commercial`, `assistant`, `consultant` and `charge` are ordinary
  // English job titles - "Salesforce Lead Consultant", "Assistant Manager", "Senior Consultant" sit in `other` today -
  // and a rule that fired on those words alone would move English rows into French buckets while a German-signal
  // control reported zero wrongly moved, because that control never sees them. So: the marker, or a role word with no
  // English reading. `chargé` only as the phrases `chargé de` / `chargé d'`, never the bare word.
  //
  // Runs last, beside the German fallback, so an English discipline branch that already answers the title keeps it.
  const frenchMarker = /\bh\s*\/\s*f\b|\bf\s*\/\s*h\b|\(\s*h\s*\/\s*f\s*\)|\(\s*f\s*\/\s*h\s*\)/i.test(titleOnly);
  const frenchTitle = titleOnly.toLowerCase();
  const FRENCH_ROLE_RULES: Array<[RegExp, string]> = [
    [/contrôleur qualité|controleur qualite|contrôle qualité|controle qualite|testeur|ingénieur qualité|ingenieur qualite|vérification & validation|verification & validation|ivvq/i, 'qa-testing'],
    [/infirmier|aide-soignant|assistant de vie|assistante de vie|assistants de vie|auxiliaire de vie|aide aux personnes âgées|aide aux personnes âgés|audioprothésiste|secrétaire médical|secretaire medical|pharmacien|kinésithérapeute|kinesitherapeute|électrophysiologie|electrophysiologie/i, 'healthcare'],
    [/référent ia|referent ia|intelligence artificielle/i, 'ai'],
    [/responsable projet|chef de projet|responsable de projet/i, 'program-management'],
    [/commercial|technico|vendeur|conseiller de vente|conseiller commercial|chargé de clientèle|charge de clientele|chargé de développement|charge de developpement|promoteur des ventes|administration des ventes/i, 'sales'],
    [/logistique|logisticien|acheteur|cariste|magasinier|approvisionneur|approvisionnement|planificateur|préparateur de commandes|preparateur de commandes|chauffeur|pilote de performance|gestionnaire des demandes/i, 'logistics'],
    [/ressources humaines|responsable rh|chargé de recrutement|charge de recrutement|responsable recrutement|gestionnaire rh/i, 'hr'],
    [/cuisinier|second de cuisine|serveur|réceptionniste|receptionniste|femme de chambre|gouvernant|équipier|equipier|extra |responsable de salle|préposé|prepose|front office|hôtelière|hoteliere|capitaine service|agent de réservation|plongeur|barman/i, 'hospitality'],
    [/chargé d'affaires travaux|charge d'affaires travaux|chargé d'affaires sav|charge d'affaires sav|conducteur de travaux|chargé de maintenance|charge de maintenance|agent polyvalent|technicien|installateur|monteur|électricien|electricien|soudeur|étancheur|etancheur|ravaleur|plombier|mécanicien|mecanicien|câbleur|cableur|chaudronnier|menuisier/i, 'construction-trades'],
    [/ingénieur|ingenieur|développeur|developpeur|dessinateur|architecte|concepteur|automaticien|informaticien|tech lead|bureau d'études|bureau d'etudes|chargé d'affaires|charge d'affaires|responsable d'exploitation|responsable qos|expert microsoft|spécialiste installation|specialiste installation|jumeaux numériques|jumeaux numeriques/i, 'engineering'],
    [/comptable|contrôleur de gestion|controleur de gestion|cost contrôleur|cost controleur|économe|econome|gestionnaire des tiers|internal control/i, 'finance'],
    [/merchandising|communication|marketing|relations presse|graphiste/i, 'marketing'],
    [/support applicatif|relation clients|service client|support technique/i, 'customer-support'],
    [/surveillant|formateur|enseignant/i, 'education'],
    [/juriste|conformité|conformite|droit des affaires/i, 'legal'],
    [/infrastructure|systèmes et réseaux|systemes et reseaux|admin système|admin systeme/i, 'devops'],
    [/styliste|designer graphique/i, 'design'],
  ];
  if (frenchMarker) {
    for (const [pattern, category] of FRENCH_ROLE_RULES) {
      if (pattern.test(frenchTitle)) return category;
    }
  }
  // Neutral fallback: unmatched titles are 'other', never 'engineering'.
  return 'other';
}

/**
 * Standard slugify function for consistent dedupe keys and slugs
 */
export function slugify(text: string | null | undefined): string {
  if (!text) return '';
  return text
    .toLowerCase()
    .trim()
    .replace(/[^\w\s-]/g, '')
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
}

/** Letters that do not decompose into a base letter plus a combining mark, so NFKD alone cannot fold them. */
const LATIN_ASCII_FOLD: Record<string, string> = {
  'ß': 'ss',
  'æ': 'ae',
  'œ': 'oe',
  'ø': 'o',
  'đ': 'd',
  'ð': 'd',
  'þ': 'th',
  'ł': 'l',
  'ı': 'i',
  'ŋ': 'n',
  'ħ': 'h',
  'ŧ': 't',
  'ĸ': 'k',
  'ſ': 's',
  'ǆ': 'dz',
  'ǉ': 'lj',
  'ǌ': 'nj',
};

const CYRILLIC_ASCII_FOLD: Record<string, string> = {
  'а': 'a', 'б': 'b', 'в': 'v', 'г': 'g', 'д': 'd', 'е': 'e', 'ё': 'e', 'ж': 'zh', 'з': 'z',
  'и': 'i', 'й': 'i', 'к': 'k', 'л': 'l', 'м': 'm', 'н': 'n', 'о': 'o', 'п': 'p', 'р': 'r',
  'с': 's', 'т': 't', 'у': 'u', 'ф': 'f', 'х': 'kh', 'ц': 'ts', 'ч': 'ch', 'ш': 'sh',
  'щ': 'shch', 'ъ': '', 'ы': 'y', 'ь': '', 'э': 'e', 'ю': 'yu', 'я': 'ya',
};

const GREEK_ASCII_FOLD: Record<string, string> = {
  'α': 'a', 'β': 'b', 'γ': 'g', 'δ': 'd', 'ε': 'e', 'ζ': 'z', 'η': 'i', 'θ': 'th', 'ι': 'i',
  'κ': 'k', 'λ': 'l', 'μ': 'm', 'ν': 'n', 'ξ': 'x', 'ο': 'o', 'π': 'p', 'ρ': 'r', 'σ': 's',
  'ς': 's', 'τ': 't', 'υ': 'y', 'φ': 'f', 'χ': 'ch', 'ψ': 'ps', 'ω': 'o',
};

/**
 * FNV-1a over UTF-16 code units, base36. Deterministic across runs and machines, no dependency, short enough to
 * keep a key readable. Used only to keep two different originals from folding to the same ASCII.
 */
function stableSlugSuffix(normalized: string): string {
  let hash = 0x811c9dc5;
  for (let i = 0; i < normalized.length; i++) {
    hash ^= normalized.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash.toString(36).padStart(7, '0');
}

/**
 * Key for matching two listings of the same role across sources. Dedupe only: this is not a slug and must not be
 * persisted as one.
 *
 * Why it exists next to slugify: slugify drops every non-ASCII letter, so "Café", "Caf" and "Café Ltd" all key to
 * "caf", and the role map in scripts/backfill-job-descriptions.ts could pair a job with another company's
 * description. slugify itself cannot be changed to fix that: its output is persisted (scripts/discovery.ts derives
 * company slugs from names, those land in company_boards.slug and, through boardSourceId, in jobs.source_id), so a
 * different slug for the same company would create a second board and duplicate its jobs. This key changes nothing
 * that is stored; it only decides which two listings match during a backfill run.
 *
 * Behaviour:
 * - NFKD folds the accent off: "Café" -> "cafe".
 * - A table covers the Latin letters that do not decompose (ß, ø, æ, đ, þ, ł, ...) and the Cyrillic and Greek
 *   alphabets: "Москва" -> "moskva", "Αθήνα" -> "athina".
 * - Anything with no ASCII mapping (CJK, Arabic, Devanagari, ...) is dropped, and the key falls back to a short
 *   deterministic FNV-1a suffix.
 * - Whenever the input is not pure ASCII, that suffix is appended, so an accented name and its ASCII twin never
 *   share a key: "Café" -> "cafe-0u94yqz" against "Cafe" -> "cafe". The suffix is stable across runs, case and
 *   Unicode composition (NFC and NFD of one name give one key).
 * - Pure ASCII input returns exactly what slugify returns, so ASCII keys are unchanged.
 */
export function dedupeSlug(text: string | null | undefined): string {
  if (!text) return '';
  if (!/[^\x00-\x7F]/.test(text)) return slugify(text);
  const normalized = text.normalize('NFKD');
  let folded = '';
  for (const ch of normalized) {
    if (/^\p{M}$/u.test(ch)) continue; // combining mark from the decomposition
    const lower = ch.toLowerCase();
    if (/^[a-z0-9]$/.test(lower) || lower === '_' || lower === '-' || /\s/.test(lower)) {
      folded += lower;
      continue;
    }
    const mapped = LATIN_ASCII_FOLD[lower] ?? CYRILLIC_ASCII_FOLD[lower] ?? GREEK_ASCII_FOLD[lower];
    if (mapped !== undefined) {
      folded += mapped;
      continue;
    }
    // Punctuation, and letters with no ASCII mapping at all, disappear exactly as slugify drops them.
  }
  const base = folded
    .replace(/[^\w\s-]/g, '')
    .replace(/[\s_-]+/g, '-')
    .replace(/^-+|-+$/g, '');
  const suffix = stableSlugSuffix(normalized.toLowerCase());
  return base ? `${base}-${suffix}` : suffix;
}
