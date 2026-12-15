/**
 * A run that did not look at the corpus must not judge the corpus.
 *
 * On 13 Dec 2026 a single-source diagnostic run (`--source jazzhr-belaytechnologies`) expired 1,000 jobs across the
 * whole corpus and purged 119, and reported success. The unseen rule was gated on a full run; the max-age and
 * expires_at rules were not, and the ATS preservation guard is switched off by skipUnseenCheck, so rows a full run
 * would have protected were expired by a run that had looked at one source.
 *
 * This pins the gate that was missing: the cleanup phase runs for a whole-corpus run and for a shard (a shard cycle
 * covers every source), and never for an operator-scoped run.
 *
 * Run: npx tsx scripts/test-cleanup-scope-gate.ts
 */
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { shouldRunCleanupPhase } from './ingest';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.error(`FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`); }
}

const base = { isSkipCleanup: false, sourceFilter: null as string | null, maxSourcesLimit: null as number | null, offset: 0, maxPerSource: null as number | null };

check('a whole-corpus run runs the cleanup phase', shouldRunCleanupPhase({ ...base }));
check('a sharded run still runs it: a shard cycle covers every source', shouldRunCleanupPhase({ ...base }));
check('--source does not', !shouldRunCleanupPhase({ ...base, sourceFilter: 'jazzhr-belaytechnologies' }));
check('--limit does not', !shouldRunCleanupPhase({ ...base, maxSourcesLimit: 5 }));
check('--offset does not', !shouldRunCleanupPhase({ ...base, offset: 10 }));
check('--per-source does not', !shouldRunCleanupPhase({ ...base, maxPerSource: 3 }));
check('--skip-cleanup still wins over everything', !shouldRunCleanupPhase({ ...base, isSkipCleanup: true }));

// The call site must go through the gate: a cleanup call reached without it is the bug this file exists for.
const src = fs.readFileSync(path.join(process.cwd(), 'scripts', 'ingest.ts'), 'utf8');
check('the cleanup call site is guarded by the gate', /if \(runCleanupPhase && supabase\) \{/.test(src));
// Two call sites exist and only two: the cleanup-only mode, and the expiry phase this gate protects. If a third
// appears, someone added a path to runJobCleanup without deciding whether a scoped run may reach it.
const callSites = (src.match(/runJobCleanup\(/g) || []).length;
check('runJobCleanup has exactly the two call sites this gate accounts for', callSites === 2, { callSites });

// The pair is a contradiction, and the cleanup path behind `if (isCleanupOnly)` runs with skipUnseenCheck true, so
// --cleanup-only with --source is 13 Dec through a second door. It must refuse at argument parsing.
// The Supabase env is blanked so a regression that gets as far as creating a client fails loudly here, rather than
// failing for an unrelated reason and looking like a pass.
function runIngest(argv: string[]) {
  const res = spawnSync(process.execPath, ['--import', 'tsx', 'scripts/ingest.ts', ...argv], {
    cwd: process.cwd(),
    env: { ...process.env, SUPABASE_URL: '', NEXT_PUBLIC_SUPABASE_URL: '', SUPABASE_SERVICE_ROLE_KEY: '', SUPABASE_SERVICE_KEY: '' },
    encoding: 'utf8',
    timeout: 60_000,
  });
  return { status: res.status, stderr: res.stderr || '' };
}

const conflict = runIngest(['--cleanup-only', '--source', 'jazzhr-belaytechnologies']);
check('--cleanup-only with --source exits 2', conflict.status === 2, { status: conflict.status });
check('the refusal names the conflict', conflict.stderr.includes('cannot be used together'));

// A guard that also refuses the legitimate uses is worse than no guard.
const cleanupOnly = runIngest(['--cleanup-only', '--dry-run']);
check('--cleanup-only alone gets past the parse', !cleanupOnly.stderr.includes('cannot be used together'), { status: cleanupOnly.status });
const sourceOnly = runIngest(['--source', 'jazzhr-belaytechnologies', '--dry-run']);
check('--source alone gets past the parse', !sourceOnly.stderr.includes('cannot be used together'), { status: sourceOnly.status });

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
