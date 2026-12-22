// Final scorer (v2) for the 3B bench. Same questions as score.mjs, with two corrections found while
// reading the bar model's output:
//   1. matching is on light stems, so "designs" matches "design" and "documentation" matches "document".
//      Without this a faithful paraphrase counted as an invention.
//   2. a keyword is grounded when 80% of its words are in the posting (JobRight-style keywords are
//      composed, not copied) and it carries no number the posting does not have.
// Seniority is judged against the posting body, not the title, because the title is passed separately.
// Everything is re-scored from the stored raw text, so every model is measured by the same rules.

export const SECTIONS = ['responsibilities', 'required', 'preferred', 'benefits'];
export const FACT_KEYS = ['location', 'employment_type', 'work_model', 'seniority', 'salary', 'years_experience'];

export const norm = (s) =>
  String(s ?? '')
    .replace(/[\u2010\u2011\u2012\u2013\u2014\u2212]/g, '-')
    .replace(/[\u2018\u2019\u02bc]/g, "'")
    .replace(/[\u201c\u201d]/g, '"')
    .replace(/[\u2013\u2014]/g, '-')
    .replace(/\s+/g, ' ')
    .trim()
    .toLowerCase();

const STOP = new Set(
  ('a an the and or of to in for with on at by from as is are be will you your we our their this that it its all any other new role team work working including etc who what').split(' ')
);

function stem(t) {
  if (t.length > 4 && t.endsWith('ies')) return t.slice(0, -3) + 'y';
  if (t.length > 4 && t.endsWith('ing')) return t.slice(0, -3);
  if (t.length > 4 && t.endsWith('ed')) return t.slice(0, -2);
  if (t.length > 3 && t.endsWith('es')) return t.slice(0, -2);
  if (t.length > 3 && t.endsWith('s') && !t.endsWith('ss')) return t.slice(0, -1);
  return t;
}

