// Local CPU bench: llama.cpp server + the extraction prompt, scored by score.mjs.
//
// Usage: node pilot/bench/bench.mjs --model=llama32-3b [--limit=200] [--budget-minutes=240] [--threads=4]
// Writes pilot/bench/results/<model>.json after every row (resumable: a rerun skips idx already done).
import fs from 'node:fs';
import path from 'node:path';
import { spawn, execSync } from 'node:child_process';
import { scoreRow, summarise, cleanText } from './score.mjs';

const args = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    return m ? [m[1], m[2] === undefined ? true : m[2]] : [a, true];
  })
);

const MODELS = JSON.parse(fs.readFileSync(new URL('./models.json', import.meta.url), 'utf8'));
const key = args.model;
if (!key || !MODELS[key]) {
  console.error('models: ' + Object.keys(MODELS).join(', '));
  process.exit(2);
}
const cfg = MODELS[key];
const LIMIT = Number(args.limit || 200);
const BUDGET_MIN = Number(args['budget-minutes'] || (cfg.budget || 240));
const THREADS = Number(args.threads || 4);
const PORT = Number(args.port || 8091);
const OUT = args.out || new URL(`./results/${key}.json`, import.meta.url).pathname;
const PROMPT = fs.readFileSync(new URL('./prompt.txt', import.meta.url), 'utf8');
const SAMPLE = args.sample || new URL('../bench/sample.json', import.meta.url).pathname;
const LLAMA = process.env.LLAMA_DIR || '/tmp/llama';
const GGUF = process.env.GGUF_PATH || `/tmp/model-${key}.gguf`;

fs.mkdirSync(path.dirname(OUT), { recursive: true });

const state = fs.existsSync(OUT)
  ? JSON.parse(fs.readFileSync(OUT, 'utf8'))
  : { model: key, cfg, started: new Date().toISOString(), rows: [], server: {} };
state.model = key;
state.cfg = cfg;
const done = new Set(state.rows.filter((r) => !r.error).map((r) => r.idx));

function save() {
  fs.writeFileSync(OUT, JSON.stringify(state, null, 0));
}

function gitCommit(msg) {
  if (!process.env.CI_COMMIT) return;
  try {
    execSync(`git add ${OUT} && git commit -q -m "${msg}" || true`, { stdio: 'ignore' });
    execSync('git pull --rebase -q origin HEAD && git push -q', { stdio: 'ignore' });
  } catch (e) {
    console.log('commit skipped: ' + String(e).slice(0, 120));
  }
}

const server = spawn(path.join(LLAMA, 'llama-server'), [
  '-m', GGUF,
  '-c', String(cfg.ctx || 8192),
  '-t', String(THREADS),
  '-np', '1',
  '--host', '127.0.0.1',
  '--port', String(PORT),
  '--no-warmup',
], { stdio: ['ignore', 'inherit', 'inherit'] });

async function waitHealth(ms = 300000) {
  const t0 = Date.now();
  while (Date.now() - t0 < ms) {
    try {
      const r = await fetch(`http://127.0.0.1:${PORT}/health`);
      if (r.ok) return true;
    } catch {}
    await new Promise((r) => setTimeout(r, 2000));
  }
  return false;
}

if (!(await waitHealth())) {
  console.error('server did not become healthy');
  server.kill('SIGKILL');
  process.exit(1);
}

const sample = JSON.parse(fs.readFileSync(SAMPLE, 'utf8')).slice(0, LIMIT);
const t0 = Date.now();
let sinceCommit = 0;

for (const row of sample) {
  if (done.has(row.idx)) continue;
  if ((Date.now() - t0) / 60000 > BUDGET_MIN) {
    console.log('budget reached at idx ' + row.idx);
    break;
  }
  const user = `TITLE: ${row.title}\nCOMPANY: ${row.company}\n\nPOSTING:\n${cleanText(row.body || '').slice(0, 12000)}`;
  const started = Date.now();
  let rec = { idx: row.idx, id: row.id, at: new Date().toISOString() };
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/v1/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        model: 'local',
        temperature: 0,
        top_p: 1,
        max_tokens: 900,
        messages: [
          { role: 'system', content: PROMPT },
          { role: 'user', content: user },
        ],
      }),
    });
    const txt = await res.text();
    if (!res.ok) throw new Error(`http ${res.status}: ${txt.slice(0, 200)}`);
    const j = JSON.parse(txt);
    const content = j.choices?.[0]?.message?.content || '';
    const tm = j.timings || {};
    rec.text = content.slice(0, 6000);
    rec.decode_tps = Number(tm.predicted_per_second || 0);
    rec.prefill_tps = Number(tm.prompt_per_second || 0);
    rec.prompt_tokens = Number(tm.prompt_n || 0);
    rec.out_tokens = Number(tm.predicted_n || 0);
    rec.wall_s = +((Date.now() - started) / 1000).toFixed(2);
    Object.assign(rec, scoreRow(row, content));
  } catch (e) {
    rec.error = String(e).slice(0, 300);
    rec.wall_s = +((Date.now() - started) / 1000).toFixed(2);
  }
  state.rows.push(rec);
  save();
  sinceCommit++;
  if (sinceCommit >= 25) { sinceCommit = 0; gitCommit(`bench ${key}: ${state.rows.length} rows`); }
  const n = state.rows.length;
  if (n % 10 === 0) console.log(`${key} ${n} rows, last ${rec.wall_s}s, decode ${rec.decode_tps || 0} t/s, invented ${rec.invented_count ?? '-'}`);
}

state.summary = summarise(state.rows.filter((r) => !r.error));
state.finished = new Date().toISOString();
save();
gitCommit(`bench ${key}: final ${state.rows.length} rows`);
console.log(JSON.stringify(state.summary, null, 2));
server.kill('SIGTERM');
process.exit(0);
