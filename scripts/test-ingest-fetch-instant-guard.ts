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
import { touchUnchangedLastSeen, updateExistingJobs } from './ingest';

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
        const filters: Array<{ op: 'eq' | 'lt' | 'in' | 'isnull'; col: string; val: unknown }> = [];
        const orGroups: Array<Array<{ op: 'eq' | 'lt' | 'in' | 'isnull'; col: string; val: unknown }>> = [];
        const apply = () => {
          const matches = (row: FakeRow, f: { op: string; col: string; val: unknown }) => {
            if (f.op === 'eq') return String((row as any)[f.col]) === String(f.val);
            // SQL, not JavaScript: `col < stamp` is UNKNOWN when the column is NULL, so the row is not matched.
            // Modelling it as '' made a NULL look like the oldest possible stamp, which is the opposite of what the
            // database does, and it hid row 208 behind a green cell.
            if (f.op === 'lt') return (row as any)[f.col] != null && String((row as any)[f.col]) < String(f.val);
            if (f.op === 'isnull') return (row as any)[f.col] == null;
            return (f.val as string[]).includes(String((row as any)[f.col]));
          };
          const targets = rows.filter((row) =>
            // Every plain filter is AND-ed, as PostgREST does; an `or=` is ONE disjunction beside them.
            filters.every((f) => matches(row, f)) && orGroups.every((group) => group.some((f) => matches(row, f)))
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
          // PostgREST's or= string, limited to the one shape production sends: "col.lt.<stamp>,col.is.null".
          or: (expr: string) => {
            const group = String(expr).split(',').map((part) => part.trim()).filter(Boolean).map((part) => {
              const [col, op, ...rest] = part.split('.');
              const val = rest.join('.');
              return op === 'is' && val === 'null'
                ? { op: 'isnull' as const, col, val: null }
                : { op: op as 'eq' | 'lt' | 'in', col, val };
            });
            orGroups.push(group);
            return chain;
          },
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
  // 5. Row 208: a row that has never been stamped is still seen. `last_seen_at < touchedAt` is UNKNOWN for NULL, so the
  // forward-only guard silently excluded exactly the rows it was not written about - and no companion update covered
  // them. The fake above models SQL's NULL comparison rather than ''.replace, which is why this cell can go red.
  {
    const rows: FakeRow[] = [{ id: 'job-null', last_seen_at: null as any, title: 'x' }];
    const { client, writes } = fakeClient(rows);
    const s = stats();
    await touchUnchangedLastSeen(client, ['job-null'], s, 0, 50, 'fixture', FETCHED_BY_OLD_RUN);
    check('a row whose last_seen_at is NULL is heartbeaten too',
      writes.length === 1 && rows[0].last_seen_at === FETCHED_BY_OLD_RUN, { writes, last: rows[0].last_seen_at });
  }
  {
    const rows: FakeRow[] = [{ id: 'job-newer', last_seen_at: WRITTEN_BY_NEW_RUN, title: 'x' }];
    const { client, writes } = fakeClient(rows);
    const s = stats();
    await touchUnchangedLastSeen(client, ['job-newer'], s, 0, 50, 'fixture', FETCHED_BY_OLD_RUN);
    check('and the forward-only rule still holds beside it', writes.length === 0, writes);
  }
  {
    const rows: FakeRow[] = [{ id: 'job-1', last_seen_at: STORED_BEFORE_BOTH, title: 'x' }];
    const { client, writes } = fakeClient(rows);
    const s = stats();
    await touchUnchangedLastSeen(client, ['job-1'], s, 0, 50, 'fixture', FETCHED_BY_OLD_RUN);
    check('a heartbeat whose data is newer moves last_seen_at to the fetch instant',
      writes.length === 1 && rows[0].last_seen_at === FETCHED_BY_OLD_RUN, rows[0].last_seen_at);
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
    // Behavioural, not a signature: cells 2 and 4 above already prove a row written through updateExistingJobs and a
    // heartbeat carry the FETCH instant rather than the write instant. What this cell still has to prove is that the
    // production call site passes it at all, or the fix is dead code - and it proves that by argument POSITION rather
    // than by the literal text of its neighbours. The old check pinned the sixth argument's literal value, `5`, and
    // went red when that argument became the bulk/per-row conditional; a signature check that reads positions survives
    // an argument whose value changes and fails when the argument order does, which is the thing that matters.
    const callArgs = (source: string, name: string): string[][] => {
      const calls: string[][] = [];
      let from = 0;
      for (;;) {
        const at = source.indexOf(name, from);
        if (at === -1) break;
        let i = at + name.length;
        // The name ends with the opening paren, so the scan starts inside the call: depth is 1, not 0.
        let depth = 1;
        let arg = '';
        const args: string[] = [];
        for (; i < source.length; i++) {
          const ch = source[i];
          if (ch === '(') { depth++; }
          if (ch === ')') { depth--; if (depth === 0) { i++; break; } }
          if (ch === ',' && depth === 1) { args.push(arg.trim()); arg = ''; continue; }
          arg += ch;
        }
        args.push(arg.trim());
        calls.push(args);
        from = i;
      }
      return calls;
    };
    // Line comments stripped first: the bulk/per-row argument carries one inline, and a comma inside it would split
    // the argument list at the wrong place.
    const updateCalls = callArgs(src.replace(/\/\/[^\n]*/g, ''), 'updateExistingJobs(').filter((args) => args.length > 1 && args[1] === 'toUpdate');
    check('the production update call passes the fetch instant as its seventh argument',
      updateCalls.length > 0 && updateCalls.every((args) => args[6] === 'sourceFetchedAt'),
      updateCalls.map((args) => args.slice(0, 8)));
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
