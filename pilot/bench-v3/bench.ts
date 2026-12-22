// v3: the production contract, executed, not imitated.
//
// This imports the pipeline's own prompt, its own line numbering, and its own validator, so what is measured is
// the thing that will run: job-extraction-v1, with line-numbered quotes, stated/inferred/unknown confidence,
// travel_percent, and an inferred seniority band or work model allowed when a one-phrase basis is given.
//
// Usage: npx tsx pilot/bench-v3/bench.ts --model=granite-4-micro --limit=60 --threads=4
import fs from 'node:fs';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { SYSTEM_PROMPT } from '../../src/lib/jobs/extraction/prompt';
import { numberedLines } from '../../src/lib/jobs/extraction/transport';
import { validateExtraction, locateMissingEvidence, trimTruncatedItems } from '../../src/lib/jobs/extraction/contract';
import { jobDescriptionText } from '../../src/lib/jobs/descriptionText';

const args: Record<string, string | boolean> = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    return m ? [m[1], m[2] === undefined ? true : m[2]] : [a, true];
  })
);

const MODELS = JSON.parse(fs.readFileSync(new URL('./models.json', import.meta.url), 'utf8'));
const key = String(args.model || '');
if (!MODELS[key]) { console.error('models: ' + Object.keys(MODELS).join(', ')); process.exit(2); }
const cfg = MODELS[key];
const LIMIT = Number(args.limit || 60);
const BUDGET_MIN = Number(args['budget-minutes'] || cfg.budget || 240);
const THREADS = Number(args.threads || 4);
const PORT = Number(args.port || 8093);
const MAX_TOKENS = Number(args['max-tokens'] || 2048);
const OUT = String(args.out || new URL(`./results/${key}.json`, import.meta.url).pathname);
const SAMPLE = new URL('../bench/sample.json', import.meta.url).pathname;
const LLAMA = process.env.LLAMA_DIR || '/tmp/llama';
const GGUF = process.env.GGUF_PATH || `/tmp/model-${key}.gguf`;

fs.mkdirSync(path.dirname(OUT), { recursive: true });

type Row = {
  idx: number; id: string; cat: string; title: string; company: string; body: string;
};
const sample: Row[] = JSON.parse(fs.readFileSync(SAMPLE, 'utf8')).slice(0, LIMIT);

// ---------------------------------------------------------------- scoring helpers

const norm = (s: unknown) =>
  String(s ?? '').replace(/[\u2010\u2011\u2012\u2013\u2014\u2212]/g, '-').replace(/\s+/g, ' ').trim().toLowerCase();
