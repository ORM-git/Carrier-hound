/**
 * Row 46: an older ingest update must not overwrite a newer stored row.
 *
 * The defect: the guard existed but was stamped at WRITE time. An old run that fetched a board at 21:05 and
 * resumed at 22:30 stamped 22:30, which is later than the 22:06 a fresh run had already written, so the guard
 * passed and the older fetch landed. "Newer" has to mean newer data, not a later writer.
 *
 * The fake below applies only the filters production actually sends, in the order it sends them. That is what
 * makes these cells bite: delete the .lt('last_seen_at', ...) from updateExistingJobs or from
 * touchUnchangedLastSeen and the write is no longer filtered, so the older row wins and the cell goes red.
 * A fake that re-implemented the comparison itself would pass either way.
 *
 * Run: npx tsx scripts/test-ingest-fetch-instant-guard.ts
 */
import { HEARTBEAT_MIN_AGE_HOURS, KNOWN_JOB_REUSE_HOURS, touchUnchangedLastSeen, updateExistingJobs } from './ingest';

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) { passed++; console.log(`PASS ${name}`); }
  else { failed++; console.error(`FAIL ${name}${detail === undefined ? '' : ` -> ${JSON.stringify(detail)}`}`); }
}

interface FakeRow {
  id: string;
  last_seen_at: string;
  title: string;
}

/**
 * A jobs table whose UPDATE applies the filters the caller sent: .eq('id'), and .lt('last_seen_at', stamp) when
 * it is sent. No .lt means no guard, which is exactly the behaviour a deleted predicate produces.
 */
function fakeClient(rows: FakeRow[]) {
  const writes: Array<{ id: string; payload: Record<string, unknown> }> = [];
  const client = {
    from: (_table: string) => ({
      update: (payload: Record<string, unknown>) => {
        const filters: Array<{ op: 'eq' | 'lt' | 'in'; col: string; val: unknown }> = [];
        const apply = () => {
          const targets = rows.filter((row) =>
            filters.every((f) => {
              if (f.op === 'eq') return String((row as any)[f.col]) === String(f.val);
              if (f.op === 'lt') return String((row as any)[f.col] ?? '') < String(f.val);
              return (f.val as string[]).includes(String((row as any)[f.col]));
            })
          );
          for (const row of targets) {
            Object.assign(row, payload);
            writes.push({ id: row.id, payload });
          }
          return { data: targets.map((r) => ({ id: r.id })), error: null };
        };
        const chain: any = {
          eq: (col: string, val: unknown) => { filters.push({ op: 'eq', col, val }); return chain; },
          lt: (col: string, val: unknown) => { filters.push({ op: 'lt', col, val }); return chain; },
          in: (col: string, val: unknown) => { filters.push({ op: 'in', col, val }); return chain; },
          select: async () => apply(),
          then: (resolve: (v: any) => any) => resolve(apply()),
        };
        return chain;
      },
    }),
  };
  return { client, writes };
}

const stats = (): any => ({ sourceName: 'fixture', inserted: 0, updated: 0, failed: 0, duplicateSkipped: 0 });
const item = (title: string) => ({ source: 'greenhouse', source_job_id: 'gh-1', title, posted_at: '2026-12-01T00:00:00.000Z' });
const FETCHED_BY_OLD_RUN = '2026-12-19T21:05:00.000Z';
const WRITTEN_BY_NEW_RUN = '2026-12-19T22:06:00.000Z';
const STORED_BEFORE_BOTH = '2026-12-19T21:00:00.000Z';

