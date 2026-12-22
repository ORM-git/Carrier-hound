// CareerMonke Layer B pilot: strict-schema skill/seniority/years extraction with a machine quote gate.
// Runs on GitHub Actions, one Groq key at a time, next key only when the current one is exhausted.
import fs from 'node:fs';

const MODEL = process.env.PILOT_MODEL || 'openai/gpt-oss-20b';
const FALLBACKS = ['openai/gpt-oss-20b', 'llama-3.3-70b-versatile', 'llama-3.1-8b-instant', 'openai/gpt-oss-120b', 'qwen/qwen3-32b'];
const SAMPLE = 'sample.json';
const OUT = 'pilot_results.json';
const TPM_BUDGET = 5200; // stay under the free-tier tokens-per-minute ceiling
const MAX_ATTEMPTS = 6;

function loadKeys() {
  const raw = (process.env.GROQ_API_KEYS || '').trim();
  if (!raw) return [];
  if (raw.startsWith('[')) {
    try { return JSON.parse(raw).map(String).map(s => s.trim()).filter(Boolean); } catch {}
  }
  return raw.split(/[\s,;]+/).map(s => s.trim()).filter(Boolean);
}

const SYS = fs.readFileSync('sys_prompt.txt', 'utf8');

const norm = s => (s || '').toLowerCase().replace(/\s+/g, ' ').trim();

function gate(body, claim) {
  const b = norm(body);
  const ev = norm(claim.evidence);
  const name = norm(claim.name);
  const quoteFound = ev.length >= 8 && b.includes(ev);
  const nameInQuote = name.length > 1 && ev.includes(name);
  return { quoteFound, nameInQuote, kept: quoteFound && nameInQuote };
}

let results = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : { started: new Date().toISOString(), rows: [], keys_used: 0, requests: 0 };
// error rows are not done: drop them so a retry re-runs them
results.rows = (results.rows || []).filter(r => !r.error);
results.model = MODEL;
const done = new Set(results.rows.map(r => r.idx));
const rows = JSON.parse(fs.readFileSync(SAMPLE, 'utf8'));
const keys = loadKeys();
if (!keys.length) { console.error('no keys'); process.exit(1); }
let keyIdx = 0;

// confirm the model exists on this key before spending an hour
let modelOk = null;
try {
  const r = await fetch('https://api.groq.com/openai/v1/models', { headers: { Authorization: `Bearer ${keys[0]}` } });
  const j = await r.json();
  const ids = (j.data || []).map(m => m.id);
  console.log('AVAILABLE_MODELS ' + JSON.stringify(ids));
  modelOk = ids.includes(MODEL) ? MODEL : (FALLBACKS.find(f => ids.includes(f)) || null);
  console.log('MODEL_CHOSEN ' + modelOk);
} catch (e) { console.log('MODEL_PROBE_FAILED ' + String(e).slice(0, 120)); }
if (!modelOk) { console.error('no usable model'); process.exit(1); }
const CHOSEN = modelOk;

const win = []; // {t, tokens}
async function pace(tokens) {
  for (;;) {
    const now = Date.now();
    while (win.length && now - win[0].t > 60000) win.shift();
    const used = win.reduce((a, w) => a + w.tokens, 0);
    if (used + tokens <= TPM_BUDGET) return;
    await new Promise(r => setTimeout(r, 1500));
  }
}

async function one(row) {
  const prompt = `TITLE: ${row.title}\nCOMPANY: ${row.company}\nPOSTING:\n${row.body}`;
  const body = {
    model: CHOSEN,
    temperature: 0,
    max_tokens: 600,
    reasoning_effort: 'low',
    response_format: { type: 'json_object' },
    messages: [{ role: 'system', content: SYS }, { role: 'user', content: prompt }],
  };
  const estTokens = Math.ceil((prompt.length + SYS.length) / 3.6) + 250;
  for (let attempt = 0; attempt < MAX_ATTEMPTS; attempt++) {
    await pace(estTokens);
    const key = keys[keyIdx];
    const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
    });
    const txt = await r.text();
    if (r.ok) {
      const j = JSON.parse(txt);
      const usage = j.usage || {};
      win.push({ t: Date.now(), tokens: (usage.total_tokens || estTokens) });
      results.requests++;
      return { ok: true, text: j.choices?.[0]?.message?.content || '', usage };
    }
    const low = txt.toLowerCase();
    if (r.status === 429 && (low.includes('quota') || low.includes('per day') || low.includes('daily') || low.includes('exhausted'))) {
      if (keyIdx < keys.length - 1) { keyIdx++; results.keys_used = Math.max(results.keys_used, keyIdx + 1); continue; }
      return { ok: false, error: 'all_keys_exhausted' };
    }
    if (r.status === 429) {
      const ra = Number(r.headers.get('retry-after'));
      const wait = Number.isFinite(ra) && ra > 0 ? Math.min(ra * 1000, 60000) : 20000;
      await new Promise(res => setTimeout(res, wait));
      continue;
    }
    if (r.status >= 500) { await new Promise(res => setTimeout(res, 8000)); continue; }
    return { ok: false, error: `${r.status}:${txt.slice(0, 200)}` };
  }
  return { ok: false, error: 'attempts_exhausted' };
}

function parseJson(text) {
  try { return JSON.parse(text); } catch {}
  const m = text.match(/\{[\s\S]*\}/);
  if (m) { try { return JSON.parse(m[0]); } catch {} }
  return null;
}

for (const row of rows) {
  if (done.has(row.idx)) continue;
  const res = await one(row);
  const rec = { idx: row.idx, id: row.id, cat: row.cat, at: new Date().toISOString() };
  if (!res.ok) {
    rec.error = res.error;
    if (res.error === 'all_keys_exhausted') { results.rows.push(rec); fs.writeFileSync(OUT, JSON.stringify(results)); console.error('exhausted at', row.idx); break; }
  } else {
    const parsed = parseJson(res.text) || {};
    const skills = Array.isArray(parsed.skills) ? parsed.skills.filter(s => s && typeof s.name === 'string').map(s => ({ name: String(s.name).slice(0, 80), evidence: String(s.evidence || '').slice(0, 400) })) : [];
    const gated = skills.map(s => ({ ...s, ...gate(row.body, s) }));
    rec.skills = gated;
    rec.skills_kept = gated.filter(s => s.kept).length;
    rec.seniority = typeof parsed.seniority === 'string' ? parsed.seniority : null;
    rec.years_min = Number.isFinite(parsed.years_min) ? parsed.years_min : null;
    rec.years_max = Number.isFinite(parsed.years_max) ? parsed.years_max : null;
    rec.usage = res.usage;
    rec.parse_ok = !!parseJson(res.text);
  }
  results.rows.push(rec);
  fs.writeFileSync(OUT, JSON.stringify(results));
  if (results.rows.length % 25 === 0) console.log('done', results.rows.length, 'keys', keyIdx + 1, 'requests', results.requests);
}
results.finished = new Date().toISOString();
results.model = CHOSEN;
results.keys_used = keyIdx + 1;
fs.writeFileSync(OUT, JSON.stringify(results));
console.log('TOTAL rows', results.rows.length, 'requests', results.requests, 'keys_used', results.keys_used);
