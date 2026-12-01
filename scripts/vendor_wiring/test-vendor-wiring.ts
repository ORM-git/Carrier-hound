/**
 * Offline tests for vendor-wiring-v1. Run: npx tsx scripts/vendor_wiring/test-vendor-wiring.ts
 * Every vendor response is a SYNTHETIC fixture; fetch is stubbed, so nothing leaves the process.
 */
import * as fs from 'fs';
import * as path from 'path';
import { execSync } from 'child_process';
import ts from 'typescript';
import { fileURLToPath, pathToFileURL } from 'url';
import { honestRecruitee, honestPersonio, personioPositions } from './glue';
import { VENDORS, runAdapter, withStubbedFetch, compatibilityReport } from './compat';
import { buildCandidates, loadValidator } from './wave2';
import { PersonioAdapter } from '../adapters/personio';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FX = path.join(HERE, 'fixtures');
const EXPECTED = JSON.parse(fs.readFileSync(path.join(FX, 'expected.json'), 'utf-8'));
const BOARD = { name: 'Acme', target: 'acme' };
const NORMALIZED_JOB_KEYS = new Set(['source', 'source_job_id', 'title', 'company', 'company_slug', 'location', 'country_code', 'remote',
  'description', 'apply_url', 'source_url', 'source_type', 'salary_min', 'salary_max', 'salary_period', 'salary_period_stated', 'currency', 'posted_at']);

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => void | Promise<void>) {
  try {
    await fn();
    passed++;
    console.log(`PASS ${name}`);
  } catch (e) {
    failed++;
    console.error(`FAIL ${name}\n     ${(e as Error).message}`);
  }
}
function eq(a: unknown, b: unknown, msg: string) {
  const x = JSON.stringify(a), y = JSON.stringify(b);
  if (x !== y) throw new Error(`${msg}\n       got:  ${x}\n       want: ${y}`);
}
function ok(cond: unknown, msg: string) { if (!cond) throw new Error(msg); }

type Glue = { honestRecruitee: typeof honestRecruitee; honestPersonio: typeof honestPersonio };
function glueRows(g: Glue) {
  const r = JSON.parse(fs.readFileSync(path.join(FX, 'recruitee_offers.json'), 'utf-8')).offers.map((o: never) => g.honestRecruitee(o, BOARD));
  const p = personioPositions(fs.readFileSync(path.join(FX, 'personio_feed.xml'), 'utf-8')).map((x) => g.honestPersonio(x, BOARD));
  return { recruitee: r, personio: p };
}
function checkNoDefaults(g: Glue) {
  const rows = glueRows(g);
  for (const v of ['recruitee', 'personio'] as const) {
    eq(rows[v].map((x: { row: unknown }) => x.row), EXPECTED.glueRows[v], `${v} glue rows equal the documented fixture fields, and only those`);
    for (const x of rows[v]) {
      for (const k of Object.keys(x.row)) ok(NORMALIZED_JOB_KEYS.has(k), `${v}: ${k} is not an engine NormalizedJob key`);
      for (const k of Object.keys(x.row)) ok(x.evidence[k], `${v}: ${k} has no evidence path`);
      ok(!JSON.stringify(x.row).includes('Unspecified'), `${v}: a default location appeared`);
      ok(!('currency' in x.row) || 'salary_min' in x.row || 'salary_max' in x.row, `${v}: currency without a stated salary`);
      for (const k of ['discovered_at', 'last_seen_at', 'verified', 'verified_at', 'is_active', 'category', 'seniority', 'job_type']) {
        ok(!(k in x.row), `${v}: ${k} is not stated by the feed and must not appear`);
      }
    }
  }
}

