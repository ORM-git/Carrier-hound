/**
 * scripts/test-known-jobs-preload.ts
 *
 * The detail-reuse preload is the only thing that stops every detail adapter refetching 50 bodies per
 * board per run. It read `jobs.description`, a column the ingest stopped writing when descriptions moved
 * to `job_descriptions`, so it returned null for every row and reuse was dead.
 *
 * The adapter tests inject `knownJobs` by hand, so they prove the consumer and never the producer. This
 * test drives the producer against a fake client: if the `job_descriptions` read is removed, the map comes
 * back with null descriptions and this file fails.
 *
 * Run: npx tsx scripts/test-known-jobs-preload.ts
 */
import assert from 'assert';
import { loadKnownJobsForSource, shouldRefreshDetail } from './ingest';

const BODY = 'Responsible for the care and fitting of cabinetry on site. '.repeat(28).slice(0, 1640);

/**
 * The freshness refresh (23 Dec) withholds about one stored detail in ten from reuse, keyed on
 * hash(salt:jobId), and the salt is CYCLE_ID || GITHUB_RUN_ID || hour-<n>. CI always sets GITHUB_RUN_ID, so the
 * salt is a different string on every run: on roughly one run in five, one of this fixture's two rows was withheld,
 * the map came back with one entry instead of two, and the file failed with `actual: 1, expected: 2` on a head that
 * passes on a laptop. Nothing about the read order or the fetch order changes the answer - the salt does.
 *
 * So the salt is pinned for the assertions about the map, and the withholding itself is asserted separately, by
 * count, against a salt that withholds exactly one row. Both halves are computed from the real hash rather than
 * written down, so a change to the percent or the hash fails here instead of silently making the pin a lie.
 */
const IDS = ['job-1', 'job-2'];

function saltWithholding(ids: string[], wanted: 0 | 1): string {
  for (let i = 0; i < 500; i++) {
    const salt = `preload-test-${i}`;
    if (ids.filter((id) => shouldRefreshDetail(id, salt)).length === wanted) return salt;
  }
  throw new Error(`no salt withholds ${wanted} of this fixture's rows`);
}

process.env.CYCLE_ID = saltWithholding(IDS, 0);

interface JobRow {
  id: string;
  source_job_id: string;
  salary_min: number | null;
  salary_max: number | null;
  currency: string | null;
  salary_period: string | null;
  salary_text: string | null;
}

/**
 * Minimal PostgREST-shaped fake: `from(table).select(...).eq(...).gte(...).limit(...)` and
 * `from(table).select(...).in('job_id', ids)` are awaited directly, so each chain is thenable.
 */
function fakeClient(jobRows: JobRow[], descRows: Array<{ job_id: string; description_text: string | null }>) {
  return {
    from(table: string) {
      let ids: string[] = [];
      const chain: any = {
        select: () => chain,
        eq: () => chain,
        gte: () => chain,
        limit: () => chain,
        in: (_column: string, values: string[]) => {
          ids = values;
          return chain;
        },
        then: (resolve: any, reject: any) => {
          const payload =
            table === 'jobs'
              ? { data: jobRows, error: null }
              : { data: descRows.filter((d) => ids.includes(d.job_id)), error: null };
          return Promise.resolve(payload).then(resolve, reject);
        },
      };
      return chain;
    },
  } as any;
}

async function main() {
  const jobs: JobRow[] = [
    { id: 'job-1', source_job_id: 'acme-27', salary_min: null, salary_max: null, currency: null, salary_period: null, salary_text: null },
    { id: 'job-2', source_job_id: 'acme-32', salary_min: 1, salary_max: 2, currency: 'USD', salary_period: 'yearly', salary_text: null },
  ];
  const descs = [{ job_id: 'job-1', description_text: BODY }];

  const caps = { sourceIdColumn: true, jobDescriptionsTable: true };
  const { known, degraded } = await loadKnownJobsForSource(
    fakeClient(jobs, descs),
    { id: 'acme', name: 'Acme (BambooHR)', type: 'bamboohr', target: 'acme', enabled: true } as any,
    caps
  );

  assert.strictEqual(degraded, null, 'preload does not report a degradation on a clean read');
  assert.strictEqual(known.size, 2, 'every stored row is in the map');
  const withBody = known.get('acme-27');
  assert(withBody, 'row with a stored body is present');
  assert.strictEqual(withBody!.description, BODY, 'body comes from job_descriptions, not from jobs.description');
  assert.strictEqual(withBody!.description!.length, 1640, 'the whole body is carried, not a snippet');
  const withoutBody = known.get('acme-32');
  assert(withoutBody, 'row without a description row is still known (it is backlog, not new)');
  assert.strictEqual(withoutBody!.description, null, 'a missing description row yields null, never an invented body');
  assert.strictEqual(withoutBody!.salary_min, 1, 'the other stored columns ride along');

  // The offload table is optional in the schema; when it is absent the preload must still return the rows
  // (descriptions null) rather than failing the source. Capabilities are an input, not module state, so
  // both cases run in one process with no reset between them.
  const legacy = await loadKnownJobsForSource(
    fakeClient(jobs, descs),
    { id: 'acme', name: 'Acme (BambooHR)', type: 'bamboohr', target: 'acme', enabled: true } as any,
    { ...caps, jobDescriptionsTable: false }
  );
  assert.strictEqual(legacy.known.size, 2, 'no job_descriptions table: rows still preloaded');
  assert.strictEqual(legacy.known.get('acme-27')!.description, null, 'no job_descriptions table: no body claimed');

  // The promise the cell above depends on: a stored row is either reused or counted as refreshed, never dropped. The
  // refresh withholds a row from reuse; it does not lose it, and the caller is told how many details it will pay for.
  const pinnedCycle = process.env.CYCLE_ID;
  process.env.CYCLE_ID = saltWithholding(IDS, 1);
  const withholding = await loadKnownJobsForSource(
    fakeClient(jobs, descs),
    { id: 'acme', name: 'Acme (BambooHR)', type: 'bamboohr', target: 'acme', enabled: true } as any,
    caps
  );
  process.env.CYCLE_ID = pinnedCycle;
  assert.strictEqual(withholding.known.size, 1, 'the refresh withholds one stored detail from reuse');
  assert.strictEqual(withholding.refreshed, 1, 'and counts it, so the run knows it will pay for that detail');
  assert.strictEqual(
    withholding.known.size + withholding.refreshed,
    jobs.length,
    'no stored row is lost: every row is either reused or counted as refreshed'
  );

  console.log('known-jobs preload test: all passed');
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
