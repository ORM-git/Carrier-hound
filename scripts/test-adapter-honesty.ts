/**
 * Adapter honesty tests (offline; fetch is stubbed, nothing leaves the process).
 *
 *   npx tsx scripts/test-adapter-honesty.ts                    # run the tests
 *   npx tsx scripts/test-adapter-honesty.ts --write-snapshot   # (re)capture the greenhouse/ashby/lever snapshot
 *
 * The snapshot was captured on the unmodified base before any adapter edit; the test proves the greenhouse, ashby and
 * lever outputs on the existing fixtures are byte-identical after this change. Only timestamps the adapters take from
 * the clock during the run (discovered_at, last_seen_at, verified_at) are masked.
 */
import * as fs from 'fs';
import * as path from 'path';
import { fileURLToPath, pathToFileURL } from 'url';
import ts from 'typescript';
import { GreenhouseAdapter } from './adapters/greenhouse';
import { LeverAdapter } from './adapters/lever';
import { AshbyAdapter } from './adapters/ashby';
import { lastRequestByDomain } from './utils/polite-fetch';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FX = path.join(HERE, 'fixtures');
const HONESTY_FX = path.join(FX, 'adapter_honesty');
const SNAPSHOT = path.join(HONESTY_FX, 'gh_ashby_lever_snapshot.json');
const CLOCK_KEYS = ['discovered_at', 'last_seen_at', 'verified_at'];

export interface StubLog { requested: string[] }

export async function withFixtureFetch<T>(route: (url: URL) => { body: string; type: string } | null, fn: () => Promise<T>): Promise<{ result: T; log: StubLog }> {
  const log: StubLog = { requested: [] };
  const real = globalThis.fetch;
  globalThis.fetch = (async (input: unknown) => {
    const url = new URL(typeof input === 'string' ? input : input instanceof URL ? input.toString() : (input as { url: string }).url);
    log.requested.push(url.toString());
    const hit = url.pathname === '/robots.txt' ? null : route(url);
    return hit ? new Response(hit.body, { status: 200, headers: { 'content-type': hit.type } }) : new Response('not found', { status: 404 });
  }) as typeof fetch;
  lastRequestByDomain.clear();
  try {
    return { result: await fn(), log };
  } finally {
    globalThis.fetch = real;
    lastRequestByDomain.clear();
  }
}

function maskClock(rows: Array<Record<string, unknown>>, start: number, end: number) {
  return rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => {
    const t = typeof v === 'string' ? Date.parse(v) : NaN;
    return [k, CLOCK_KEYS.includes(k) && t >= start - 1000 && t <= end + 1000 ? '<run-clock>' : v];
  })));
}

export async function ghAshbyLeverOutputs() {
  const fixture = (f: string) => fs.readFileSync(path.join(FX, f), 'utf-8');
  const route = (url: URL) =>
    url.hostname === 'boards-api.greenhouse.io' ? { body: fixture('greenhouse-response.json'), type: 'application/json' }
      : url.hostname === 'api.lever.co' ? { body: fixture('lever-response.json'), type: 'application/json' }
        : url.hostname === 'api.ashbyhq.com' ? { body: fixture('ashby-response.json'), type: 'application/json' } : null;
  const out: Record<string, unknown> = {};
  for (const [type, adapter, target] of [['greenhouse', new GreenhouseAdapter(), 'stripe'], ['lever', new LeverAdapter(), 'spotify'], ['ashby', new AshbyAdapter(), 'openai']] as const) {
    const start = Date.now();
    const { result } = await withFixtureFetch(route, () => adapter.fetchJobs({ id: `${type}-${target}`, name: target, type, target, enabled: true } as never));
    out[type] = maskClock(result as never, start, Date.now());
  }
  return out;
}

// ---- honesty checks for the four changed adapters ---------------------------------------------------------------