async function main() {
await test('1a glue rows carry only the fixture-stated fields (no builder defaults)', () => checkNoDefaults({ honestRecruitee, honestPersonio }));

await test('1b existing adapters run on the same fixtures through a stubbed fetch, and their fabrications are recorded', async () => {
  for (const spec of VENDORS) {
    const run = await runAdapter(spec);
    ok(run.rows.length === 2 || run.rows.length === 3, `${spec.vendor}: adapter emitted rows`);
    eq(run.log.unknown.every((u) => u.endsWith('/robots.txt')), true, `${spec.vendor}: only robots.txt was unknown to the stub (no other URL requested)`);
    ok(run.rows.every((r) => r.classes.currency !== 'stated' || spec.vendor === 'recruitee'), `${spec.vendor}: USD default classified`);
    if (spec.vendor === 'recruitee' || spec.vendor === 'personio') {
      for (const r of run.rows) {
        const want = EXPECTED.adapterFindings[spec.vendor][String(r.source_job_id)];
        eq({ ...(r.contradicts.length ? { contradicts: r.contradicts } : {}), ...(r.fabricated.length ? { fabricated: r.fabricated } : {}),
          ...(r.droppedStated.length ? { droppedStated: r.droppedStated } : {}) }, want, `${spec.vendor} ${r.source_job_id} adapter findings`);
      }
    }
    for (const r of run.rows) {
      const all = [...r.fabricated, ...r.contradicts].join(' ');
      ok(all.includes('USD') && (all.includes('yearly') || r.classes.salary_period === 'stated'), `${spec.vendor} ${r.source_job_id}: USD/yearly default seen`);
    }
  }
});

await test('2a no vendor paginates; personio follows its .de -> .com host fallback; auth is declared, never assumed', async () => {
  for (const spec of VENDORS) {
    const run = await runAdapter(spec);
    eq(run.log.requested.filter((u) => !u.endsWith('/robots.txt')), [spec.fixture.url], `${spec.vendor}: exactly one feed request`);
  }
  const xml = fs.readFileSync(path.join(FX, 'personio_feed.xml'), 'utf-8');
  const { result, log } = await withStubbedFetch({
    'https://acme.jobs.personio.de/xml': { body: '<?xml version="1.0"?><workzag-jobs></workzag-jobs>', contentType: 'application/xml' },
    'https://acme.jobs.personio.com/xml': { body: xml, contentType: 'application/xml' },
  }, () => new PersonioAdapter().fetchJobs({ id: 'personio-acme', name: 'Acme', type: 'personio', target: 'acme', enabled: true } as never));
  eq(log.requested.filter((u) => !u.endsWith('/robots.txt')), ['https://acme.jobs.personio.de/xml', 'https://acme.jobs.personio.com/xml'], 'personio .de then .com');
  eq(result.length, 2, 'personio .com fallback returns the positions');
  ok(honestPersonio(personioPositions(xml)[0], BOARD, 'com')?.row.apply_url === 'https://acme.jobs.personio.com/job/2001', 'glue keeps the .com host');
  eq(Object.fromEntries(VENDORS.map((v) => [v.vendor, v.ownerKeyNeeded])), EXPECTED.ownerKeyNeeded, 'owner-key-needed per vendor');
  for (const v of VENDORS) ok(v.docStatus === 'documented' || (v.ownerKeyNeeded === 'unknown' && v.verdict === 'gap'), `${v.vendor}: undocumented feed is never treated as known no-auth`);
  eq(Object.fromEntries(VENDORS.map((v) => [v.vendor, v.verdict])), EXPECTED.verdicts, 'verdicts');
});

await test('3 wave-2 candidates validate against the existing validator; all enabled:false; gap companies excluded and named', () => {
  const list = JSON.parse(fs.readFileSync(path.join(HERE, 'supplied', 'company_list_2026-12-01.json'), 'utf-8'));
  const doc = buildCandidates(list);
  const committed = JSON.parse(fs.readFileSync(path.join(HERE, 'wave2_candidates.json'), 'utf-8'));
  eq(committed, JSON.parse(JSON.stringify(doc)), 'committed wave2_candidates.json is up to date');
  const w = EXPECTED.wave2;
  eq(doc.counts.candidates, w.candidates, 'candidate count');
  eq(doc.candidates.every((c: { enabled: unknown }) => c.enabled === false), true, 'all enabled:false');
  const by = (xs: Array<{ type?: string; vendor?: string }>, k: 'type' | 'vendor') => xs.reduce((a: Record<string, number>, x) => ({ ...a, [x[k]!]: (a[x[k]!] || 0) + 1 }), {});
  eq(by(doc.candidates as never, 'type'), w.byVendor, 'candidates by vendor');
  eq(by(doc.excluded as never, 'vendor'), w.excludedByVendor, 'excluded by vendor');
  ok(doc.excluded.every((e: { company?: string; reason?: string }) => e.company && String(e.reason).startsWith('vendor verdict gap')), 'every excluded company named with its reason');
  eq([doc.validation.typeNotAllowed.length, doc.validation.bannedType.length, doc.validation.notEnabled.length, doc.validation.structural.length],
    [w.typeNotAllowed, w.bannedType, w.notEnabled, w.structural], 'validator error classes');
  eq(doc.candidates.filter((c: { personioHost?: string }) => c.personioHost === 'com').map((c: { target: string }) => c.target), w.personioCom, 'personio .com boards');
  const validator = loadValidator();
  ok(validator([{ id: 'greenhouse-x', name: 'X', type: 'greenhouse', target: 'x', enabled: true }], { minBoards: 0, expectedTotalShards: 1 }).valid, 'loaded validator accepts a plain greenhouse entry');
});

await test('4 negative controls: no network code in the new modules; diff touches only scripts/vendor_wiring', () => {
  const NET_MODULES = /^(node:)?(http|https|http2|net|tls|dgram|dns)$|^(axios|undici|node-fetch|got|superagent)$/;
  const FETCHERS = ['fetch', 'politeFetch', 'politeFetchJson', 'politeFetchText'];
  const netFindings = (name: string, text: string): string[] => {
    const found: string[] = [];
    const visit = (n: ts.Node): void => {
      if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && NET_MODULES.test(n.moduleSpecifier.text)) found.push(`imports ${n.moduleSpecifier.text}`);
      if (ts.isCallExpression(n)) {
        const c = n.expression;
        if (ts.isIdentifier(c) && FETCHERS.includes(c.text)) found.push(`calls ${c.text}()`);
        if (ts.isPropertyAccessExpression(c) && (FETCHERS.includes(c.name.text) || /^(https?|http2|net|tls)$/.test(c.expression.getText()))) found.push(`calls ${c.getText()}()`);
      }
      ts.forEachChild(n, visit);
    };
    visit(ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true));
    return found;
  };
  eq(netFindings('probe.ts', "import axios from 'axios'; fetch('x'); https.get('y'); globalThis.fetch('z');").length, 4, 'the AST check catches network calls');
  for (const f of ['glue.ts', 'wave2.ts', 'compat.ts']) eq(netFindings(f, fs.readFileSync(path.join(HERE, f), 'utf-8')), [], `${f}: no network imports or calls`);
  ok(fs.readFileSync(path.join(HERE, 'compat.ts'), 'utf-8').includes('globalThis.fetch = real'), 'compat restores the real fetch after stubbing');
  try {
    const base = execSync('git merge-base HEAD origin/main', { encoding: 'utf8' }).trim();
    const changed = execSync(`git diff --name-only ${base} HEAD`, { encoding: 'utf8' }).split('\n').filter(Boolean);
    const dirty = execSync('git status --porcelain', { encoding: 'utf8' }).split('\n').filter(Boolean).map((l) => l.slice(3));
    for (const f of [...changed, ...dirty]) ok(f.startsWith('scripts/vendor_wiring/'), `file outside scripts/vendor_wiring changed: ${f}`);
  } catch (e) {
    if ((e as Error).message.startsWith('file outside')) throw e;
    console.log('     (git not available: diff check skipped)');
  }
});

