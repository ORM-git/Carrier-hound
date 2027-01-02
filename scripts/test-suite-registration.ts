/**
 * Every `scripts/test-*.ts` is either registered in SUITES or listed here with a reason.
 *
 * Why this exists (23 Dec 2026): scripts/test-ingest-fetch-instant-guard.ts was red on origin/main and nobody knew,
 * because no shard ran it - it was not in SUITES and nothing checked that it should be. CI reported twelve green
 * checks over a broken guard. A guard that is not executed is the same shape as a cancelled check: the code exists,
 * the intent exists, and nothing runs.
 *
 * The rule is deliberately not "register everything". Some of these need a browser, a live database, secrets or a
 * third-party site, and registering one of those turns a quiet gap into a red main - worse than the gap. So a file is
 * either registered, or it is here with the reason it is not, and the reason has to be about the file rather than
 * about nobody having got to it. UNREGISTERED below is the visible count.
 *
 * Run: npx tsx scripts/test-suite-registration.ts
 */
import assert from 'assert';
import fs from 'fs';
import path from 'path';
import { SUITES } from './suite-runner';

/**
 * Files that are deliberately not registered, with the reason.
 *
 * Every entry here was read, and where it was cheap to run, run: the ones marked "passes locally" were executed from
 * a clean worktree and exited 0, so they are candidates for registration rather than deliberate exclusions - they are
 * listed so the number is visible, not so it stays. Do not add an entry without a reason about the file.
 */
export const NOT_IN_SUITES: Readonly<Record<string, string>> = {
  // Fails inside the CI shard while passing standalone (23 Dec): the Python helper it shells out to exits non-zero
  // there, and the cell asserts that status is 0. Registering it would make main red for a reason nobody has
  // diagnosed yet, which is the trade this file exists to avoid. Diagnose it, then move it into SUITES.
  'scripts/test-python-greenhouse-transition.ts': 'the Python helper exits non-zero in the CI runner; passes standalone',

  // Needs a live Postgres, which the suite runner does not have.
  'scripts/test-10m-schema-step1-postgres.ts': 'live postgres: creates and tears down a real cluster',
  'scripts/test-10m-schema-step1-rehearsal.ts': 'live postgres rehearsal of the 10m schema step',
  'scripts/test-16a-rollback-concurrency.ts': 'live postgres: two concurrent writers against a real database',
  'scripts/test-autorenew-plans-postgres.ts': 'live postgres: applies the autorenew migration to a scratch database',
  'scripts/test-autorenew-agreed-amount.mjs': 'live postgres: applies 20261229d to a scratch database and drives the renewal function through it (initdb required)',
  'scripts/test-jobs-feed-page-equivalence.ts': 'live postgres: boots a cluster and compares the feed-page RPC against the route predicate; run before applying 20261229c',
  'scripts/test-postgres-migration-rollback-fixture.ts': 'live postgres: builds the rollback fixture against a cluster',
  'scripts/test-db-table-rls.ts': 'needs DATABASE_URL; without it it reports nothing and passes vacuously',
  'scripts/test-runner-guard.cjs': 'asserts a live runner/database setup rather than code',

  // Needs a browser or a local HTTP server.
  'scripts/test-auth-browser.cjs': 'drives a browser against a local server',
  'scripts/test-jobs-card-geometry.cjs': 'renders the job card in a browser and measures it',
  'scripts/test-jobs-filter-geometry.cjs': 'renders the filter panel in a browser and measures it',
  'scripts/test-mobile-nav-stacking.cjs': 'renders mobile navigation in a browser',
  'scripts/test-profile-browser.cjs': 'drives the profile page in a browser',
  'scripts/test-prompt4-comprehensive.cjs': 'browser walkthrough of the prompt-4 flows',
  'scripts/test-prompt5-real-actions.cjs': 'browser walkthrough of the prompt-5 flows',
  'scripts/test-prompt6-truthful.cjs': 'browser walkthrough of the prompt-6 flows',
  'scripts/test-smoke-production.cjs': 'smoke test against the deployed site, not the working tree',

  // Probes a live third-party site.
  'scripts/test-ashby-desc.ts': 'live network: fetches real ashby boards to check description parsing',
  'scripts/test-greenhouse-desc.ts': 'live network: fetches real greenhouse boards',
  'scripts/test-lever-desc.ts': 'live network: fetches real lever boards',
  'scripts/test-visa.mjs': 'live network: checks visa pages on an external site',
  'scripts/test-scrape.mjs': 'live network: probes a third-party site rather than the repo',
  'scripts/test-search-ratelimit.ts': 'live network: measures the search endpoint rate limit',

  // Needs secrets that the suite runner does not inject.
  'scripts/test-ai-resume-tailor.ts': 'needs model API keys and a database',
  'scripts/test-ai-security.ts': 'reads keys from .env.local',

  // Fails on a clean worktree today. Registered nowhere rather than red in CI; each needs its own fix first.
  'scripts/test-data-correctness-prod.ts': 'fails locally: "Technical Program Manager (TPM)" role mapping assertion',
  'scripts/test-landing-feature-cta.ts': 'fails locally: reads the built static export, which a clean worktree has not built',

  // Offline and passing, not yet registered. Candidates, listed so the count is honest.
  // Registered 27 Dec 2026 by this re-cut, run from a clean worktree at 1ca3b8cb and exit 0: the two .mjs fixture
  // sets, the board-seen tier sweep, the job_pool drift guard, the reverify offline test and the shard-carry sweep.
  // They moved into SUITES rather than here, so the count below is only what genuinely cannot run.

  // Its own CI job, because it needs a real Postgres: .github/workflows/ci.yml:444 runs it directly.
  'scripts/test-deadlock-retry-postgres.ts': 'runs as its own CI job (Deadlock Retry (real PostgreSQL)); needs a real cluster',

  // Intermittent standalone and deterministic inside one transaction, and the cause is the same in both cases.
  // Measured on a clean worktree at 1ca3b8cb, run directly with no wrapper: three runs gave fail, pass, fail on the
  // cell 'a released board is claimable'. Run inside a single transaction it fails every time. The release stamps
  // expires_at = now() and the claim requires expires_at < now(), and now() is transaction_timestamp() - frozen at
  // BEGIN - so within one transaction a released board is never takeable, and across two transactions that land close
  // enough together the two now() values are equal and the strict < still refuses. Production crosses two separate
  // RPCs and is not broken today. #3836 changes it to statement_timestamp() with a <= boundary, which fixes both, and
  // this cell then becomes a guard rather than a coin flip. Registering it before that would red shards
  // intermittently - and a cell that goes green because the harness stopped being transactional is green for a reason
  // nobody chose.

  'scripts/test-dependency-license-inventory.mjs': 'offline, passes locally: candidate for registration',
  'scripts/test-landing-testimonials-flow.ts': 'reads the static export; needs the build shard',
  'scripts/test-landing-testimonials-runner.ts': 'reads the static export; needs the build shard',
};

