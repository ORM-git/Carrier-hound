/**
 * Offline checks for the DB harness (scripts/db-harness.ts) and its guard path (scripts/lib/test-guard.cjs).
 * No Docker, no database, no network: fake suites and fake env values only.
 * Run: npx tsx scripts/test-db-harness.ts
 */
import fs from 'node:fs';
import path from 'node:path';
import ts from 'typescript';
import { applyPlan, harnessEnv, SKIPPED_MIGRATIONS } from './db-harness';

const { checkTargetAuthorization, executeSuiteList, isLoopbackUrl } = require('./lib/test-guard.cjs');

const repo = path.resolve(__dirname, '..');
let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail = '') {
  if (ok) { passed++; console.log(`  ok  ${name}`); }
  else { failed++; console.log(`  FAIL: ${name}${detail ? ` -- ${detail}` : ''}`); }
}

const LOOPBACK = 'http://127.0.0.1:54321';
const REMOTE = ['https://abcdefghijklmnopqrst.supabase.co', 'http://10.0.0.5:54321', 'http://127.0.0.1.evil.example:54321',
  'http://localhost.evil.example', 'postgres://postgres@db.abcdefghijklmnopqrst.supabase.co:5432/postgres', 'not a url'];

console.log('guard: harness authorization');
check('loopback + harness flag is authorized as local-harness', (() => {
  const a = checkTargetAuthorization({ url: LOOPBACK, harness: true });
  return a.authorized && a.isLocalHarness && a.projectRef === 'local-harness';
})());
check('localhost + harness flag is authorized', checkTargetAuthorization({ url: 'http://localhost:54321', harness: true }).authorized);
for (const url of REMOTE) {
  check(`harness flag + non-loopback ${url} is blocked`, !checkTargetAuthorization({ url, harness: true }).authorized);
}
check('harness flag cannot override the production deny', (() => {
  const a = checkTargetAuthorization({ url: 'https://szakevhxhwpeskidvtfs.supabase.co', harness: true });
  return !a.authorized && a.isProductionDeny;
})());
check('loopback WITHOUT harness flag stays blocked (allowlist still empty)', !checkTargetAuthorization({ url: LOOPBACK }).authorized);
check('isLoopbackUrl rejects a loopback-looking subdomain', !isLoopbackUrl('http://127.0.0.1.nip.io'));

console.log('guard: child environment (fake db suite)');
const fakeKeys = { NEXT_PUBLIC_SUPABASE_ANON_KEY: 'fake-anon', SUPABASE_SERVICE_ROLE_KEY: 'fake-service', STRIPE_SECRET_KEY: 'fake-stripe' };
const probe = {
  name: 'fake-db-suite',
  classification: 'db-read',
  // Exit 0 only if the harness target, local keys and TEST_DB=1 arrive and unrelated secrets stay stripped.
  command: `node -e "const e=process.env;process.exit(e.NEXT_PUBLIC_SUPABASE_URL==='${LOOPBACK}'&&e.SUPABASE_URL==='${LOOPBACK}'&&e.SUPABASE_SERVICE_ROLE_KEY==='fake-service'&&e.NEXT_PUBLIC_SUPABASE_ANON_KEY==='fake-anon'&&e.TEST_DB==='1'&&!e.STRIPE_SECRET_KEY?0:1)"`,
};
const runWith = (env: Record<string, string>) =>
  executeSuiteList([probe], { quiet: true, env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, ...env } });
{
  const r = runWith({ CM_DB_HARNESS: 'local', NEXT_PUBLIC_SUPABASE_URL: LOOPBACK, ...fakeKeys });
  check('harness run passes the fake db suite with loopback target and local keys', r.passed === 1 && r.blocked === 0, JSON.stringify(r));
}
// Mutation: the same harness pointed at a non-loopback URL must not run any DB suite.
for (const url of REMOTE.slice(0, 2)) {
  const r = runWith({ CM_DB_HARNESS: 'local', NEXT_PUBLIC_SUPABASE_URL: url, ...fakeKeys });
  check(`mutation: harness at ${url} blocks the db suite before spawn`, r.blocked === 1 && r.passed === 0, JSON.stringify(r));
}
{
  const r = runWith({ NEXT_PUBLIC_SUPABASE_URL: LOOPBACK, ...fakeKeys });
  check('without CM_DB_HARNESS the db suite stays blocked', r.blocked === 1 && r.passed === 0);
}

