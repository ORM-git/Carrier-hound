/**
 * Post-#997 evidence refresh (offline; fetch is stubbed, nothing leaves the process).
 *
 *   npx tsx scripts/test-adapter-honesty-refresh.ts
 *
 * Runs the #997 adapters on #994's vendor-wiring fixtures (copied, SYNTHETIC) and on #997's own minimal/full fixtures,
 * then re-adds each fabricated default (USD / yearly / 'Unspecified' / seniority) to each adapter and each undocumented
 * Recruitee read, and requires every mutant to fail. Does not import scripts/test-adapter-honesty.ts: that file runs its
 * suite on import.
 */
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import ts from 'typescript';
import { lastRequestByDomain } from './utils/polite-fetch';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ADAPTER_DIR = path.join(HERE, 'adapters');
const REFRESH_FX = path.join(HERE, 'fixtures', 'adapter_honesty_refresh');
const PR997_FX = path.join(HERE, 'fixtures', 'adapter_honesty');
const REFRESH = JSON.parse(fs.readFileSync(path.join(REFRESH_FX, 'expected.json'), 'utf-8'));
const PR997 = JSON.parse(fs.readFileSync(path.join(PR997_FX, 'expected.json'), 'utf-8'));

const VENDORS = ['recruitee', 'personio', 'breezy', 'teamtailor'] as const;
type Vendor = (typeof VENDORS)[number];
type Row = Record<string, unknown>;
const FEEDS: Record<Vendor, { host: RegExp; type: string; ext: string; cls: string }> = {
  recruitee: { host: /\.recruitee\.com$/, type: 'application/json', ext: 'json', cls: 'RecruiteeAdapter' },
  personio: { host: /\.jobs\.personio\.(de|com)$/, type: 'application/xml', ext: 'xml', cls: 'PersonioAdapter' },
  breezy: { host: /\.breezy\.hr$/, type: 'application/json', ext: 'json', cls: 'BreezyAdapter' },
  teamtailor: { host: /\.teamtailor\.com$/, type: 'application/rss+xml', ext: 'rss', cls: 'TeamtailorAdapter' },
};

async function run(vendor: Vendor, body: string, adapterFile = `${vendor}.ts`): Promise<Row[]> {
  const mod = await import(pathToFileURL(path.join(ADAPTER_DIR, adapterFile)).href);
  const real = globalThis.fetch;
  const requested: string[] = [];
  globalThis.fetch = (async (input: unknown) => {
    const url = new URL(String(input instanceof Request ? input.url : input));
    if (url.pathname === '/robots.txt') return new Response('not found', { status: 404 }); // polite-fetch asks the apex domain
    requested.push(url.hostname);
    return FEEDS[vendor].host.test(url.hostname)
      ? new Response(body, { status: 200, headers: { 'content-type': FEEDS[vendor].type } })
      : new Response('not found', { status: 404 });
  }) as typeof fetch;
  lastRequestByDomain.clear();
  try {
    const rows = await new mod[FEEDS[vendor].cls]().fetchJobs({ id: `${vendor}-acme`, name: 'Acme', type: vendor, target: 'acme', enabled: true });
    for (const h of requested) ok(FEEDS[vendor].host.test(h), `${vendor}: request left the vendor host: ${h}`);
    return rows;
  } finally {
    globalThis.fetch = real;
    lastRequestByDomain.clear();
  }
}

// #994 served its breezy fixture unwrapped from `.jobs` (the adapter reads a bare array); same here.
function refreshBody(v: Vendor) {
  const raw = fs.readFileSync(path.join(REFRESH_FX, REFRESH.fixtures[v]), 'utf-8');
  return v === 'breezy' ? JSON.stringify(JSON.parse(raw).jobs) : raw;
}
const pr997Body = (v: Vendor, set: string) => fs.readFileSync(path.join(PR997_FX, `${v}_${set}.${FEEDS[v].ext}`), 'utf-8');
const strip = (rows: Row[], keys: string[]) => rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !keys.includes(k))));

