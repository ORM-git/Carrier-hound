// v3 bar: the larger Groq model through the pipeline's own transport, prompt and validator.
import fs from 'node:fs';
import path from 'node:path';
import { extractViaGroq } from '../../src/lib/jobs/extraction/transport';
import { validateExtraction, locateMissingEvidence, trimTruncatedItems } from '../../src/lib/jobs/extraction/contract';
import { jobDescriptionText } from '../../src/lib/jobs/descriptionText';

const args: Record<string, string | boolean> = Object.fromEntries(
  process.argv.slice(2).map((a) => {
    const m = a.match(/^--([^=]+)(?:=(.*))?$/);
    return m ? [m[1], m[2] === undefined ? true : m[2]] : [a, true];
  })
);
const MODEL = String(args.model || 'openai/gpt-oss-120b');
const LIMIT = Number(args.limit || 60);
const BUDGET_MIN = Number(args['budget-minutes'] || 200);
const OUT = String(args.out || new URL('./results/groq-bar.json', import.meta.url).pathname);
const SAMPLE = new URL('../bench/sample.json', import.meta.url).pathname;

const keys = (process.env.GROQ_API_KEYS || process.env.GROQ_API_KEY || '').split(/[\s,;]+/).filter(Boolean);
if (!keys.length) { console.error('no Groq key'); process.exit(1); }

fs.mkdirSync(path.dirname(OUT), { recursive: true });
const state = fs.existsSync(OUT) ? JSON.parse(fs.readFileSync(OUT, 'utf8')) : { model: MODEL, rows: [] };
const done = new Set((state.rows || []).filter((r: any) => !r.error).map((r: any) => r.idx));
const save = () => fs.writeFileSync(OUT, JSON.stringify(state));

const norm = (s: unknown) => String(s ?? '').replace(/\s+/g, ' ').trim().toLowerCase();
const STOP = new Set('a an the and or of to in for with on at by from as is are be will you your we our their this that it its all any other new role team work working including etc'.split(' '));
const toks = (s: unknown) => norm(s).split(/[^a-z0-9+#./-]+/).filter((t) => t.length > 2 && !STOP.has(t));

async function main() {
  const sample = JSON.parse(fs.readFileSync(SAMPLE, 'utf8')).slice(0, LIMIT);
  const t0 = Date.now();
  for (const row of sample) {
    if (done.has(row.idx)) continue;
    if ((Date.now() - t0) / 60000 > BUDGET_MIN) break;
    const text = jobDescriptionText(row.body || '', true);
    const started = Date.now();
    const rec: any = { idx: row.idx, id: row.id };
    try {
      const resp = await extractViaGroq(text, { keys, model: MODEL });
      rec.wall_s = +((Date.now() - started) / 1000).toFixed(2);
      rec.out_tokens = resp.usage?.completion_tokens || 0;
      rec.decode_tps = rec.out_tokens && rec.wall_s ? +(rec.out_tokens / rec.wall_s).toFixed(2) : 0;
      rec.parse_ok = !!resp.extraction;
      const located = locateMissingEvidence(resp.extraction as any, text);
      const trimmed = trimTruncatedItems(located.payload, false);
      const result = validateExtraction(trimmed.payload, text);
      rec.contract_ok = result.ok;
      rec.located = located.located;
      rec.issues = result.ok ? [] : result.issues.map((i: any) => i.code);
      const value: any = result.ok ? (result as any).value : trimmed.payload;
      const bodySet = new Set(toks(text));
      let items = 0, weak = 0;
      for (const k of ['responsibilities', 'required', 'preferred', 'benefits']) {
        for (const item of value?.sections?.[k] || []) { items++; if (toks(item.text).filter((t) => !bodySet.has(t)).length / Math.max(1, toks(item.text).length) > 0.5) weak++; }
      }
      rec.items = items; rec.weak_items = weak;
      rec.keywords = Array.isArray(value?.keywords) ? value.keywords.length : 0;
      const facts = value?.facts || {};
      let stated = 0, inferred = 0;
      for (const fact of Object.values<any>(facts)) {
        if (fact?.confidence === 'stated') stated++;
        if (fact?.confidence === 'inferred') inferred++;
      }
      rec.facts_stated = stated; rec.facts_inferred = inferred;
      rec.summary_len = typeof value?.summary === 'string' ? value.summary.length : 0;
      rec.text = JSON.stringify(value).slice(0, 12000);
    } catch (e) {
      rec.error = String(e).slice(0, 300);
    }
    state.rows.push(rec);
    save();
    if (state.rows.length % 5 === 0) console.log(`${MODEL} ${state.rows.length} rows | contract ${rec.contract_ok} items ${rec.items}`);
  }

  const ok = state.rows.filter((r: any) => !r.error);
  const rate = (f: (r: any) => boolean) => ok.length ? +(ok.filter(f).length / ok.length).toFixed(3) : 0;
  state.summary = {
    rows: ok.length,
    parse_ok_rate: rate((r) => r.parse_ok),
    contract_ok_rate: rate((r) => r.contract_ok),
    rows_with_weak_items: rate((r) => (r.weak_items || 0) > 0),
    mean_items: +(ok.reduce((a: number, r: any) => a + (r.items || 0), 0) / Math.max(1, ok.length)).toFixed(1),
    mean_keywords: +(ok.reduce((a: number, r: any) => a + (r.keywords || 0), 0) / Math.max(1, ok.length)).toFixed(1),
    mean_facts_stated: +(ok.reduce((a: number, r: any) => a + (r.facts_stated || 0), 0) / Math.max(1, ok.length)).toFixed(1),
    mean_facts_inferred: +(ok.reduce((a: number, r: any) => a + (r.facts_inferred || 0), 0) / Math.max(1, ok.length)).toFixed(1),
    mean_wall_s: +(ok.reduce((a: number, r: any) => a + (r.wall_s || 0), 0) / Math.max(1, ok.length)).toFixed(2),
    hours_per_1000: +((ok.reduce((a: number, r: any) => a + (r.wall_s || 0), 0) / Math.max(1, ok.length)) * 1000 / 3600).toFixed(2),
    issue_codes: ok.flatMap((r: any) => r.issues || []).reduce((a: Record<string, number>, c: string) => { a[c] = (a[c] || 0) + 1; return a; }, {}),
  };
  state.finished = new Date().toISOString();
  save();
  console.log(JSON.stringify(state.summary, null, 1));

}

main().catch((e) => { console.error(e); process.exit(1); });