await test('5 mutation: filling a missing location with a default fails the no-defaults check', async () => {
  const src = fs.readFileSync(path.join(HERE, 'glue.ts'), 'utf-8');
  const marker = '  // rule: an absent location stays absent (no default)';
  ok(src.split(marker).length === 2, 'marker present once');
  const mutantPath = path.join(HERE, `glue.mutant-${process.pid}.ts`);
  fs.writeFileSync(mutantPath, src.replace(marker, "  if (!locs.length) put(out, 'location', 'Unspecified', 'default');"));
  try {
    const mutant = (await import(pathToFileURL(mutantPath).href)) as Glue;
    let caught = false;
    try { checkNoDefaults(mutant); } catch { caught = true; }
    ok(caught, 'the mutant must fail the no-defaults check');
  } finally {
    fs.rmSync(mutantPath, { force: true });
  }
});

await test('compatibility report is dry-run and fixture-labeled', async () => {
  const r = await compatibilityReport();
  eq([r.status, r.liveFetch, r.evidenceBasis], ['DRY_RUN_ONLY', false, 'fixture-derived; not production evidence'], 'report header');
  eq(r.vendors.map((v) => v.fixture.origin), ['doc_derived', 'doc_derived', 'adapter_interface_only', 'adapter_interface_only'], 'fixture origins');
});

console.log(`\nSummary: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