const STOP = new Set('a an the and or of to in for with on at by from as is are be will you your we our their this that it its all any other new role team work working including etc'.split(' '));
function toks(s: unknown): string[] {
  return norm(s).split(/[^a-z0-9+#./-]+/).map((t) => t.replace(/^[.\-/]+|[.\-/]+$/g, '')).filter((t) => t.length > 2 && !STOP.has(t));
}
function overlap(bodySet: Set<string>, item: string): number {
  const it = toks(item);
  if (!it.length) return 1;
  return it.filter((t) => bodySet.has(t)).length / it.length;
}
function nums(s: unknown): number[] {
  return (norm(s).match(/\d[\d,]*(?:\.\d+)?/g) || []).map((x) => Number(x.replace(/,/g, '')));
}

/** Beyond the contract: a "stated" fact whose value its own quote does not support. */
function statedValueUnsupported(field: string, fact: any): boolean {
  if (!fact || fact.confidence !== 'stated') return false;
  const quotes = (fact.evidence || []).map((e: any) => e.quote).join(' ');
  const q = norm(quotes);
  const v = fact.value;
  if (v == null) return false;
  if (field === 'salary') {
    const want = [v.min, v.max].filter((x: any) => x != null).map(Number);
    if (!want.length) return false;
    const qn = nums(q);
    return want.some((w) => !qn.some((n) => Math.abs(n - w) <= Math.max(1, Math.abs(w) * 0.01)));
  }
  if (field === 'years_experience') {
    const want = [v.min, v.max].filter((x: any) => x != null).map(Number);
    if (!want.length) return false;
    const qn = nums(q);
    return want.some((w) => !qn.includes(w));
  }
  if (field === 'seniority_band') {
    const band = norm(v);
    const map: Record<string, RegExp> = {
      intern: /\bintern/, entry: /\b(entry|graduate|fresher|trainee)/, associate: /\bassociate/,
      mid: /\bmid\b/, senior: /\bsenior/, lead: /\b(lead|principal|staff)/, manager: /\bmanager/,
      director: /\bdirector/, executive: /\b(chief|vp|vice president|executive)/,
    };
    return !(map[band] ? map[band].test(q) : false);
  }
  if (field === 'work_model') return !new RegExp(String(v)).test(q);
  if (field === 'employment_type') return !norm(v).split('_').some((w) => q.includes(w));
  if (field === 'location') return !toks(v).some((t) => q.includes(t));
  return false;
}

// ---------------------------------------------------------------- run

const state = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : { model: key, cfg, rows: [], started: new Date().toISOString() };
state.model = key; state.cfg = cfg;
const done = new Set((state.rows || []).filter((r: any) => !r.error).map((r: any) => r.idx));
const save = () => fs.writeFileSync(OUT, JSON.stringify(state));

async function main() {
  const server = spawn(path.join(LLAMA, 'llama-server'), [
    '-m', GGUF, '-c', String(cfg.ctx || 8192), '-t', String(THREADS), '-np', '1',
    '--host', '127.0.0.1', '--port', String(PORT), '--no-warmup',
  ], { stdio: ['ignore', 'inherit', 'inherit'] });

  async function waitHealth(ms = 300000) {
    const t0 = Date.now();
    while (Date.now() - t0 < ms) {
      try { const r = await fetch(`http://127.0.0.1:${PORT}/health`); if (r.ok) return true; } catch {}
      await new Promise((r) => setTimeout(r, 2000));
    }
    return false;
  }
  if (!(await waitHealth())) { console.error('server unhealthy'); server.kill('SIGKILL'); process.exit(1); }

  const t0 = Date.now();
  for (const row of sample) {
    if (done.has(row.idx)) continue;
    if ((Date.now() - t0) / 60000 > BUDGET_MIN) { console.log('budget reached at ' + row.idx); break; }

    const text = jobDescriptionText(row.body || '', true);
    const user = `Numbered posting lines:\n${numberedLines(text)}`;
    const started = Date.now();
    const rec: any = { idx: row.idx, id: row.id, input_chars: text.length };

    try {
      const res = await fetch(`http://127.0.0.1:${PORT}/v1/chat/completions`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          model: 'local', temperature: 0, top_p: 1, max_tokens: MAX_TOKENS,
          messages: [{ role: 'system', content: SYSTEM_PROMPT }, { role: 'user', content: user }],
        }),
      });
      const raw = await res.text();
      if (!res.ok) throw new Error(`http ${res.status}: ${raw.slice(0, 200)}`);
      const j = JSON.parse(raw);
      const content = j.choices?.[0]?.message?.content || '';
      rec.text = content.slice(0, 12000);
      rec.finish = j.choices?.[0]?.finish_reason || null;
      rec.decode_tps = Number(j.timings?.predicted_per_second || 0);
      rec.prefill_tps = Number(j.timings?.prompt_per_second || 0);
      rec.out_tokens = Number(j.timings?.predicted_n || 0);
      rec.wall_s = +((Date.now() - started) / 1000).toFixed(2);

      let parsed: any = null;
      try { parsed = JSON.parse(content); } catch {
        const m = content.match(/\{[\s\S]*\}/);
        if (m) { try { parsed = JSON.parse(m[0]); } catch {} }
      }
      rec.parse_ok = !!parsed;

      if (parsed) {
        const located = locateMissingEvidence(parsed as any, text);
        const trimmed = trimTruncatedItems(located.payload, false);
        const result = validateExtraction(trimmed.payload, text);
        rec.contract_ok = result.ok;
        rec.located = located.located;
        rec.issues = result.ok ? [] : result.issues.map((i: any) => i.code);
        const value: any = result.ok ? (result as any).value : trimmed.payload;
        const bodySet = new Set(toks(text));

        const sections = value?.sections || {};
        let items = 0, weak = 0;
        for (const k of ['responsibilities', 'required', 'preferred', 'benefits']) {
          for (const item of sections[k] || []) {
            items++;
            if (overlap(bodySet, item.text) < 0.5) weak++;
          }
        }
        rec.items = items;
        rec.weak_items = weak;
        rec.keywords = Array.isArray(value?.keywords) ? value.keywords.length : 0;
        const facts = value?.facts || {};
        const conf = { stated: 0, inferred: 0, unknown: 0 } as Record<string, number>;
        let unsupported = 0;
        for (const [f, fact] of Object.entries<any>(facts)) {
          const c = String(fact?.confidence || 'unknown');
          conf[c] = (conf[c] || 0) + 1;
          if (statedValueUnsupported(f, fact)) { unsupported++; rec.unsupported_detail = [...(rec.unsupported_detail || []), f]; }
        }
        rec.facts_stated = conf.stated || 0;
        rec.facts_inferred = conf.inferred || 0;
        rec.facts_unknown = conf.unknown || 0;
        rec.unsupported_stated = unsupported;
        rec.summary_len = typeof value?.summary === 'string' ? value.summary.length : 0;
      }
    } catch (e) {
      rec.error = String(e).slice(0, 300);
      rec.wall_s = +((Date.now() - started) / 1000).toFixed(2);
    }
    state.rows.push(rec);
    save();
    const n = state.rows.length;
    if (n % 5 === 0) console.log(`${key} ${n} rows | parse ${rec.parse_ok} contract ${rec.contract_ok} items ${rec.items} tps ${rec.decode_tps}`);
  }

  state.finished = new Date().toISOString();
  save();
  const ok = state.rows.filter((r: any) => !r.error);
  const rate = (f: (r: any) => boolean) => ok.length ? +(ok.filter(f).length / ok.length).toFixed(3) : 0;
  state.summary = {
    rows: ok.length,
    parse_ok_rate: rate((r) => r.parse_ok),
    contract_ok_rate: rate((r) => r.contract_ok),
    rows_with_weak_items: rate((r) => (r.weak_items || 0) > 0),
    rows_with_unsupported_stated_fact: rate((r) => (r.unsupported_stated || 0) > 0),
    mean_items: +(ok.reduce((a: number, r: any) => a + (r.items || 0), 0) / Math.max(1, ok.length)).toFixed(1),
    mean_keywords: +(ok.reduce((a: number, r: any) => a + (r.keywords || 0), 0) / Math.max(1, ok.length)).toFixed(1),
    mean_facts_stated: +(ok.reduce((a: number, r: any) => a + (r.facts_stated || 0), 0) / Math.max(1, ok.length)).toFixed(1),
    mean_facts_inferred: +(ok.reduce((a: number, r: any) => a + (r.facts_inferred || 0), 0) / Math.max(1, ok.length)).toFixed(1),
    mean_decode_tps: +(ok.reduce((a: number, r: any) => a + (r.decode_tps || 0), 0) / Math.max(1, ok.length)).toFixed(2),
    mean_wall_s: +(ok.reduce((a: number, r: any) => a + (r.wall_s || 0), 0) / Math.max(1, ok.length)).toFixed(2),
    hours_per_1000: +((ok.reduce((a: number, r: any) => a + (r.wall_s || 0), 0) / Math.max(1, ok.length)) * 1000 / 3600).toFixed(2),
    issue_codes: ok.flatMap((r: any) => r.issues || []).reduce((a: Record<string, number>, c: string) => { a[c] = (a[c] || 0) + 1; return a; }, {}),
  };
  fs.writeFileSync(OUT, JSON.stringify(state));
  console.log(JSON.stringify(state.summary, null, 1));
  server.kill('SIGTERM');
  process.exit(0);

}

main().catch((e) => { console.error(e); process.exit(1); });