const ADAPTER_DIR = path.join(HERE, 'adapters');
const EXPECTED = (() => { try { return JSON.parse(fs.readFileSync(path.join(HONESTY_FX, 'expected.json'), 'utf-8')); } catch { return null; } })();
const VENDORS = ['recruitee', 'personio', 'breezy', 'teamtailor'] as const;
type Vendor = (typeof VENDORS)[number];
const FEEDS: Record<Vendor, { host: RegExp; type: string; ext: string; cls: string }> = {
  recruitee: { host: /\.recruitee\.com$/, type: 'application/json', ext: 'json', cls: 'RecruiteeAdapter' },
  personio: { host: /\.jobs\.personio\.(de|com)$/, type: 'application/xml', ext: 'xml', cls: 'PersonioAdapter' },
  breezy: { host: /\.breezy\.hr$/, type: 'application/json', ext: 'json', cls: 'BreezyAdapter' },
  teamtailor: { host: /\.teamtailor\.com$/, type: 'application/rss+xml', ext: 'rss', cls: 'TeamtailorAdapter' },
};

async function runVendor(vendor: Vendor, fixtureName: string, adapterFile = `${vendor}.ts`): Promise<Array<Record<string, unknown>>> {
  const body = fs.readFileSync(path.join(HONESTY_FX, `${fixtureName}.${FEEDS[vendor].ext}`), 'utf-8');
  const mod = await import(pathToFileURL(path.join(ADAPTER_DIR, adapterFile)).href);
  const adapter = new mod[FEEDS[vendor].cls]();
  const { result } = await withFixtureFetch((u) => (FEEDS[vendor].host.test(u.hostname) ? { body, type: FEEDS[vendor].type } : null),
    () => adapter.fetchJobs({ id: `${vendor}-acme`, name: 'Acme', type: vendor, target: 'acme', enabled: true }));
  return result as Array<Record<string, unknown>>;
}

function strip(rows: Array<Record<string, unknown>>) {
  return rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !EXPECTED.bookkeepingKeys.includes(k))));
}

async function checkVendor(vendor: Vendor, adapterFile?: string) {
  const minimal = await runVendor(vendor, `${vendor}_minimal`, adapterFile);
  eq(strip(minimal), EXPECTED.minimal[vendor], `${vendor} minimal: only stated fields`);
  for (const r of minimal) for (const k of EXPECTED.neverDefaulted) ok(!(k in r), `${vendor} minimal: ${k} must be absent, got ${JSON.stringify(r[k])}`);
  const full = await runVendor(vendor, `${vendor}_full`, adapterFile);
  eq(strip(full), EXPECTED.full[vendor], `${vendor} full: stated fields mapped from the source's own values`);
}