/** Every honesty claim of the refreshed evidence table, for one adapter file. Throws on the first broken claim. */
async function checkVendor(v: Vendor, adapterFile?: string) {
  const sets: Array<[string, Row[], unknown]> = [
    ['#994 fixture', await run(v, refreshBody(v), adapterFile), REFRESH.rows[v]],
    ['#997 minimal', await run(v, pr997Body(v, 'minimal'), adapterFile), PR997.minimal[v]],
    ['#997 full', await run(v, pr997Body(v, 'full'), adapterFile), PR997.full[v]],
  ];
  for (const [label, rows, want] of sets) {
    for (const r of rows) {
      const hasSalary = REFRESH.salaryKeys.some((k: string) => k in r);
      ok(hasSalary || !('currency' in r), `${v} ${label} ${r.source_job_id}: currency ${JSON.stringify(r.currency)} with no stated salary`);
      ok(hasSalary || !('salary_period' in r), `${v} ${label} ${r.source_job_id}: salary_period ${JSON.stringify(r.salary_period)} with no stated salary`);
      ok(r.location !== 'Unspecified' && r.location !== null, `${v} ${label} ${r.source_job_id}: placeholder location`);
      ok(!('seniority' in r) || v === 'personio', `${v} ${label} ${r.source_job_id}: seniority ${JSON.stringify(r.seniority)} but ${v} states none`);
    }
    eq(strip(rows, REFRESH.bookkeepingKeys), want, `${v} ${label}: rows`);
  }
}

async function checkRecruiteeUndocumented(adapterFile?: string) {
  const rows = await run('recruitee', fs.readFileSync(path.join(PR997_FX, 'recruitee_undocumented.json'), 'utf-8'), adapterFile);
  eq(rows.length, 1, 'recruitee undocumented: one row');
  for (const k of ['location', 'country_code', 'seniority']) ok(!(k in rows[0]), `recruitee undocumented: ${k}=${JSON.stringify(rows[0][k])} from an undocumented field`);
}

let passed = 0;
let failed = 0;
async function test(name: string, fn: () => Promise<void> | void) {
  try { await fn(); passed++; console.log(`PASS ${name}`); } catch (e) { failed++; console.error(`FAIL ${name}\n     ${(e as Error).message}`); }
}
function eq(a: unknown, b: unknown, msg: string) {
  const x = JSON.stringify(a), y = JSON.stringify(b);
  if (x !== y) throw new Error(`${msg}\n       got:  ${x}\n       want: ${y}`);
}
function ok(c: unknown, msg: string) { if (!c) throw new Error(msg); }

let seq = 0;
async function withMutant(v: Vendor, insert: string, fn: (file: string) => Promise<void>) {
  const src = fs.readFileSync(path.join(ADAPTER_DIR, `${v}.ts`), 'utf-8');
  const RETURN_LINE = 'return row as unknown as NormalizedJob;';
  ok(src.includes(RETURN_LINE), `${v}: mutation anchor present`);
  const name = `__mutant_refresh_${v}_${process.pid}_${++seq}.ts`; // unique: import() caches by URL
  fs.writeFileSync(path.join(ADAPTER_DIR, name), src.replace(RETURN_LINE, insert + RETURN_LINE));
  try { await fn(name); } finally { fs.rmSync(path.join(ADAPTER_DIR, name), { force: true }); }
}
async function mustFail(label: string, check: () => Promise<void>) {
  let caught = false;
  try { await check(); } catch { caught = true; }
  ok(caught, `mutant not caught: ${label}`);
  return label;
}

// The fabrications #994 recorded, re-added the way the old adapters did it (only when the source left the field empty).
const FABRICATIONS = [
  "row.currency ??= 'USD'; ",
  "row.salary_period ??= 'yearly'; ",
  "row.location ??= 'Unspecified'; ",
  "row.seniority ??= 'unknown'; ",
];
const UNDOCUMENTED_READS = [
  "if ((j as any).city) row.location = (j as any).city; ",
  "if ((j as any).location) row.location = (j as any).location; ",
  "if ((j as any).country_code) row.country_code = (j as any).country_code; ",
];