const here = path.dirname(new URL(import.meta.url).pathname);
const repo = path.resolve(here, '..');
const registered = new Set(SUITES.map((suite) => suite.name));
const files = fs
  .readdirSync(path.join(repo, 'scripts'))
  .filter((name) => /^test-.*\.(ts|mjs|cjs)$/.test(name))
  .map((name) => `scripts/${name}`)
  .sort();

const unregistered = files.filter((file) => !registered.has(file));
const missingReason = unregistered.filter((file) => !(file in NOT_IN_SUITES));
const staleReason = Object.keys(NOT_IN_SUITES).filter((file) => registered.has(file));
const gone = Object.keys(NOT_IN_SUITES).filter((file) => !files.includes(file));

assert.deepStrictEqual(
  missingReason,
  [],
  `these test scripts run in no shard and give no reason: ${missingReason.join(', ')} - register them in SUITES, or add them to NOT_IN_SUITES with the reason they cannot run`
);
assert.deepStrictEqual(gone, [], `NOT_IN_SUITES names files that no longer exist: ${gone.join(', ')}`);

// A stale entry is a note, not a failure: it means somebody registered the file and the reason is now noise. Failing on
// it would make this check depend on the merge order of two patches, which is not a property of the code.
if (staleReason.length > 0) {
  console.log(`note: ${staleReason.length} NOT_IN_SUITES entr(y/ies) are now registered, delete them: ${staleReason.join(', ')}`);
}

console.log(
  `suite registration: ${files.length} test script(s), ${files.length - unregistered.length} registered, ` +
    `${unregistered.length} deliberately not, every one with a reason`
);
