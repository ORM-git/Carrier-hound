// The quality bar: the larger Groq model the pilot already runs, on the same prompt, same rows, same scoring.
// Usage: node pilot/bench/groq_bar.mjs [--limit=120] [--model=openai/gpt-oss-120b]
import fs from 'node:fs';
import path from 'node:path';
import { scoreRow, summarise, cleanText } from './score.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    return m ? [m[1], m[2] === undefined ? true : m[2]] : [a, true];
  })
);

const MODEL = args.model || 'openai/gpt-oss-120b';
const LIMIT = Number(args.limit || 120);
const BUDGET_MIN = Number(args['budget-minutes'] || 150);
const OUT = args.out || new URL('./results/groq-bar.json', import.meta.url).pathname;
const PROMPT = fs.readFileSync(new URL('./prompt.txt', import.meta.url), 'utf8');
const SAMPLE = args.sample || new URL('../bench/sample.json', import.meta.url).pathname;

const keys = (() => {
  const raw = (process.env.GROQ_API_KEYS || process.env.GROQ_API_KEY || '').trim();
  if (!raw) return [];
  if (raw.startsWith('[')) { try { return JSON.parse(raw).map(String).filter(Boolean); } catch {} }
  return raw.split(/[\s,;]+/).filter(Boolean);
})();
if (!keys.length) { console.error('no Groq key'); process.exit(1); }

fs.mkdirSync(path.dirname(OUT), { recursive: true });
const state = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : { model: MODEL, rows: [], started: new Date().toISOString() };
state.model = MODEL;
const done = new Set(state.rows.filter((r) => !r.error).map((r) => r.idx));
const save = () => fs.writeFileSync(OUT, JSON.stringify(state, null, 0));

let keyIdx = 0;
const win = [];
async function pace(tokens) {
  for (;;) {
    const now = Date.now();
    while (win.length && now - win[0].t > 60000) win.shift();
    if (win.reduce((a, w) => a + w.tokens, 0) + tokens <= 5000) return;
    await new Promise((r) => setTimeout(r, 1500));
  }
}

const sample = JSON.parse(fs.readFileSync(SAMPLE, 'utf8')).slice(0, LIMIT);
const t0 = Date.now();
for (const row of sample) {
  if (done.has(row.idx)) continue;
  if ((Date.now() - t0) / 60000 > BUDGET_MIN) break;
  const user = `TITLE: ${row.title}\nCOMPANY: ${row.company}\n\nPOSTING:\n${cleanText(row.body || '').slice(0, 12000)}`;
  const started = Date.now();
  const rec = { idx: row.idx, id: row.id };
  let ok = false;
  for (let attempt = 0; attempt < 5 && !ok; attempt++) {
    const est = Math.ceil((user.length + PROMPT.length) / 3.6) + 300;
    await pace(est);
    const r = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: { Authorization: `Bearer ${keys[keyIdx]}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: MODEL,
        temperature: 0,
        max_tokens: 900,
        messages: [{ role: 'system', content: PROMPT }, { role: 'user', content: user }],
      }),
    });
    const txt = await r.text();
    if (r.ok) {
      const j = JSON.parse(txt);
      const usage = j.usage || {};
      win.push({ t: Date.now(), tokens: usage.total_tokens || est });
      const content = j.choices?.[0]?.message?.content || '';
      rec.text = content.slice(0, 6000);
      rec.out_tokens = usage.completion_tokens || 0;
      rec.prompt_tokens = usage.prompt_tokens || 0;
      rec.wall_s = +((Date.now() - started) / 1000).toFixed(2);
      rec.decode_tps = rec.out_tokens && rec.wall_s ? +(rec.out_tokens / rec.wall_s).toFixed(2) : 0;
      rec.prefill_tps = 0;
      Object.assign(rec, scoreRow(row, content));
      ok = true;
      break;
    }
    const low = txt.toLowerCase();
    if (r.status === 429 && (low.includes('per day') || low.includes('daily') || low.includes('quota'))) {
      if (keyIdx < keys.length - 1) { keyIdx++; continue; }
      rec.error = 'all_keys_exhausted';
      break;
    }
    if (r.status === 429) { await new Promise((res) => setTimeout(res, 20000)); continue; }
    if (r.status >= 500) { await new Promise((res) => setTimeout(res, 8000)); continue; }
    rec.error = `${r.status}:${txt.slice(0, 200)}`;
    break;
  }
  state.rows.push(rec);
  save();
  if (state.rows.length % 10 === 0) console.log(`${MODEL} ${state.rows.length} rows, key ${keyIdx + 1}`);
  if (rec.error === 'all_keys_exhausted') break;
}

state.summary = summarise(state.rows.filter((r) => !r.error));
state.finished = new Date().toISOString();
save();
console.log(JSON.stringify(state.summary, null, 2));
