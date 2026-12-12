/**
 * Point 3 guard: posted_at must never be supplied by a column default.
 *
 * first_seen_at records when we first saw a row (DEFAULT now(), and it is what the card's
 * arrival age shows). posted_at must record only what the source said about posting. While
 * posted_at carried DEFAULT NOW(), a write that omitted it stamped the crawl time as the
 * posting date, and every feed orders by posted_at DESC NULLS LAST - so a board's undated
 * back catalogue sorted at the top as if it had been published today.
 *
 * Offline only: no DB, no network. The two payload models below are the point of the test:
 * they show what the old default did and what the column must do instead.
 *
 * Run: npx tsx scripts/test-posted-at-no-default.ts
 */
import fs from 'node:fs';
import path from 'node:path';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) {
    passed++;
    console.log(`PASS ${name}`);
  } else {
    failed++;
    console.error(`FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`);
  }
}

const MIGRATION = 'supabase/migrations/20261212a_jobs_posted_at_drop_default.sql';
const CRAWL_TIME = '2026-12-12T06:00:00.000Z';

/** public.jobs as it was: posted_at carries DEFAULT NOW(). */
function oldSchemaInsert(payload: Record<string, unknown>): Record<string, unknown> {
  return { first_seen_at: CRAWL_TIME, last_seen_at: CRAWL_TIME, posted_at: CRAWL_TIME, ...payload };
}

/** public.jobs after the migration: no default on posted_at, so an omitted key stays unknown. */
function newSchemaInsert(payload: Record<string, unknown>): Record<string, unknown> {
  return { first_seen_at: CRAWL_TIME, last_seen_at: CRAWL_TIME, posted_at: null, ...payload };
}

function main() {
  const migrationPath = path.resolve(process.cwd(), MIGRATION);
  check('the migration exists', fs.existsSync(migrationPath), MIGRATION);
  const migration = fs.existsSync(migrationPath) ? fs.readFileSync(migrationPath, 'utf8') : '';
  check('it drops the posted_at default',
    /ALTER TABLE public\.jobs ALTER COLUMN posted_at DROP DEFAULT;/.test(migration));
  check('it carries the read-only measurement query for the rows the default stamped',
    /abs\(extract\(epoch FROM \(posted_at - first_seen_at\)\)\) < 5/.test(migration));
  check('it states the rollback', /SET DEFAULT NOW\(\);/.test(migration));

  // No later migration re-adds the default.
  const migrationsDir = path.resolve(process.cwd(), 'supabase', 'migrations');
  const later = fs
    .readdirSync(migrationsDir)
    .filter((f) => f.endsWith('.sql') && f > path.basename(MIGRATION))
    .flatMap((f) => fs.readFileSync(path.join(migrationsDir, f), 'utf8').split('\n').map((l) => `${f}: ${l}`))
    .filter((l) => !l.trim().startsWith('--') && /ALTER COLUMN posted_at SET DEFAULT/i.test(l));
  check('no later migration re-adds a posted_at default', later.length === 0, later);

  // The dump the repo ships must carry it too.
  const dump = fs.readFileSync(path.resolve(process.cwd(), 'supabase', 'schema.generated.sql'), 'utf8');
  check('the schema dump includes the migration', dump.includes('ALTER TABLE public.jobs ALTER COLUMN posted_at DROP DEFAULT;'));

  // Both TS insert paths send posted_at explicitly, so the default was never theirs to rely on.
  const ingestSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts', 'ingest.ts'), 'utf8');
  const boardSrc = fs.readFileSync(path.resolve(process.cwd(), 'scripts', 'board-ingest.ts'), 'utf8');
  check('scripts/ingest.ts normalizes the source date and sends null when there is none',
    /posted_at:\s*normalizeDate\(j\.posted_at\)/.test(ingestSrc));
  check('scripts/board-ingest.ts sends null when the board gives no date',
    /posted_at:\s*j\.posted_at \|\| null/.test(boardSrc));

  // Payload model: the difference the migration makes, in both directions.
  const omitted = { source: 'greenhouse', source_job_id: 'gh-1', title: 'Engineer' };
  check('[model] before: an omitted posted_at became the crawl time - the defect',
    oldSchemaInsert(omitted).posted_at === CRAWL_TIME);
  check('[model] after: an omitted posted_at stays unknown',
    newSchemaInsert(omitted).posted_at === null);
  check('[model] after: an explicit source date is untouched',
    newSchemaInsert({ ...omitted, posted_at: '2026-11-30T09:00:00.000Z' }).posted_at === '2026-11-30T09:00:00.000Z');
  check('[model] arrival is still recorded when the date is unknown',
    newSchemaInsert(omitted).first_seen_at === CRAWL_TIME);

  // An unknown date sorts last, never first: the ordering claim this guard protects.
  const serviceSrc = fs.readFileSync(path.resolve(process.cwd(), 'src', 'lib', 'jobs', 'service.ts'), 'utf8');
  check('the feed orders by posted_at with unknown dates last',
    /order\("posted_at", \{ ascending: false, nullsFirst: false \}\)/.test(serviceSrc));
  check('a NULL posted_at never passes a recency window',
    /A NULL posted_at \(unknown source date\) never passes an active window/.test(serviceSrc));

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main();
