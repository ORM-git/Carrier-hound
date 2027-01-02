/**
 * The record around a bulk category rewrite (migration 20261213a).
 *
 * Offline only: no DB, no network. The fake client models the two calls the record makes - one insert that returns the
 * run id, one update that closes it - and records every write, so the assertions are about what the code writes.
 *
 * The case that matters is the third one: a run that throws must close its row as 'failed' with the message, because a
 * table whose only reachable states are 'running' and 'completed' cannot tell a crash from a job still going. That is
 * the reason the body runs inside withRecordedRun instead of beside a pair of calls.
 *
 * Run: npx tsx scripts/test-category-rewrite-audit.ts
 */
import { withRecordedRun } from './utils/categoryRewriteRun';

let passed = 0;
let failed = 0;

function check(name: string, cond: boolean, detail = '') {
  if (cond) {
    passed++;
    console.log(`  ok   ${name}`);
  } else {
    failed++;
    console.error(`  FAIL ${name}${detail ? ` - ${detail}` : ''}`);
  }
}

/** A client that answers the two calls the record makes and keeps what was written. */
function fakeClient(options: { insertFails?: boolean } = {}) {
  const writes: Array<{ op: 'insert' | 'update'; table: string; payload: Record<string, unknown> }> = [];
  const client = {
    from(table: string) {
      return {
        insert(payload: Record<string, unknown>) {
          writes.push({ op: 'insert', table, payload });
          return {
            select() {
              return {
                async single() {
                  if (options.insertFails) return { data: null, error: { message: 'relation "category_rewrite_runs" does not exist' } };
                  return { data: { id: 'run-1' }, error: null };
                },
              };
            },
          };
        },
        update(payload: Record<string, unknown>) {
          return {
            async eq(_column: string, _value: string) {
              writes.push({ op: 'update', table, payload });
              return { error: null };
            },
          };
        },
      };
    },
  };
  return { client, writes };
}

async function main() {
  console.log('withRecordedRun');

  // 1. A body that throws closes the row as failed, with the message, and the error still reaches the caller.
  {
    const { client, writes } = fakeClient();
    let thrown: unknown = null;
    try {
      await withRecordedRun(
        client,
        { actor: 'scripts/backfill-job-category.ts', mode: 'apply', before: { other: 10, __total: 100 } },
        async () => {
          throw new Error('Read failed: statement timeout');
        }
      );
    } catch (err) {
      thrown = err;
    }
    const update = writes.find((w) => w.op === 'update');
    check('a throwing body rethrows to the caller', thrown instanceof Error && /statement timeout/.test(thrown.message));
    check('a throwing body closes the row', Boolean(update), 'no update was written');
    check('the close is status=failed', update?.payload.status === 'failed', JSON.stringify(update?.payload));
    check('the close carries the error text', update?.payload.error === 'Read failed: statement timeout', String(update?.payload.error));
    check('the close stamps finished_at', typeof update?.payload.finished_at === 'string');
    check('the run id came from the insert', writes[0]?.op === 'insert');
  }

  // 2. A body that returns leaves the row open for the body to close as completed: no 'failed' write is invented.
  {
    const { client, writes } = fakeClient();
    let seenRunId: string | null | undefined;
    const result = await withRecordedRun(
      client,
      { actor: 'scripts/backfill-job-category.ts', mode: 'dry', before: {} },
      async (runId) => {
        seenRunId = runId;
        return 'done';
      }
    );
    check('the body receives the run id', seenRunId === 'run-1', String(seenRunId));
    check('the body result is returned', result === 'done');
    check('a clean body writes no failed close', !writes.some((w) => w.op === 'update' && w.payload.status === 'failed'));
  }

  // 3. An --apply that cannot be recorded does not run at all. This is the case that failed in production on 2 Jan
  // 2027: an apply moved 1,111 jobs, the insert had failed, and the run carried on because the old rule said a missing
  // table must not stop the work. For a dry run that rule still holds (case 4); for an apply it is how a rewrite moves
  // rows with nothing to explain them afterwards.
  {
    const { client, writes } = fakeClient({ insertFails: true });
    let ran = false;
    let thrown: unknown = null;
    try {
      await withRecordedRun(
        client,
        { actor: 'scripts/apply-job-function-subject-rules.ts', mode: 'apply', before: {} },
        async () => {
          ran = true;
          return 7;
        }
      );
    } catch (err) {
      thrown = err;
    }
    check('an unrecordable --apply throws', thrown instanceof Error, String(thrown));
    check('the refusal names the ledger row', thrown instanceof Error && /ledger row/.test(thrown.message), thrown instanceof Error ? thrown.message : '');
    check('the body never runs when the row could not be opened', !ran, 'the body ran, so jobs could have moved unrecorded');
    // The fake records the insert attempt before it answers with the failure, so one write is expected. What the
    // refusal has to guarantee is that the run never reached an update: no close, and nothing past the open.
    check('no update is attempted when the row could not be opened', writes.filter((w) => w.op === 'update').length === 0, JSON.stringify(writes));
    check('the only write is the failed insert attempt', writes.length === 1 && writes[0].op === 'insert', JSON.stringify(writes));
  }

  // 4. A missing table still must not stop a dry run: it changes nothing, so an unrecorded one costs nothing.
  {
    const { client, writes } = fakeClient({ insertFails: true });
    let ran = false;
    const result = await withRecordedRun(
      client,
      { actor: 'scripts/backfill-job-category.ts', mode: 'dry', before: {} },
      async (runId) => {
        ran = true;
        check('an unrecorded dry run gets a null id', runId === null, String(runId));
        return 7;
      }
    );
    check('the dry body still runs when the table is missing', ran);
    check('the dry result still comes back', result === 7);
    check('no close is attempted without an id', writes.filter((w) => w.op === 'update').length === 0);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