async function main() {
  // 1. The row case: an old run resuming after a newer run already wrote must be rejected.
  {
    const rows: FakeRow[] = [{ id: 'job-1', last_seen_at: WRITTEN_BY_NEW_RUN, title: 'Newer content' }];
    const { client, writes } = fakeClient(rows);
    const s = stats();
    const err = await updateExistingJobs(
      client,
      [{ id: 'job-1', item: item('Older content'), original: {} as any }],
      s,
      false,
      0,
      5,
      FETCHED_BY_OLD_RUN
    );
    check('old run after a newer write: no error', err === null, err);
    check('old run after a newer write: the newer row is untouched', rows[0].title === 'Newer content', rows[0]);
    check('old run after a newer write: no content write issued', writes.length === 0, writes);
    check('old run after a newer write: counted as a lost race, not as an update', s.updated === 0 && s.raceSkipped === 1, s);
  }

  // 2. The same run's own write lands, and it carries the FETCH instant, not the write instant.
  {
    const rows: FakeRow[] = [{ id: 'job-1', last_seen_at: STORED_BEFORE_BOTH, title: 'Stale content' }];
    const { client, writes } = fakeClient(rows);
    const s = stats();
    const err = await updateExistingJobs(
      client,
      [{ id: 'job-1', item: item('Fresh content'), original: {} as any }],
      s,
      false,
      0,
      5,
      FETCHED_BY_OLD_RUN
    );
    check('a run whose data is newer than the stored row writes', err === null && writes.length === 1, { err, writes });
    check('the write is counted', s.updated === 1 && (s.raceSkipped ?? 0) === 0, s);
    check('last_seen_at carries the fetch instant, not the write instant',
      rows[0].last_seen_at === FETCHED_BY_OLD_RUN, rows[0].last_seen_at);
  }

  // 3. No fetch instant supplied: the old behaviour is unchanged for any caller that does not pass one.
  {
    const rows: FakeRow[] = [{ id: 'job-1', last_seen_at: STORED_BEFORE_BOTH, title: 'Stale content' }];
    const { client, writes } = fakeClient(rows);
    const s = stats();
    await updateExistingJobs(client, [{ id: 'job-1', item: item('Fresh content'), original: {} as any }], s, false, 0);
    check('without a fetch instant the write still lands', writes.length === 1 && s.updated === 1, { writes, s });
    check('without a fetch instant the stamp is the write instant',
      Date.parse(rows[0].last_seen_at) > Date.parse(WRITTEN_BY_NEW_RUN), rows[0].last_seen_at);
  }

  // 4. The heartbeat for unchanged rows follows the same rule and never moves last_seen_at backward.
  {
    const rows: FakeRow[] = [{ id: 'job-1', last_seen_at: WRITTEN_BY_NEW_RUN, title: 'x' }];
    const { client, writes } = fakeClient(rows);
    const s = stats();
    await touchUnchangedLastSeen(client, ['job-1'], s, 0, 50, 'fixture', FETCHED_BY_OLD_RUN);
    check('an old run does not move last_seen_at backward', rows[0].last_seen_at === WRITTEN_BY_NEW_RUN, rows[0].last_seen_at);
    check('the skipped heartbeat issues no write', writes.length === 0, writes);
  }
  {
    const before = (minutes: number) =>
      new Date(Date.parse(FETCHED_BY_OLD_RUN) - (HEARTBEAT_MIN_AGE_HOURS * 60 + minutes) * 60_000).toISOString();
    const due: FakeRow[] = [{ id: 'job-1', last_seen_at: before(1), title: 'x' }];
    const first = fakeClient(due);
    await touchUnchangedLastSeen(first.client, ['job-1'], stats(), 0, 50, 'fixture', FETCHED_BY_OLD_RUN);
    check('a heartbeat that is due moves last_seen_at to the fetch instant',
      first.writes.length === 1 && due[0].last_seen_at === FETCHED_BY_OLD_RUN, due[0].last_seen_at);

    // The row was seen recently enough for every reader of the column, so the most expensive write on the table is
    // not made. It is still counted as touched: the run did see it, and nothing about it failed.
    const fresh: FakeRow[] = [{ id: 'job-1', last_seen_at: before(-1), title: 'x' }];
    const second = fakeClient(fresh);
    const s = stats();
    await touchUnchangedLastSeen(second.client, ['job-1'], s, 0, 50, 'fixture', FETCHED_BY_OLD_RUN);
    check('a row heartbeaten inside the window is not written again',
      second.writes.length === 0 && fresh[0].last_seen_at === before(-1), fresh[0].last_seen_at);
    check('the skipped row is not a failure', s.failed === 0 && s.unchangedTouched === 1, s);
    check('a daily visit skips one heartbeat and writes the next, well before the 7-day expiry',
      HEARTBEAT_MIN_AGE_HOURS > 24 && HEARTBEAT_MIN_AGE_HOURS < 47, HEARTBEAT_MIN_AGE_HOURS);
    check('detail reuse still covers a row whose heartbeat was skipped',
      KNOWN_JOB_REUSE_HOURS >= HEARTBEAT_MIN_AGE_HOURS + 24, KNOWN_JOB_REUSE_HOURS);
  }

  // 5. The production call site must pass the fetch instant, or the fix is dead code: a source's writes have to be
  //    stamped before the adapter fetch, not at write time.
  {
    const fs = await import('fs');
    const path = await import('path');
    const { fileURLToPath } = await import('url');
    const here = path.dirname(fileURLToPath(import.meta.url));
    const src = fs.readFileSync(path.join(here, 'ingest.ts'), 'utf8');
    const fetchedAtDeclared = /const sourceFetchedAt = new Date\(\)\.toISOString\(\);/.test(src);
    check('ingest.ts declares the source fetch instant', fetchedAtDeclared);
    check('the update call passes the fetch instant',
      /updateExistingJobs\(\s*supabase,\s*toUpdate,\s*stats,\s*hasJobDescriptionsTable,\s*UPDATE_RETRY_DELAY_MS,\s*5,\s*sourceFetchedAt\s*\)/.test(src));
    check('the unchanged heartbeat passes the fetch instant',
      /touchUnchangedLastSeen\(\s*supabase,\s*unchanged\.map\(\(row\) => row\.id\),\s*stats,\s*UPDATE_RETRY_DELAY_MS,\s*UNCHANGED_TOUCH_CHUNK,\s*source\.name,\s*sourceFetchedAt\s*\)/.test(src));
    // The stamp has to be taken before the fetch, not after the rows are in hand.
    const declareAt = src.indexOf('const sourceFetchedAt = new Date().toISOString();');
    const fetchAt = src.indexOf('rawJobs = await fetchRawJobsRaced(adapter, source, fetchCtx);', declareAt);
    check('the fetch instant is taken before the adapter fetch', declareAt > 0 && fetchAt > declareAt, { declareAt, fetchAt });
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => { console.error(e); process.exit(1); });