console.log('harness: supabase status parsing');
const status = (url: string) => `API_URL="${url}"\nANON_KEY="fake-anon"\nSERVICE_ROLE_KEY="fake-service"\n`;
check('loopback status yields the harness env', (() => {
  const e = harnessEnv(status(LOOPBACK));
  return e.CM_DB_HARNESS === 'local' && e.SUPABASE_URL === LOOPBACK && e.SUPABASE_SERVICE_KEY === 'fake-service';
})());
for (const url of REMOTE.slice(0, 3)) {
  let threw = false;
  try { harnessEnv(status(url)); } catch { threw = true; }
  check(`mutation: status reporting ${url} is refused`, threw);
}

console.log('harness: apply plan and seeds');
const plan = applyPlan();
check('apply plan is deterministic (two builds identical)', JSON.stringify(plan) === JSON.stringify(applyPlan()));
check('schema first, placeholder second', plan[0].name === 'supabase/schema.sql' && plan[1].name.includes('placeholder'));
const migs = plan.filter((u) => u.name.startsWith('supabase/migrations/')).map((u) => u.name);
check('migrations are applied in sorted order', JSON.stringify(migs) === JSON.stringify([...migs].sort()));
check('every skipped migration has a reason', Object.values(SKIPPED_MIGRATIONS).every((r) => r.trim().length > 0));
const seeds = plan.filter((u) => u.name.startsWith('tests/db-harness/seed/'));
check('seeds are applied last', seeds.length > 0 && plan.slice(-seeds.length).every((u) => u.name.startsWith('tests/db-harness/seed/')));
for (const s of seeds) {
  check(`${s.name} is marked SYNTHETIC`, /^-- SYNTHETIC/m.test(s.sql));
  const hosts = [...s.sql.matchAll(/https?:\/\/([a-z0-9.-]+)/gi)].map((m) => m[1].toLowerCase());
  const bad = hosts.filter((h) => !/\.(example|invalid|test)$/.test(h));
  check(`${s.name} uses only reserved example hosts`, bad.length === 0, bad.join(', '));
  check(`${s.name} has no volatile now()/random()`, !/\b(now|random|gen_random_uuid|clock_timestamp)\s*\(/i.test(s.sql));
}

console.log('harness: AST network scan');
const NET_MODULES = /^(node:)?(http|https|http2|net|tls|dgram|dns)$|^(undici|axios|node-fetch|ws|@supabase\/supabase-js)$/;
const NET_GLOBALS = new Set(['fetch', 'XMLHttpRequest', 'WebSocket', 'EventSource']);
const ALLOWED_BINARIES = new Set(['docker', 'supabase']);
function scan(file: string): string[] {
  const src = ts.createSourceFile(file, fs.readFileSync(file, 'utf8'), ts.ScriptTarget.Latest, true);
  const hits: string[] = [];
  const visit = (n: ts.Node) => {
    if (ts.isImportDeclaration(n) && ts.isStringLiteral(n.moduleSpecifier) && NET_MODULES.test(n.moduleSpecifier.text)) hits.push(`import ${n.moduleSpecifier.text}`);
    if (ts.isCallExpression(n)) {
      const callee = n.expression.getText(src);
      const first = n.arguments[0];
      if (callee === 'require' && first && ts.isStringLiteral(first) && NET_MODULES.test(first.text)) hits.push(`require ${first.text}`);
      if (NET_GLOBALS.has(callee) || /\.(fetch)$/.test(callee)) hits.push(`call ${callee}`);
      if (['run', 'must', 'spawnSync', 'spawn', 'execSync', 'exec', 'execFileSync'].includes(callee) && first && ts.isStringLiteral(first) && !ALLOWED_BINARIES.has(first.text)) hits.push(`spawn ${first.text}`);
    }
    if (ts.isNewExpression(n) && NET_GLOBALS.has(n.expression.getText(src))) hits.push(`new ${n.expression.getText(src)}`);
    ts.forEachChild(n, visit);
  };
  visit(src);
  return hits;
}
const harnessModules = ['scripts/db-harness.ts'];
for (const f of harnessModules) {
  const hits = scan(path.join(repo, f));
  check(`${f} makes no network call and spawns only docker/supabase`, hits.length === 0, hits.join('; '));
}
{
  const bad = path.join(repo, 'tests/db-harness/out/negative-control.ts');
  fs.mkdirSync(path.dirname(bad), { recursive: true });
  fs.writeFileSync(bad, "import https from 'node:https';\nawait fetch('https://x.example');\nspawnSync('curl', []);\n");
  const hits = scan(bad);
  fs.rmSync(bad);
  check('negative control: the scan catches an import, a fetch and a foreign binary', hits.length === 3, hits.join('; '));
}

console.log(`\nDB harness summary: ${passed} passed, ${failed} failed`);
if (failed) {
  console.log('TEST SUITE FAILED');
  process.exit(1);
}
