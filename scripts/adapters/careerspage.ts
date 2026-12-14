import { createHash } from 'crypto';
import { SourceAdapter, FetchContext } from './types';
import { NormalizedJob, SourceConfig } from '../types';
import { politeFetchText } from '../utils/polite-fetch';
import { cleanText, detectRemote, detectJobType, detectCategory, detectSeniority, detectRemoteEligibility } from '../utils/sanitizer';
import { extractHtmlList, HTMLLIST_TARGET_RE } from './htmllist';

/**
 * An employer's own careers page, hand-built, with no ATS behind it. target = "host/path" (no scheme, no query).
 *
 * Two shapes, detected from the page itself:
 *
 *   shape A - one server-rendered page carries the whole list. Role titles are plain text or a repeated
 *             heading/row, there is no per-role URL, and the application is an email address or a form.
 *   shape B - the page lists links to one small HTML page per role. Two-stage parse: the list, then each
 *             detail page for description and location.
 *
 * The adapter reads what the page states and nothing else. No salary, no posted date and no apply URL is
 * ever derived: posted_at is null (the same convention careerplug, embeddedjson, htmllist, icims and jazzhr
 * use), salary stays null, and a shape-A row's apply_url is the careers page itself because that is where
 * the application happens. An email application carries the address the page prints, in the description,
 * because the row has no other contact field.
 *
 * KNOWN LIMIT, and it is a limit of the source rather than of this parser: with posted_at null and the
 * heartbeat renewed on every run, neither the 7-day unseen rule nor the 45-day posted rule can retire a
 * posting. A 2016 posting on a live careers page stays live indefinitely. "What the page shows" is the
 * entire signal, so a page nobody has touched in years is indistinguishable from one updated this morning.
 *
 * A page that yields fewer than 3 rows throws: a changed page is a failed board, not an empty one.
 */

const MAX_DETAIL_PAGES = 40;