export function tokens(s) {
  return norm(s)
    .split(/[^a-z0-9+#./-]+/)
    .map((t) => t.replace(/^[.\-/]+|[.\-/]+$/g, ''))
    .filter((t) => t.length > 2 && !STOP.has(t))
    .map(stem);
}

const UNIT = [[/^(lpa|lakh|lakhs|lac|lacs)$/i, 100000], [/^(crore|crores|cr)$/i, 10000000], [/^(k|thousand)$/i, 1000], [/^(m|mn|million)$/i, 1000000]];
function numbersIn(s) {
  const t = norm(s);
  const out = [];
  const re = /(\d[\d,]*(?:\.\d+)?)\s*([a-z]*) ?(?:-|to)? ?(\d[\d,]*(?:\.\d+)?)?\s*([a-z]*)/g;
  let m;
  while ((m = re.exec(t)) !== null) {
    const mult = (u) => { for (const [rx, v] of UNIT) if (rx.test(u || '')) return v; return 1; };
    const a = Number(String(m[1]).replace(/,/g, ''));
    if (Number.isFinite(a)) out.push(Math.round(a * mult(m[2])));
    if (m[3]) { const b = Number(String(m[3]).replace(/,/g, '')); if (Number.isFinite(b)) out.push(Math.round(b * mult(m[4] || m[2]))); }
  }
  const plain = (t.match(/\d[\d,]*(?:\.\d+)?/g) || []).map((x) => Number(x.replace(/,/g, '')));
  return [...new Set([...out, ...plain])];
}

export function cleanText(html) {
  return String(html || '')
    .replace(/<script[\s\S]*?<\/script>/gi, ' ')
    .replace(/<style[\s\S]*?<\/style>/gi, ' ')
    .replace(/<br\s*\/?>/gi, '\n')
    .replace(/<\/(p|div|li|h[1-6]|tr)>/gi, '\n')
    .replace(/<[^>]+>/g, ' ')
    .replace(/&nbsp;/gi, ' ').replace(/&amp;/gi, '&').replace(/&lt;/gi, '<')
    .replace(/&gt;/gi, '>').replace(/&quot;/gi, '"').replace(/&#39;/g, "'")
    .replace(/[ \t]+/g, ' ');
}

export function quoteGrounded(body, quote, extra = '') {
  const q = norm(quote);
  if (q.length < 8) return false;
  const hay = norm(body) + ' ' + norm(cleanText(body)) + ' ' + norm(extra);
  return hay.includes(q);
}

function overlap(bodySet, itemTokens) {
  if (!itemTokens.length) return 1;
  return itemTokens.filter((t) => bodySet.has(t)).length / itemTokens.length;
}

export function itemTier(body, item, bodySet) {
  const it = tokens(item);
  const bn = new Set(numbersIn(body));
  if (numbersIn(item).some((n) => !bn.has(n))) return 'hard';
  const o = overlap(bodySet, it);
  if (o >= 0.75) return null;
  if (o >= 0.5) return 'soft';
  return 'hard';
}

export function keywordTier(body, kw, bodySet) {
  const b = norm(body);
  const k = norm(kw);
  if (k.length < 2) return 'hard';
  if (b.includes(k)) return null;
  const bn = new Set(numbersIn(body));
  if (numbersIn(kw).some((n) => !bn.has(n))) return 'hard';
  const it = tokens(kw);
  if (!it.length) return 'hard';
  const o = overlap(bodySet, it);
  if (o >= 0.8) return null;
  if (o > 0) return 'soft';
  return 'hard';
}

// ---------------------------------------------------------------- stated oracles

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
  while ((m = re2.exec(t)) !== null) if (PERIOD.test(m[0]) || PAYWORD.test(m[0])) return true;
  return false;
}

export function yearsStated(body) {
  const t = norm(body);
  const re = /(\b\d{1,2}\s*(?:\+|plus)?\s*(?:-|to|–)?\s*\d{0,2}\s*(?:\+|plus)?\s*years?\b)/g;
  let m;
  while ((m = re.exec(t)) !== null) {
    const w = t.slice(Math.max(0, m.index - 60), m.index + m[0].length + 60);
    if (/\b(experience|exp\b|minimum|at least|yrs)\b/.test(w)) return true;
  }
  return false;
}

const EMPLOYMENT = [
  [/\bfull[\s-]?time\b/, 'full-time'],
  [/\bpart[\s-]?time\b/, 'part-time'],
  [/\b(contract|contracting|contracted|contractual|contractor)\b/, 'contract'],
  [/\b(intern|internship)\b/, 'internship'],
  [/\b(temporary|temp)\b/, 'temporary'],
];

const EMP_CONTEXT = /(position|role|job|employment|type|status|basis|hours|schedule|opportunity|opening|contract of)/;
export function employmentStated(body) {
  const t = norm(body);
  for (const [re] of EMPLOYMENT) {
    const rx = new RegExp(re.source, 'g');
    let m;
    while ((m = rx.exec(t)) !== null) {
      const w = t.slice(Math.max(0, m.index - 50), m.index + m[0].length + 50);
      if (EMP_CONTEXT.test(w)) return true;
    }
  }
  return false;
}

const WORKMODEL = [
  [/\bremote(?:ly)?\b|\bwork from home\b|\bwfh\b|\btelecommut|\bà distance\b|\bteletrabajo\b|\bhomeoffice\b/, 'remote'],
  [/\bhybrid\b|\bhybride\b/, 'hybrid'],
  [/\bon[\s-]?site\b|\bin[\s-]?office\b|\bon[\s-]?premises?\b|\bwork from (?:the )?office\b|\bin[\s-]?person\b|\bsur site\b|\bvor ort\b/, 'onsite'],
];

const WM_CONTEXT = /(work|role|position|job|office|team|based|hybrid|remote|onsite|on-site|arrangement|environment)/;
export function workModelStated(body) {
  const t = norm(body);
  for (const [re] of WORKMODEL) {
    const rx = new RegExp(re.source, 'g');
    let m;
    while ((m = rx.exec(t)) !== null) {
      const w = t.slice(Math.max(0, m.index - 50), m.index + m[0].length + 50);
      if (WM_CONTEXT.test(w)) return true;
    }
  }
  return false;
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
  [/\b(staff|lead|principal)\b/, 'lead'],
  [/\b(director|head of|vp|vice president|chief)\b/, 'director'],
];

export function seniorityStated(body) {
  const t = norm(body);
  return LEVELS.some(([re]) => re.test(t));
}

const HEADINGS = {
  responsibilities: /^(?:responsibilities|key responsibilities|what you(?:'| wi)ll do|what you will be doing|the role|your role|about the role|key duties|duties|essential (?:functions|duties)|job duties)\s*:?\s*$/i,
  required: /^(?:requirements|required|required qualifications|minimum qualifications|basic qualifications|qualifications|what we(?:'| a)re looking for|who you are|must have|must-haves|you have|skills and experience)\s*:?\s*$/i,
  preferred: /^(?:preferred|preferred qualifications|nice to have|nice-to-have|desired|desired skills|bonus points|bonus|pluses|plus)\s*:?\s*$/i,
  benefits: /^(?:benefits|perks|what we offer|we offer|why join us|compensation and benefits|benefits and perks|our benefits)\s*:?\s*$/i,
};

const BULLET = /^\s*(?:[-*•●▪◦·–—»✓✔▸►]|\d+[.)])\s+\S/;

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
    else if (current && /^[A-Z][A-Za-z &/'-]{2,40}:?$/.test(line)) current = null;
  }
  return out;
}

const SENIORITY_OK = {
  intern: /\bintern(?:ship)?\b/,
  junior: /\b(junior|jr\.?|entry|graduate|fresher|trainee)\b/,
  mid: /\b(mid|intermediate|associate|ii|2)\b/,
  senior: /\b(senior|sr\.?)\b/,
  lead: /\b(lead|principal|staff|head)\b/,
  director: /\b(director|vp|vice president|chief|head of)\b/,
};

function numInBody(body, v) {
  if (v == null) return true;
  const nums = numbersIn(body);
  const tol = Math.max(1, Math.abs(Number(v)) * 0.01);
  return nums.some((n) => Math.abs(n - Number(v)) <= tol);
}

function evOk(body, f, extra) {
  return !!(f && f.evidence && quoteGrounded(body, f.evidence, extra));
}

// A value is invented when the posting does not support it. Evidence formatting (a quote wrapped in
// "the posting states ...") is scored separately as traceability, not as invention.
function salaryScore(body, s, extra) {
  if (!s || typeof s !== 'object') return { present: false, invented: false };
  if (s.min == null && s.max == null) return { present: false, invented: false };
  const evidenceOk = evOk(body, s, extra);
  if (!numInBody(body, s.min) || !numInBody(body, s.max)) return { present: true, invented: true, evidenceOk, why: 'salary:amount-not-in-posting' };
  const cur = String(s.currency || '').toUpperCase();
  const curMap = { USD: /(\$|usd)/i, EUR: /(€|eur)/i, GBP: /(£|gbp)/i, INR: /(₹|inr|rs\.?|lpa|lakh)/i, AED: /(aed|dirham)/i, SGD: /(sgd|s\$)/i };
  const curOk = curMap[cur] ? curMap[cur].test(body) : /[A-Z]{3}/.test(cur);
  if (!curOk) return { present: true, invented: true, evidenceOk, why: 'salary:currency-not-in-posting' };
  if (!/^(year|month|hour|day|week)$/.test(String(s.period || '').toLowerCase())) return { present: true, invented: true, evidenceOk, why: 'salary:period-invalid' };
  return { present: true, invented: false, evidenceOk };
}

function yearsScore(body, y, extra) {
  if (!y || typeof y !== 'object') return { present: false, invented: false };
  if (y.min == null && y.max == null) return { present: false, invented: false };
  const evidenceOk = evOk(body, y, extra);
  if (!numInBody(body, y.min) || !numInBody(body, y.max)) return { present: true, invented: true, evidenceOk, why: 'years:number-not-in-posting' };
  return { present: true, invented: false, evidenceOk };
}

function valueScore(body, field, f, extra) {
  if (!f || typeof f !== 'object') return { present: false, invented: false };
  const v = f.value;
  if (v == null || String(v).trim() === '') return { present: false, invented: false };
  const evidenceOk = evOk(body, f, extra);
  const b = norm(body);
  if (field === 'seniority') {
    const re = SENIORITY_OK[String(v).toLowerCase()];
    if (!re || !re.test(b)) return { present: true, invented: true, evidenceOk, why: 'seniority:level-not-in-posting' };
  }
  if (field === 'work_model') {
    const want = String(v).toLowerCase().replace(/[\s-]/g, '');
    const hit = WORKMODEL.find(([re]) => re.test(b));
    if (!hit || hit[1].replace(/[\s-]/g, '') !== want) return { present: true, invented: true, evidenceOk, why: 'work_model:not-in-posting' };
  }
  if (field === 'employment_type') {
    const hit = EMPLOYMENT.find(([re]) => re.test(b));
    const want = norm(v).replace(/\s+/g, '-');
    if (!hit || !(want.includes(hit[1]) || hit[1].includes(want))) return { present: true, invented: true, evidenceOk, why: 'employment_type:not-in-posting' };
  }
  if (field === 'location') {
    const it = tokens(v);
    const bs = new Set(tokens(body + ' ' + (extra || '')));
    if (!it.length || !it.some((t) => bs.has(t))) return { present: true, invented: true, evidenceOk, why: 'location:not-in-posting' };
  }
  return { present: true, invented: false, evidenceOk };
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
  if (typeof obj.summary !== 'string' || !obj.summary.trim()) issues.push('missing:summary');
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
      if (depth === 0) { try { return JSON.parse(cleaned.slice(start, i + 1)); } catch { return null; } }
    }
  }
  return null;
}

export function scoreRow(row, text) {
  const body = row.body || '';
  const bodySet = new Set(tokens(body));
  const obj = parseJson(text);
  const out = {
    idx: row.idx, parse_ok: !!obj, schema_ok: false, schema_issues: [], strict_ok: false,
    invented_count: 0, hard_count: 0, invented: [], missed: [], stated: {}, kw_count: 0, summary_len: 0,
    items: 0, sections_empty: 0,
  };

  const stated = {
    salary: salaryStated(body),
    years_experience: yearsStated(body),
    employment_type: employmentStated(body),
    work_model: workModelStated(body),
    location: locationStated(body),
    seniority: seniorityStated(body),
  };
  const secStated = statedSections(body);
  for (const k of SECTIONS) stated[k] = secStated[k] >= 2;
  out.stated = stated;

  if (!obj) return out;

  const issues = schemaIssues(obj);
  out.schema_issues = issues;
  out.schema_ok = issues.length === 0;

  for (const k of SECTIONS) {
    const items = Array.isArray(obj[k]) ? obj[k] : [];
    out.items += items.length;
    if (!items.length) out.sections_empty++;
    if (!items.length && stated[k]) out.missed.push(`section:${k}`);
    for (const item of items) {
      const tier = itemTier(body, item, bodySet);
      if (tier) {
        out.invented_count++;
        if (tier === 'hard') out.hard_count++;
        out.invented.push({ kind: `section:${k}`, tier, value: String(item).slice(0, 160) });
      }
    }
  }

  const kws = Array.isArray(obj.keywords) ? obj.keywords.filter((x) => typeof x === 'string') : [];
  out.kw_count = kws.length;
  for (const kw of kws) {
    const tier = keywordTier(body, kw, bodySet);
    if (tier) {
      out.invented_count++;
      if (tier === 'hard') out.hard_count++;
      out.invented.push({ kind: 'keyword', tier, value: kw });
    }
  }

  const summary = typeof obj.summary === 'string' ? obj.summary : '';
  out.summary_len = summary.length;
  const bodyNums = new Set(numbersIn(body));
  for (const n of numbersIn(summary)) {
    if (!bodyNums.has(n)) {
      out.invented_count++;
      out.hard_count++;
      out.invented.push({ kind: 'summary:number', tier: 'hard', value: String(n) });
    }
  }

  const facts = obj.facts && typeof obj.facts === 'object' ? obj.facts : {};
  const extra = `${row.title || ''} ${row.company || ''}`;
  const checks = {
    salary: salaryScore(body, facts.salary, extra),
    years_experience: yearsScore(body, facts.years_experience, extra),
    location: valueScore(body, 'location', facts.location, extra),
    employment_type: valueScore(body, 'employment_type', facts.employment_type, extra),
    work_model: valueScore(body, 'work_model', facts.work_model, extra),
    seniority: valueScore(body, 'seniority', facts.seniority, extra),
  };
  for (const [k, c] of Object.entries(checks)) {
    if (c.present && c.evidenceOk === false) out.evidence_fail = (out.evidence_fail || 0) + 1;
    if (c.invented) {
      out.invented_count++;
      out.hard_count++;
      out.invented.push({ kind: `fact:${k}`, tier: 'hard', value: c.why });
    }
    if (!c.present && stated[k] && k !== 'seniority') out.missed.push(`fact:${k}`);
    if (c.present) out.present_count = (out.present_count || 0) + 1;
  }

  // Summary length is enforced by the trimmer in code, so it is not part of the shape check.
  out.strict_ok = out.schema_ok && out.kw_count >= 6 && out.kw_count <= 11;
  return out;
}

export function summarise(rows) {
  const n = rows.length || 1;
  const rate = (f) => rows.filter(f).length / n;
  const mean = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : 0);
  const fieldMiss = {};
  const stat = (k, tag) => {
    const denom = rows.filter((r) => r.stated && r.stated[k]).length;
    const miss = rows.filter((r) => r.stated && r.stated[k] && (r.missed || []).includes(`${tag}:${k}`)).length;
    return { stated_rows: denom, missed_rows: miss, miss_rate: denom ? +(miss / denom).toFixed(3) : null };
  };
  for (const k of FACT_KEYS) fieldMiss[k] = stat(k, 'fact');
  for (const k of SECTIONS) fieldMiss[k] = stat(k, 'section');

  const speeds = rows.filter((r) => r.decode_tps > 0);
  const wall = rows.filter((r) => r.wall_s > 0);
  const summaryLens = rows.map((r) => r.summary_len || 0);
  return {
    rows: rows.length,
    parse_ok_rate: +rate((r) => r.parse_ok).toFixed(3),
    schema_ok_rate: +rate((r) => r.schema_ok).toFixed(3),
    strict_ok_rate: +rate((r) => r.strict_ok).toFixed(3),
    invented_rows: rows.filter((r) => r.invented_count > 0).length,
    invented_row_rate: +rate((r) => r.invented_count > 0).toFixed(3),
    invented_instances: rows.reduce((a, r) => a + (r.invented_count || 0), 0),
    invented_per_1000: +((rows.reduce((a, r) => a + (r.invented_count || 0), 0) / n) * 1000).toFixed(0),
    hard_invented_rows: rows.filter((r) => (r.hard_count || 0) > 0).length,
    hard_invented_row_rate: +rate((r) => (r.hard_count || 0) > 0).toFixed(3),
    hard_invented_per_1000: +((rows.reduce((a, r) => a + (r.hard_count || 0), 0) / n) * 1000).toFixed(0),
    seniority_returned_rate: +rate((r) => (r.present_count || 0) > 0).toFixed(3),
    rows_with_evidence_failure: rows.filter((r) => (r.evidence_fail || 0) > 0).length,
    evidence_failure_row_rate: +rate((r) => (r.evidence_fail || 0) > 0).toFixed(3),
    missed_rows: rows.filter((r) => (r.missed || []).length > 0).length,
    missed_row_rate: +rate((r) => (r.missed || []).length > 0).toFixed(3),
    field_miss: fieldMiss,
    mean_items: +mean(rows.map((r) => r.items || 0)).toFixed(1),
    all_sections_empty_rate: +rate((r) => (r.sections_empty || 0) === 4).toFixed(3),
    summary_len_median: summaryLens.sort((a, b) => a - b)[Math.floor(summaryLens.length / 2)] || 0,
    summary_in_range_rate: +rate((r) => (r.summary_len || 0) >= 217 && (r.summary_len || 0) <= 315).toFixed(3),
    summary_too_short_rate: +rate((r) => (r.summary_len || 0) < 217).toFixed(3),
    summary_too_long_rate: +rate((r) => (r.summary_len || 0) > 315).toFixed(3),
    mean_decode_tps: +mean(speeds.map((r) => r.decode_tps)).toFixed(2),
    mean_prefill_tps: +mean(speeds.map((r) => r.prefill_tps)).toFixed(1),
    mean_wall_s: +mean(wall.map((r) => r.wall_s)).toFixed(2),
    hours_per_1000_jobs: +(mean(wall.map((r) => r.wall_s)) * 1000 / 3600).toFixed(2),
    errors: rows.filter((r) => r.error).length,
  };
}
