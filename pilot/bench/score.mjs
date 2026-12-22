// Scoring for the job-extraction bench (pilot/bench). Pure functions, no dependencies.
//
// Two questions per row, in the order the owner cares about:
//   1. did the model put a value in the output that the posting does not support?  (invention)
//   2. did it leave empty something the posting does state?                        (miss)
// "Does it parse" and "how fast" are counted separately.
//
// The oracles for (2) are deterministic rules over the posting text, not a second model. They are
// conservative: a field only counts as "stated" when a pattern matches, so the miss rate is measured
// against a floor, not a ceiling. Coverage is reported per field so a low denominator is visible.

export const SECTIONS = ['responsibilities', 'required', 'preferred', 'benefits'];
export const FACT_KEYS = ['location', 'employment_type', 'work_model', 'seniority', 'salary', 'years_experience'];

export const norm = (s) =>
  String(s ?? '')
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

const STOP = new Set(
  ('a an the and or of to in for with on at by from as is are be will you your we our their this that it its all any other new role team work working including etc who what').split(' ')
);

export function tokens(s) {
  return norm(s)
    .split(/[^a-z0-9+#./-]+/)
    .map((t) => t.replace(/^[.\-/]+|[.\-/]+$/g, ''))
    .filter((t) => t.length > 2 && !STOP.has(t));
}

function numbersIn(s) {
  return (norm(s).match(/\d[\d,]*(?:\.\d+)?/g) || []).map((x) => Number(x.replace(/,/g, '')));
}

/** The quote has to appear in the posting. This is the anti-invention gate the pilot already uses. */
export function quoteGrounded(body, quote) {
  const q = norm(quote);
  if (q.length < 8) return false;
  return norm(body).includes(q);
}

/** A section item is grounded when almost all of its content words and every number it carries are in the body. */
export function itemGrounded(body, item) {
  const it = tokens(item);
  if (!it.length) return true;
  const bt = new Set(tokens(body));
  const hit = it.filter((t) => bt.has(t)).length;
  const bn = new Set(numbersIn(body));
  const badNumbers = numbersIn(item).filter((n) => !bn.has(n));
  return hit / it.length >= 0.85 && badNumbers.length === 0;
}

/** A keyword is grounded when the posting names it (plural/hyphen tolerant). */
export function keywordGrounded(body, kw) {
  const b = norm(body);
  const k = norm(kw);
  if (k.length < 2) return false;
  if (b.includes(k)) return true;
  const singular = k.replace(/s$/, '');
  if (singular !== k && b.includes(singular)) return true;
  const squashed = k.replace(/[\s\-_]+/g, '');
  return squashed.length > 3 && b.replace(/[\s\-_]+/g, '').includes(squashed);
}

// ---------------------------------------------------------------- stated oracles

const CURRENCY = /(₹|\$|€|£|\b(?:rs\.?|inr|usd|eur|gbp|aed|sgd|cad|aud)\b)/i;
const PERIOD = /(\bper\s+(?:annum|year|month|hour|week)\b|\bannually\b|\byearly\b|\bmonthly\b|\bhourly\b|\bweekly\b|\blpa\b|\blakhs?\b|\bcrores?\b|\bctc\b|\bp\.?\s?a\.?\b|\/\s*(?:yr|year|month|hour|hr|week)\b|\ba\s+(?:year|month|hour)\b)/i;
const PAYWORD = /\b(salary|salaries|compensation|pay|package|stipend|remuneration|wage|wages|ctc)\b/i;

export function salaryStated(body) {
  const t = norm(body);
  const re = /[^.\n]{0,60}(?:₹|\$|€|£|\b(?:rs\.?|inr|usd|eur|gbp|aed|sgd|cad|aud)\b)[^.\n]{0,60}/gi;
  let m;
  while ((m = re.exec(t)) !== null) {
    const w = m[0];
    if (/\d/.test(w) && (PERIOD.test(w) || PAYWORD.test(w))) return true;
  }
  const re2 = /[^.\n]{0,60}\d[\d,]*(?:\.\d+)?\s*(?:-|to)?\s*\d*[\d,]*(?:\.\d+)?\s*(?:lpa|lakhs?|lacs?|crores?|k\b|per\s+(?:annum|year|month|hour)|ctc)[^.\n]{0,40}/gi;
  while ((m = re2.exec(t)) !== null) {
    if (PERIOD.test(m[0]) || PAYWORD.test(m[0])) return true;
  }
  return false;
}

export function yearsStated(body) {
  const t = norm(body);
  return /(\b\d{1,2}\s*(?:\+|plus)?\s*(?:-|to|–)?\s*\d{0,2}\s*(?:\+|plus)?\s*years?\b)/.test(t) &&
    /\b(experience|exp\b|minimum|at least|years of|yrs)/.test(t);
}

const EMPLOYMENT = [
  [/\bfull[\s-]?time\b/, 'full-time'],
  [/\bpart[\s-]?time\b/, 'part-time'],
  [/\b(contract|contractual|contractor)\b/, 'contract'],
  [/\b(intern|internship)\b/, 'internship'],
  [/\b(temporary|temp)\b/, 'temporary'],
];

export function employmentStated(body) {
  const t = norm(body);
  return EMPLOYMENT.some(([re]) => re.test(t));
}

const WORKMODEL = [
  [/\bremote(?:ly)?\b|\bwork from home\b|\bwfh\b|\btelecommut/, 'remote'],
  [/\bhybrid\b/, 'hybrid'],
  [/\bon[\s-]?site\b|\bin[\s-]?office\b|\bon[\s-]?premises?\b/, 'onsite'],
];

export function workModelStated(body) {
  const t = norm(body);
  return WORKMODEL.some(([re]) => re.test(t));
}

export function locationStated(body) {
  const raw = String(body || '');
  if (/(?:^|\n)\s*(?:location|work location|office location|based in|located in|city)\s*[:\-]\s*\S/i.test(raw)) return true;
  return /\b(?:based in|located in|office in)\s+[A-Z][A-Za-z .'-]{2,30}/.test(raw);
}

const LEVELS = [
  [/\bintern(?:ship)?\b/, 'intern'],
  [/\b(junior|jr\.?|entry[\s-]?level|graduate|fresher|trainee)\b/, 'junior'],
  [/\b(senior|sr\.?)\b/, 'senior'],
  [/\b(staff)\b/, 'lead'],
  [/\b(lead|principal)\b/, 'lead'],
  [/\b(director|head of|vp|vice president|chief)\b/, 'director'],
];

export function seniorityStated(body, title) {
  const t = norm(`${title || ''} ${body || ''}`);
  return LEVELS.some(([re]) => re.test(t));
}

// ---------------------------------------------------------------- section oracle

const HEADINGS = {
  responsibilities: /^(?:responsibilities|key responsibilities|what you(?:'| wi)ll do|what you will be doing|the role|your role|about the role|key duties|duties|essential (?:functions|duties)|job duties)\s*:?\s*$/i,
  required: /^(?:requirements|required|required qualifications|minimum qualifications|basic qualifications|qualifications|what we(?:'| a)re looking for|who you are|must have|must-haves|you have|skills and experience)\s*:?\s*$/i,
  preferred: /^(?:preferred|preferred qualifications|nice to have|nice-to-have|desired|desired skills|bonus points|bonus|pluses|plus)\s*:?\s*$/i,
  benefits: /^(?:benefits|perks|what we offer|we offer|why join us|compensation and benefits|benefits and perks|our benefits)\s*:?\s*$/i,
};

const BULLET = /^\s*(?:[-*•●▪◦·–—»✓✔▸►]|\d+[.)])\s+\S/;

/** Count bullets under each recognised heading. Used only as "the posting states this section" oracle. */
export function statedSections(body) {
  const out = { responsibilities: 0, required: 0, preferred: 0, benefits: 0 };
  let current = null;
  for (const raw of String(body || '').split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    let heading = null;
    for (const k of SECTIONS) if (HEADINGS[k].test(line)) heading = k;
    if (heading) { current = heading; continue; }
    if (BULLET.test(line) && current) out[current] += 1;
    else if (line.length > 0 && current && !BULLET.test(line)) {
      // prose under a heading still counts once, but a new unknown heading closes the section
      if (/^[A-Z][A-Za-z &/'-]{2,40}:?$/.test(line)) current = null;
    }
  }
  return out;
}

// ---------------------------------------------------------------- fact scoring

const SENIORITY_OK = {
  intern: /\bintern(?:ship)?\b/,
  junior: /\b(junior|jr\.?|entry|graduate|fresher|trainee)\b/,
  mid: /\b(mid|intermediate|associate|ii|2)\b/,
  senior: /\b(senior|sr\.?)\b/,
  lead: /\b(lead|principal|staff|head)\b/,
  director: /\b(director|vp|vice president|chief|head of)\b/,
};

function salaryScore(body, s) {
  if (!s || typeof s !== 'object') return { present: false, invented: false };
  const min = s.min, max = s.max;
  if (min == null && max == null) return { present: false, invented: false };
  const ev = s.evidence;
  if (!quoteGrounded(body, ev)) return { present: true, invented: true, why: 'salary:evidence-not-in-posting' };
  const nums = numbersIn(ev);
  const okMin = min == null || nums.some((n) => Math.abs(n - Number(min)) <= Math.max(1, Math.abs(Number(min)) * 0.01));
  const okMax = max == null || nums.some((n) => Math.abs(n - Number(max)) <= Math.max(1, Math.abs(Number(max)) * 0.01));
  if (!okMin || !okMax) return { present: true, invented: true, why: 'salary:amount-not-in-evidence' };
  if (!/^[A-Z]{3}$/.test(String(s.currency || ''))) return { present: true, invented: true, why: 'salary:currency-missing' };
  if (!/^(year|month|hour|day|week)$/.test(String(s.period || '').toLowerCase())) return { present: true, invented: true, why: 'salary:period-invalid' };
  return { present: true, invented: false };
}

function yearsScore(body, y) {
  if (!y || typeof y !== 'object') return { present: false, invented: false };
  if (y.min == null && y.max == null) return { present: false, invented: false };
  if (!quoteGrounded(body, y.evidence)) return { present: true, invented: true, why: 'years:evidence-not-in-posting' };
  const nums = numbersIn(y.evidence);
  const ok = (v) => v == null || nums.includes(Number(v));
  if (!ok(y.min) || !ok(y.max)) return { present: true, invented: true, why: 'years:number-not-in-evidence' };
  return { present: true, invented: false };
}

function valueScore(body, field, f, extra) {
  if (!f || typeof f !== 'object') return { present: false, invented: false };
  const v = f.value;
  if (v == null || String(v).trim() === '') return { present: false, invented: false };
  if (!quoteGrounded(body, f.evidence)) return { present: true, invented: true, why: `${field}:evidence-not-in-posting` };
  const ev = norm(f.evidence);
  if (field === 'seniority') {
    const band = String(v).toLowerCase();
    const re = SENIORITY_OK[band];
    if (!re || !re.test(ev)) return { present: true, invented: true, why: 'seniority:level-not-in-evidence' };
  }
  if (field === 'work_model') {
    const want = /onsite/.test(String(v).toLowerCase()) ? 'onsite' : String(v).toLowerCase();
    const hit = WORKMODEL.find(([re]) => re.test(ev));
    if (!hit || (want !== hit[1] && !(want === 'on-site' && hit[1] === 'onsite'))) return { present: true, invented: true, why: 'work_model:not-in-evidence' };
  }
  if (field === 'employment_type') {
    const hit = EMPLOYMENT.find(([re]) => re.test(ev));
    const want = norm(v).replace(/\s+/g, '-');
    if (!hit || !(want.includes(hit[1]) || hit[1].includes(want))) return { present: true, invented: true, why: 'employment_type:not-in-evidence' };
  }
  return { present: true, invented: false };
}

export function schemaIssues(obj) {
  const issues = [];
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return ['not-an-object'];
  for (const k of SECTIONS) {
    if (!Array.isArray(obj[k])) issues.push(`missing:${k}`);
    else if (obj[k].some((x) => typeof x !== 'string' || !x.trim())) issues.push(`bad-items:${k}`);
  }
  if (!Array.isArray(obj.keywords)) issues.push('missing:keywords');
  else if (obj.keywords.some((x) => typeof x !== 'string')) issues.push('bad:keywords');
  if (typeof obj.summary !== 'string') issues.push('missing:summary');
  if (!obj.facts || typeof obj.facts !== 'object' || Array.isArray(obj.facts)) issues.push('missing:facts');
  else for (const k of FACT_KEYS) if (!(k in obj.facts)) issues.push(`missing:facts.${k}`);
  return issues;
}

export function parseJson(text) {
  if (!text) return null;
  try { return JSON.parse(text); } catch {}
  const cleaned = String(text).replace(/```json/gi, '```').split('```').join('\n');
  const start = cleaned.indexOf('{');
  if (start < 0) return null;
  let depth = 0;
  for (let i = start; i < cleaned.length; i++) {
    const c = cleaned[i];
    if (c === '{') depth++;
    else if (c === '}') {
      depth--;
      if (depth === 0) {
        try { return JSON.parse(cleaned.slice(start, i + 1)); } catch { return null; }
      }
    }
  }
  return null;
}

/** Score one model answer against one posting. */
export function scoreRow(row, text) {
  const body = row.body || '';
  const obj = parseJson(text);
  const out = {
    idx: row.idx,
    parse_ok: !!obj,
    schema_ok: false,
    schema_issues: [],
    strict_ok: false,
    invented_count: 0,
    invented: [],
    missed: [],
    stated: {},
    kw_count: 0,
    summary_len: 0,
  };

  const stated = {
    salary: salaryStated(body),
    years_experience: yearsStated(body),
    employment_type: employmentStated(body),
    work_model: workModelStated(body),
    location: locationStated(body),
    seniority: seniorityStated(body, row.title),
  };
  const secStated = statedSections(body);
  for (const k of SECTIONS) stated[k] = secStated[k] >= 2;
  out.stated = stated;

  if (!obj) return out;

  const issues = schemaIssues(obj);
  out.schema_issues = issues;
  out.schema_ok = issues.length === 0;

  // sections
  for (const k of SECTIONS) {
    const items = Array.isArray(obj[k]) ? obj[k] : [];
    if (!items.length && stated[k]) out.missed.push(`section:${k}`);
    for (const item of items) {
      if (!itemGrounded(body, item)) {
        out.invented_count++;
        out.invented.push({ kind: `section:${k}`, value: String(item).slice(0, 160) });
      }
    }
  }

  // keywords
  const kws = Array.isArray(obj.keywords) ? obj.keywords.filter((x) => typeof x === 'string') : [];
  out.kw_count = kws.length;
  for (const kw of kws) {
    if (!keywordGrounded(body, kw)) {
      out.invented_count++;
      out.invented.push({ kind: 'keyword', value: kw });
    }
  }

  // summary
  const summary = typeof obj.summary === 'string' ? obj.summary : '';
  out.summary_len = summary.length;
  const bodyNums = new Set(numbersIn(body));
  for (const n of numbersIn(summary)) {
    if (!bodyNums.has(n)) {
      out.invented_count++;
      out.invented.push({ kind: 'summary:number', value: String(n) });
    }
  }

  // facts
  const facts = obj.facts && typeof obj.facts === 'object' ? obj.facts : {};
  const checks = {
    salary: salaryScore(body, facts.salary),
    years_experience: yearsScore(body, facts.years_experience),
    location: valueScore(body, 'location', facts.location),
    employment_type: valueScore(body, 'employment_type', facts.employment_type),
    work_model: valueScore(body, 'work_model', facts.work_model),
    seniority: valueScore(body, 'seniority', facts.seniority),
  };
  out.fact_present = {};
  for (const [k, c] of Object.entries(checks)) {
    out.fact_present[k] = !!c.present;
    if (c.invented) {
      out.invented_count++;
      out.invented.push({ kind: `fact:${k}`, value: c.why });
    }
    if (!c.present && stated[k]) out.missed.push(`fact:${k}`);
  }

  out.strict_ok =
    out.schema_ok && out.kw_count >= 6 && out.kw_count <= 11 && out.summary_len >= 217 && out.summary_len <= 315;
  return out;
}

export function summarise(rows) {
  const n = rows.length || 1;
  const sum = (f) => rows.reduce((a, r) => a + (f(r) || 0), 0);
  const rate = (f) => rows.filter(f).length / n;
  const fieldMiss = {};
  const stat = (k, tag) => {
    const denom = rows.filter((r) => r.stated && r.stated[k]).length;
    const miss = rows.filter((r) => r.stated && r.stated[k] && (r.missed || []).includes(`${tag}:${k}`)).length;
    return { stated_rows: denom, missed_rows: miss, miss_rate: denom ? +(miss / denom).toFixed(4) : null };
  };
  for (const k of FACT_KEYS) fieldMiss[k] = stat(k, 'fact');
  for (const k of SECTIONS) fieldMiss[k] = stat(k, 'section');
  const speeds = rows.filter((r) => r.decode_tps > 0);
  const wall = rows.filter((r) => r.wall_s > 0);
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  return {
    rows: rows.length,
    parse_ok_rate: +rate((r) => r.parse_ok).toFixed(4),
    schema_ok_rate: +rate((r) => r.schema_ok).toFixed(4),
    strict_ok_rate: +rate((r) => r.strict_ok).toFixed(4),
    invented_rows: rows.filter((r) => r.invented_count > 0).length,
    invented_row_rate: +rate((r) => r.invented_count > 0).toFixed(4),
    invented_instances: sum((r) => r.invented_count),
    invented_per_1000: +((sum((r) => r.invented_count) / n) * 1000).toFixed(1),
    missed_rows: rows.filter((r) => (r.missed || []).length > 0).length,
    missed_row_rate: +rate((r) => (r.missed || []).length > 0).toFixed(4),
    field_miss: fieldMiss,
    mean_decode_tps: +mean(speeds.map((r) => r.decode_tps)).toFixed(2),
    mean_prefill_tps: +mean(speeds.map((r) => r.prefill_tps)).toFixed(1),
    mean_wall_s: +mean(wall.map((r) => r.wall_s)).toFixed(2),
    hours_per_1000_jobs: +(mean(wall.map((r) => r.wall_s)) * 1000 / 3600).toFixed(2),
    errors: rows.filter((r) => r.error).length,
  };
}
