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

  // 3. A missing table must not stop the work: the body still runs, and the record says nothing was recorded.
  {
    const { client, writes } = fakeClient({ insertFails: true });
    let ran = false;
    const result = await withRecordedRun(
      client,
      { actor: 'scripts/backfill-job-category.ts', mode: 'apply', before: {} },
      async (runId) => {
        ran = true;
        check('an unrecorded run gets a null id', runId === null, String(runId));
        return 7;
      }
    );
    check('the body still runs when the table is missing', ran);
    check('the result still comes back', result === 7);
    check('no close is attempted without an id', writes.filter((w) => w.op === 'update').length === 0);
  }

  console.log(`\n${passed} passed, ${failed} failed`);
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