async function checkRecruiteeUndocumented(adapterFile?: string) {
  const rows = await runVendor('recruitee', 'recruitee_undocumented', adapterFile);
  eq(rows.length, 1, 'recruitee undocumented: one row');
  for (const k of EXPECTED.recruiteeUndocumented.absentKeys) ok(!(k in rows[0]), `recruitee undocumented: ${k} read from an undocumented field`);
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

let mutantSeq = 0;
async function withMutant(vendor: Vendor, mutate: (src: string) => string, fn: (file: string) => Promise<void>) {
  const src = fs.readFileSync(path.join(ADAPTER_DIR, `${vendor}.ts`), 'utf-8');
  const mutated = mutate(src);
  ok(mutated !== src, `${vendor}: mutation applied`);
  const name = `__mutant_${vendor}_${process.pid}_${++mutantSeq}.ts`; // unique: import() caches by URL
  fs.writeFileSync(path.join(ADAPTER_DIR, name), mutated);
  try { await fn(name); } finally { fs.rmSync(path.join(ADAPTER_DIR, name), { force: true }); }
}
const RETURN_LINE = 'return row as unknown as NormalizedJob;';
const DEFAULTS: Record<Vendor, string> = {
  recruitee: "row.seniority = 'mid'; ",
  personio: "row.salary_period = 'yearly'; ",
  breezy: "row.location = row.location || 'Unspecified'; ",
  teamtailor: "row.currency = 'USD'; ",
};

async function main() {
  if (process.argv.includes('--write-snapshot')) {
    fs.mkdirSync(HONESTY_FX, { recursive: true });
    fs.writeFileSync(SNAPSHOT, JSON.stringify(await ghAshbyLeverOutputs(), null, 2) + '\n', 'utf-8');
    console.log(`snapshot written: ${SNAPSHOT}`);
    return;
  }

  for (const v of VENDORS) await test(`1 ${v}: unstated fields absent, stated fields mapped from source values`, () => checkVendor(v));

  await test('2 recruitee reads only documented fields', async () => {
    await checkRecruiteeUndocumented();
    const { RECRUITEE_FIELDS_READ } = await import('./adapters/recruitee');
    eq([...RECRUITEE_FIELDS_READ], ['id', 'title', 'careers_url', 'description', 'published_at', 'remote', 'on_site', 'hybrid', 'locations', 'salary', 'employment_type_code'], 'documented read list');
    const sf = ts.createSourceFile('recruitee.ts', fs.readFileSync(path.join(ADAPTER_DIR, 'recruitee.ts'), 'utf-8'), ts.ScriptTarget.Latest, true);
    const reads = new Set<string>();
    const visit = (n: ts.Node): void => {
      if (ts.isPropertyAccessExpression(n) && n.expression.getText() === 'j') reads.add(n.name.text);
      ts.forEachChild(n, visit);
    };
    visit(sf);
    for (const r of reads) ok((RECRUITEE_FIELDS_READ as readonly string[]).includes(r), `recruitee reads undocumented offer field j.${r}`);
  });

  await test('3 greenhouse/ashby/lever outputs are byte-identical to the base snapshot', async () => {
    const now = JSON.stringify(await ghAshbyLeverOutputs(), null, 2) + '\n';
    const base = fs.readFileSync(SNAPSHOT, 'utf-8').replace(/\r\n/g, '\n');
    ok(now === base, 'greenhouse/ashby/lever output differs from the snapshot captured before this change');
  });

  await test('5 mutation: re-adding a fabricated default fails the honesty check, per adapter', async () => {
    for (const v of VENDORS) {
      await withMutant(v, (s) => s.replace(RETURN_LINE, DEFAULTS[v] + RETURN_LINE), async (file) => {
        let caught = false;
        try { await checkVendor(v, file); } catch { caught = true; }
        ok(caught, `${v}: mutant with ${DEFAULTS[v].trim()} was not caught`);
      });
    }
  });

  await test('5 mutation: silently reading an undocumented Recruitee field fails a test', async () => {
    await withMutant('recruitee', (s) => s.replace(RETURN_LINE, "if ((j as any).city) row.location = (j as any).city; " + RETURN_LINE), async (file) => {
      let caught = false;
      try { await checkRecruiteeUndocumented(file); } catch { caught = true; }
      ok(caught, 'reading the undocumented top-level city was not caught');
    });
  });

  await test('6 negative control: no new network path in the changed adapters', () => {
    const NET = /^(node:)?(http|https|http2|net|tls|dgram|dns)$|^(axios|undici|node-fetch|got|superagent)$/;
    const scan = (name: string, text: string) => {
      const found = { imports: [] as string[], fetchCalls: 0, polite: 0 };
      const visit = (n: ts.Node): void => {
        if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && NET.test(n.moduleSpecifier.text)) found.imports.push(n.moduleSpecifier.text);
        if (ts.isCallExpression(n)) {
          const c = n.expression;
          const id = ts.isIdentifier(c) ? c.text : ts.isPropertyAccessExpression(c) ? c.name.text : '';
          if (id === 'fetch') found.fetchCalls++;
          if (id === 'politeFetchJson' || id === 'politeFetchText') found.polite++;
          if (ts.isPropertyAccessExpression(c) && /^(https?|http2|net|tls)$/.test(c.expression.getText())) found.imports.push(c.getText());
        }
        ts.forEachChild(n, visit);
      };
      visit(ts.createSourceFile(name, text, ts.ScriptTarget.Latest, true));
      return found;
    };
    const probe = scan('probe.ts', "import axios from 'axios'; fetch('x'); https.get('y'); politeFetchJson('z');");
    eq([probe.imports.length, probe.fetchCalls, probe.polite], [2, 1, 1], 'the scanner catches network imports and calls');
    for (const v of VENDORS) {
      const f = scan(`${v}.ts`, fs.readFileSync(path.join(ADAPTER_DIR, `${v}.ts`), 'utf-8'));
      eq([f.imports, f.fetchCalls, f.polite], [[], 0, EXPECTED.politeFetchCalls[v]], `${v}: only the existing polite-fetch calls`);
    }
  });

  await test('no mutant file left behind', () => {
    ok(!fs.readdirSync(ADAPTER_DIR).some((f) => f.startsWith('__mutant_')), 'a mutant adapter file remains');
  });

  console.log(`\nSummary: ${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