const NAV_RE = /^(home|about( us)?|contact( us)?|careers?|jobs?|apply( now| here)?|learn more|read more|view( all)? (jobs|openings|positions|roles?)|see all|login|sign ?in|blog|privacy|terms|team|culture|benefits|back|next|previous|open (positions|roles)|current openings|join us|more|details|view details?|view job|know more)$/i;
const TITLE_RE = /(engineer|developer|manager|analyst|designer|executive|intern|lead|director|officer|specialist|associate|consultant|architect|scientist|head|sales|marketing|support|administrator|coordinator|assistant|recruiter|writer|tester|qa|devops|product|data|hr|accountant|technician|trainee|representative|founding|staff|partner|researcher|operator|programmer|advisor|strategist|producer|editor|counsel|controller|supervisor|fresher)/i;
// Headings that are section furniture on these pages, never a role.
const NOT_A_ROLE_RE = /^(what we offer|our facts|benefits?|perks|why work with us|our values|how we hire|apply online|initial interview|skills assessment|final interview|offer|available positions?|open positions?|current openings?|job openings?|openings|vacancies|life at .*|our culture|awards?|honors?|clients?|testimonials?|faqs?|contact( us)?|ready to join.*|hear from.*|latest articles?|company|design|build|grow)$/i;
const SECTION_START_RE = /(available positions?|open positions?|current openings?|job openings?|open roles?|openings|vacancies|we(?:'|’|\s)?re hiring|join (our|the) team|work with us|career opportunities)/i;
const SECTION_END_RE = /(benefits?|perks|our values|why work|how we hire|life at|our culture|awards?|honors?|clients?|testimonials?|faqs?|ready to join|hear from|latest articles?|our facts)/i;
const LOCATION_RE = /(?:^|\n)\s*(?:location|job location|base location|city)\s*[:\-–]\s*([^\n<]{2,60})/i;
const JOBTYPE_RE = /(?:^|\n)\s*(?:job type|type|employment type|nature of job)\s*[:\-–]\s*([^\n<]{2,40})/i;
const EXPERIENCE_RE = /(?:^|\n)\s*(?:experience|experiences|exp)\s*[:\-–]\s*([^\n<]{1,40})/i;
const APPLY_MARKER_RE = /(apply\s*(now|here|for this)|view\s+requirements?|know\s+more|send\s+your\s+(resume|cv)|submit\s+(resume|cv)|share\s+your\s+(resume|cv))/i;
const EMAIL_RE = /[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}/i;
const APPLY_EMAIL_RE = /(?:send|share|mail|email)[^.\n]{0,60}?(?:resume|cv|profile)[^.\n]{0,40}?([a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,})/i;

function decodeEntities(s: string): string {
  return s.replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&#0?39;|&apos;/g, "'").replace(/&nbsp;/g, ' ').replace(/&middot;/g, '·').replace(/&ndash;/g, '–').replace(/&mdash;/g, '—').replace(/&rsquo;|&lsquo;/g, "'").replace(/&ldquo;|&rdquo;/g, '"')
    .replace(/&#(\d+);/g, (_, n) => String.fromCharCode(Number(n))).replace(/&#x([0-9a-f]+);/gi, (_, n) => String.fromCharCode(parseInt(n, 16)));
}

export interface CareersPageRow {
  title: string;
  /** Where the application goes: the role's own page in shape B, the careers page in shape A. */
  url: string;
  location?: string;
  jobType?: string;
  experience?: string;
  /** Text the page prints as the application instruction, when it names an email address. */
  applyNote?: string;
}

function textOf(html: string): string {
  return decodeEntities(html.replace(/<br\s*\/?>/gi, '\n').replace(/<\/(p|div|li|h\d|tr)>/gi, '\n').replace(/<[^>]+>/g, ' '))
    .replace(/[ \t]+/g, ' ')
    .replace(/\n{2,}/g, '\n')
    .trim();
}

// Lines that are prose, not roles. A responsibilities block is written as sentences and numbered lists, and on
// a page whose roles are a bare list those lines are the only thing between the parser and a page of junk.
const SENTENCE_RE = /[.;]\s*$/;
const NUMBERED_RE = /^\d{1,2}\s*[.)]\s/;
const FIELD_PREFIX_RE = /^(department|location|job type|type|experience|experiences|role|reporting|salary|qualification|qualifications|responsibilities|requirements?|about)\s*:/i;

// A role title ends in a role noun: "Senior Frontend Developer", "Head of Performance Marketing", "Video editor".
// A sentence or a slogan does not: "Lead your ideas with freedom", "A close-knit, supportive team". This is the
// cheapest semantic guard available to a parser with no model behind it, and it is the one that keeps a
// responsibilities block out of the job list.
const ROLE_NOUNS = new Set([
  'engineer','engineering','developer','development','manager','management','designer','design','executive','analyst','analytics','intern','internship','lead','leader','director','officer','specialist','consultant','architect','scientist','science','head','associate','coordinator','assistant','recruiter','recruitment','writer','tester','testing','qa','administrator','admin','administration','strategist','strategy','editor','accountant','accounts','accounting','technician','trainee','representative','operator','advisor','controller','supervisor','partner','partnerships','researcher','research','producer','counsel','marketing','sales','support','operations','product','finance','hr','people','growth','content','success','security','legal','art','video','media','brand','communications','community','business','program','project','delivery','quality','procurement','logistics','supply','chain','intelligence','learning','training','talent','acquisition','customer','client','service','services','relations','planning','compliance','risk','audit','tax','payroll','facilities','production','maintenance','owner','specialist.','intern.'
]);

const TRAILING_QUALIFIERS = new Set([
  'remote', 'hybrid', 'onsite', 'on', 'site', 'contract', 'contractual', 'fulltime', 'full', 'time', 'parttime', 'part',
  'urgent', 'immediate', 'immediately', 'hiring', 'wanted', 'required', 'openings', 'opening', 'vacancy', 'vacancies',
]);
const ROMAN = /^(i|ii|iii|iv|v|vi|vii|viii|ix|x)$/;

/**
 * Does this heading end in a role noun?
 *
 * The suffix matters and the noun is what decides. A title that ends in a level or a qualifier - "Junior CMS Developer II",
 * "SEO Executive (Remote)", "Graphic Designer 2" - ends in a role noun once that suffix is dropped, and those are the
 * ordinary board titles this adapter exists to find. Testing the raw last word dropped them and kept "Senior UX/UI
 * Designer", which is exactly backwards. So trailing level tokens, bare digits and qualifier words are skipped first.
 */
function endsInRoleNoun(t: string): boolean {
  const words = t
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, ' ')
    .trim()
    .split(/\s+/)
    .filter(Boolean);
  while (words.length > 0) {
    const w = words[words.length - 1];
    if (ROMAN.test(w) || /^\d+$/.test(w) || TRAILING_QUALIFIERS.has(w)) {
      words.pop();
      continue;
    }
    break;
  }
  return words.length > 0 && ROLE_NOUNS.has(words[words.length - 1]);
}

function titleLike(t: string): boolean {
  if (!t || t.length > 120) return false;
  const words = t.split(/\s+/).filter(Boolean).length;
  if (words < 2 || words > 10) return false;
  if (SENTENCE_RE.test(t) || NUMBERED_RE.test(t) || FIELD_PREFIX_RE.test(t)) return false;
  if (NAV_RE.test(t) || NOT_A_ROLE_RE.test(t)) return false;
  if (!TITLE_RE.test(t)) return false;
  if (/\.(pdf|docx?|xlsx?|png|jpe?g)$/i.test(t)) return false;
  if (/\$\s?\d|per hour|earn up to/i.test(t)) return false;
  return true;
}


/**
 * Same-host role links, with the anchor text read as "the longest segment that looks like a title".
 * htmllist takes the first segment, which is right for a plain anchor and wrong for a card like
 * "<span>1</span><span>Financial Analyst</span><span>Know more</span>".
 */
export function extractRoleLinks(html: string, pageUrl: string): { title: string; url: string }[] {
  const pageHost = new URL(pageUrl).hostname.toLowerCase().replace(/^www\./, '');
  const body = html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' ').slice(0, 600000);
  const seen = new Set<string>();
  const byDir = new Map<string, { title: string; url: string }[]>();
  const re = /<a\b([^>]*)>([\s\S]*?)<\/a>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    const href = /\bhref\s*=\s*["']([^"']+)["']/i.exec(m[1])?.[1];
    if (!href || /^(#|mailto:|tel:|javascript:)/i.test(href)) continue;
    let u: URL;
    try { u = new URL(decodeEntities(href), pageUrl); } catch { continue; }
    if (!/^https?:$/.test(u.protocol)) continue;
    if (u.hostname.toLowerCase().replace(/^www\./, '') !== pageHost) continue;
    if (!/(job|career|position|opening|vacanc|opportunit|role|apply|recruit|hiring)/i.test(u.pathname)) continue;
    if (u.pathname.replace(/\/$/, '') === new URL(pageUrl).pathname.replace(/\/$/, '')) continue;
    const segments = m[2]
      .replace(/<(br|\/p|\/div|\/span|\/h\d|\/li)\b[^>]*>/gi, '\n')
      .replace(/<[^>]+>/g, '\n')
      .split('\n')
      .map((t) => decodeEntities(t).replace(/\s+/g, ' ').trim())
      .filter(Boolean)
      .filter((t) => !/^\d{1,2}$/.test(t));
    const title = segments.find((t) => titleLike(t));
    if (!title) continue;
    u.hash = '';
    const key = `${u.origin}${u.pathname.replace(/\/$/, '')}${u.search}`;
    if (seen.has(key)) continue;
    seen.add(key);
    const dir = u.pathname.replace(/\/[^/]*\/?$/, '');
    if (!byDir.has(dir)) byDir.set(dir, []);
    byDir.get(dir)!.push({ title: cleanText(title), url: u.toString() });
  }
  let best: { title: string; url: string }[] = [];
  for (const g of byDir.values()) if (g.length > best.length) best = g;
  return best;
}

/**
 * Shape A: one page, titles as text. The list is bounded by its own section heading - before "Available
 * Positions" are benefits and values, after "How We Hire" are the hiring steps - so the section is cut out
 * first and only headings inside it are candidates.
 */
export function extractSinglePageRows(html: string, pageUrl: string): CareersPageRow[] {
  const body = html.replace(/<(script|style|nav|footer|header)\b[\s\S]*?<\/\1>/gi, ' ');
  const tokens: { text: string; index: number }[] = [];
  const re = /<(h[1-5]|strong|b)\b[^>]*>([\s\S]*?)<\/\1>/gi;
  let m: RegExpExecArray | null;
  while ((m = re.exec(body)) !== null) {
    const t = textOf(m[2]).replace(/\s+/g, ' ').trim();
    if (t && t.length <= 160) tokens.push({ text: t, index: m.index });
  }
  if (tokens.length === 0) return [];

  // Pick the section start: the last section heading before the run of role-like headings.
  let startAt = -1;
  for (const tk of tokens) {
    if (SECTION_START_RE.test(tk.text) && !TITLE_RE.test(tk.text)) startAt = tk.index;
  }
  let endAt = Number.POSITIVE_INFINITY;
  if (startAt >= 0) {
    for (const tk of tokens) {
      if (tk.index > startAt && SECTION_END_RE.test(tk.text) && !TITLE_RE.test(tk.text)) { endAt = tk.index; break; }
    }
  }

  const rows: CareersPageRow[] = [];
  const loose: CareersPageRow[] = [];
  const seen = new Set<string>();
  for (let i = 0; i < tokens.length; i++) {
    const tk = tokens[i];
    if (tk.index < startAt || tk.index > endAt) continue;
    // Shape A only: a heading has to end in a role noun to be a role. Shape B reads anchor text that links to a
    // role's own page, which is a strong enough signal on its own and where a title like "... (Canvas / Open edX)"
    // would otherwise be dropped for its bracket.
    if (!endsInRoleNoun(tk.text)) continue;
    const title = tk.text.replace(/^[\p{Extended_Pictographic}\p{S}+•·\-–\s]+/u, '').replace(/\s*[|–-]\s*(apply|view role).*$/i, '').trim();
    if (!titleLike(title)) continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    // The page prints the role's location, type and experience as sibling rows under the title.
    const nextIndex = i + 1 < tokens.length ? tokens[i + 1].index : Math.min(body.length, tk.index + 1200);
    const chunk = textOf(body.slice(tk.index, nextIndex));
    // A role on one of these pages is always followed by something that shows it is a vacancy: an apply
    // affordance, or the role's own location/type/experience rows. A heading with neither is body copy -
    // a requirement bullet or a section title inside a role's detail block - and counting it is how a
    // six-role page turns into thirty-seven.
    const near = textOf(body.slice(tk.index, Math.min(body.length, tk.index + 500)));
    const anchored = APPLY_MARKER_RE.test(near) || LOCATION_RE.test(near) || JOBTYPE_RE.test(near) || EXPERIENCE_RE.test(near);
    const loc = LOCATION_RE.exec(chunk)?.[1]?.trim();
    const jt = JOBTYPE_RE.exec(chunk)?.[1]?.trim();
    const exp = EXPERIENCE_RE.exec(chunk)?.[1]?.trim();
    const row: CareersPageRow = {
      title: cleanText(title),
      url: pageUrl,
      location: loc ? cleanText(loc) : undefined,
      jobType: jt ? cleanText(jt) : undefined,
      experience: exp ? cleanText(exp) : undefined,
    };
    if (anchored) rows.push(row);
    else loose.push(row);
  }
  // Some pages print a bare list - a heading per role and nothing else. If nothing on the page is anchored
  // to an apply affordance or to location/type rows, the bare headings are the list; the marker rule is a
  // filter for pages that mix roles with body copy, not a requirement.
  return rows.length >= 3 ? rows : loose;
}

/**
 * The page's own application instruction, when it names an email address. Only an explicit "send your
 * resume/CV to x@y" counts: a bare contact address in a footer is the company's general inbox, not an
 * application channel, and using it would invent one.
 */
export function extractApplyNote(html: string): string | undefined {
  const text = textOf(html.replace(/<(script|style)\b[\s\S]*?<\/\1>/gi, ' '));
  const m = APPLY_EMAIL_RE.exec(text);
  if (!m) return undefined;
  const at = m.index;
  const start = Math.max(0, text.lastIndexOf('.', at) + 1);
  const end = text.indexOf('.', at + m[0].length);
  const sentence = text.slice(start, end > 0 ? end + 1 : Math.min(text.length, at + 120)).replace(/\s+/g, ' ').trim();
  return sentence.length >= 10 && sentence.length <= 240 ? sentence : `Apply by email: ${m[0]}`;
}


/** A detail page opens with its own title (and often a "— Careers — Company" suffix); that is not description. */
export function trimLeadingTitle(text: string, title: string): string {
  let t = text.trim();
  const tl = title.toLowerCase();
  for (let i = 0; i < 3; i++) {
    if (!t.toLowerCase().startsWith(tl)) break;
    t = t.slice(title.length).replace(/^[\s—–|\-·:]+/, '');
    t = t.replace(/^Careers\s*[—–|\-·:]\s*[^\n]{0,60}\s*/i, '');
  }
  return t.trim();
}

function normalizeJobType(raw: string | undefined, title: string): NormalizedJob['job_type'] {
  const base = detectJobType(title, '');
  if (!raw) return base;
  const t = raw.toLowerCase();
  if (/intern/.test(t)) return 'internship';
  if (/part[\s-]?time/.test(t)) return 'part-time';
  if (/contract|freelance|consultant/.test(t)) return 'contract';
  if (/full[\s-]?time|permanent/.test(t)) return 'full-time';
  return base;
}

/**
 * The owner's rule for this family: every target is an Indian employer's own careers page, so a row whose
 * page prints no place carries the country at that granularity - and nothing finer is ever invented. A page
 * that names a city keeps the city.
 */
export function locationOrDefault(stated: string | undefined): string {
  const s = (stated || '').trim();
  return s.length > 0 ? s : 'India';
}

export class CareersPageAdapter implements SourceAdapter {
  readonly type = 'careerspage';

  async fetchJobs(source: SourceConfig, ctx?: FetchContext): Promise<NormalizedJob[]> {
    const target = source.target.trim().toLowerCase();
    if (!HTMLLIST_TARGET_RE.test(target) || target.includes('..')) throw new Error('careerspage: bad target');
    const pageUrl = `https://${target}`;
    const pageHost = target.split('/')[0];
    const html = await politeFetchText(pageUrl);
    if (!html || !/<(a|h[1-5]|li)\b/i.test(html)) throw new Error('careerspage: response is not an HTML page');

    // Shape B is decided first: if the page carries three or more same-host role links it is a list of
    // per-role pages and the titles come from the links, not from headings.
    // htmllist first (it handles the plain case and strips nav), then this adapter's own pass, which reads
    // cards whose title is not the anchor's first segment. Neither keeps nav out of the way for the second
    // pass on purpose: a small-company careers page often puts the whole role list in a sidebar <nav>.
    let links = extractHtmlList(html, pageUrl);
    if (links.length < 3) links = extractRoleLinks(html, pageUrl);
    const shape: 'list' | 'single' = links.length >= 3 ? 'list' : 'single';
    let rows: CareersPageRow[] = [];
    const detailText = new Map<string, string>();

    if (shape === 'list') {
      const capped = links.slice(0, MAX_DETAIL_PAGES);
      for (const link of capped) {
        let detail = '';
        try { detail = await politeFetchText(link.url); } catch { detail = ''; }
        const readable = detail ? textOf(detail.replace(/<(script|style|nav|footer|header)\b[\s\S]*?<\/\1>/gi, ' ')) : '';
        if (readable) detailText.set(link.url, readable);
        const chunk = readable;
        const loc = LOCATION_RE.exec(chunk)?.[1]?.trim();
        const jt = JOBTYPE_RE.exec(chunk)?.[1]?.trim();
        const exp = EXPERIENCE_RE.exec(chunk)?.[1]?.trim();
        rows.push({ title: link.title, url: link.url, location: loc ? cleanText(loc) : undefined, jobType: jt ? cleanText(jt) : undefined, experience: exp ? cleanText(exp) : undefined });
      }
    } else {
      rows = extractSinglePageRows(html, pageUrl);
      const note = extractApplyNote(html);
      if (note) for (const r of rows) r.applyNote = note;
    }

    if (ctx?.report) {
      // A page that lists more roles than MAX_DETAIL_PAGES is read only that far; the report says how many
      // roles the page itself listed so the evidence layer can see the board was not read to the end.
      ctx.report.pages.push({ index: 0, status: 'ok', httpStatus: 200, jobsReturned: rows.length });
      ctx.report.reportedTotal = shape === 'list' ? links.length : rows.length;
    }
    if (rows.length < 3) throw new Error(`careerspage: fewer than 3 roles found on the page (shape ${shape})`);

    const companyName = source.name.trim();
    const nowIso = new Date().toISOString();
    const slug = pageHost.replace(/[^a-z0-9]+/g, '-');
    const out: NormalizedJob[] = [];
    for (const r of rows) {
      const title = cleanText(r.title);
      // Country-level default, by the owner's rule for this family: every target is an Indian employer's
      // own careers page, so "India" is true at country granularity when the page prints no place. What is
      // never done is inventing a city - a page that names no city stays at the country, and a page that
      // names a city keeps it. Nothing else is filled: no description, no salary, no posted date.
      const location = locationOrDefault(r.location);
      const countryCode = 'IN';
      const remote = detectRemote(title, location);
      const jobId = createHash('sha1').update(`${pageHost}|${r.url}|${title}`).digest('hex').slice(0, 16);
      const detail = detailText.get(r.url);
      const body = detail ? trimLeadingTitle(cleanText(detail), title).slice(0, 6000) : '';
      // A detail page that yields almost nothing readable says nothing about the role; leave it empty
      // rather than shipping a scrap of template text as a description.
      // A detail page that only yields its own title (often "<Role> — Careers — <Company>") says nothing
      // about the role. Empty is honest; a title repeated as a description is not.
      const thin = body.length < 200 && /careers\s*[—–|]/i.test(body);
      const description = body.length >= 40 && !thin ? body : r.applyNote ? cleanText(r.applyNote) : '';
      out.push({
        source: 'careerspage',
        source_type: 'direct',
        source_job_id: `${slug}-${jobId}`,
        title,
        company: companyName,
        company_slug: slug,
        location,
        country_code: countryCode as any,
        remote,
        remote_scope: remote ? 'remote' : 'onsite',
        remote_eligibility: detectRemoteEligibility(location, remote),
        job_type: normalizeJobType(r.jobType, title),
        seniority: detectSeniority(`${title} ${r.experience || ''}`),
        description,
        apply_url: r.url,
        source_url: r.url,
        salary_text: null,
        salary_min: null,
        salary_max: null,
        currency: 'USD',
        salary_period: 'yearly',
        category: source.category || detectCategory(title, []),
        posted_at: null as any,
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