async function main() {
  await test('0 every refresh fixture is marked SYNTHETIC', () => {
    for (const f of Object.values(REFRESH.fixtures) as string[]) ok(fs.readFileSync(path.join(REFRESH_FX, f), 'utf-8').includes('SYNTHETIC'), `${f} is not marked SYNTHETIC`);
    ok(String(REFRESH.note).startsWith('SYNTHETIC'), 'expected.json is not marked SYNTHETIC');
  });

  for (const v of VENDORS) await test(`1 ${v}: #994 fixture + #997 fixtures, unstated currency/period/location/seniority absent, stated values kept`, () => checkVendor(v));

  await test('2 recruitee: undocumented top-level location/city/country/country_code never reach the row', () => checkRecruiteeUndocumented());

  await test(`3 mutation matrix: ${FABRICATIONS.length} fabricated defaults x ${VENDORS.length} adapters, every mutant caught`, async () => {
    const caught: string[] = [];
    for (const v of VENDORS) await checkVendor(v); // baseline must pass, or "caught" means nothing
    for (const v of VENDORS) for (const m of FABRICATIONS) await withMutant(v, m, async (f) => { caught.push(await mustFail(`${v}: ${m.trim()}`, () => checkVendor(v, f))); });
    eq(caught.length, VENDORS.length * FABRICATIONS.length, 'mutants run');
    console.log(`     caught ${caught.length}/${caught.length}: ${caught.join(' | ')}`);
  });

  await test(`4 mutation: ${UNDOCUMENTED_READS.length} undocumented Recruitee reads, every mutant caught`, async () => {
    await checkRecruiteeUndocumented(); // baseline
    for (const m of UNDOCUMENTED_READS) await withMutant('recruitee', m, (f) => mustFail(`recruitee: ${m.trim()}`, () => checkRecruiteeUndocumented(f)).then(() => undefined));
  });

  await test('5 negative control: no network import or direct fetch() call in this test or the four adapters', () => {
    const NET = /^(node:)?(http|https|http2|net|tls|dgram|dns)$|^(axios|undici|node-fetch|got|superagent)$/;
    const scan = (name: string, text: string) => {
      const hits: string[] = [];
      const visit = (n: ts.Node): void => {
        if ((ts.isImportDeclaration(n) || ts.isExportDeclaration(n)) && n.moduleSpecifier && ts.isStringLiteral(n.moduleSpecifier) && NET.test(n.moduleSpecifier.text)) hits.push(`import ${n.moduleSpecifier.text}`);
        if (ts.isCallExpression(n)) {
          const c = n.expression;
          const id = ts.isIdentifier(c) ? c.text : ts.isPropertyAccessExpression(c) ? c.name.text : '';
          if (id === 'fetch') hits.push(`call ${c.getText()}`);
          if (id === 'require' && n.arguments[0] && ts.isStringLiteral(n.arguments[0]) && NET.test(n.arguments[0].text)) hits.push(`require ${n.arguments[0].text}`);
          if (ts.isPropertyAccessExpression(c) && /^(https?|http2|net|tls)$/.test(c.expression.getText())) hits.push(`call ${c.getText()}`);
        }
        ts.forEachChild(n, visit);
      };
      visit(ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true));
      return hits;
    };
    eq(scan('probe.ts', "import axios from 'axios'; const h = require('https'); fetch('x'); globalThis.fetch('y'); https.get('z');").length, 5, 'scanner catches every probe');
    eq(scan('stub.ts', 'globalThis.fetch = (async () => new Response("")) as typeof fetch;'), [], 'assigning a stub is not a call');
    const files = [fileURLToPath(import.meta.url), ...VENDORS.map((v) => path.join(ADAPTER_DIR, `${v}.ts`))];
    for (const f of files) eq(scan(f, fs.readFileSync(f, 'utf-8')), [], `${path.basename(f)}: network path`);
  });

  await test('6 no mutant file left behind', () => {
    ok(!fs.readdirSync(ADAPTER_DIR).some((f) => f.startsWith('__mutant_')), 'a mutant adapter file remains');
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
