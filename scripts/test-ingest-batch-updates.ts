import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Unit proof for the batched update path in scripts/ingest.ts updateExistingJobs.
 *
 * What is real: the function itself, its payload building, its grouping and its failure accounting, driven
 * through a mock supabase client that records every statement it is asked to send. What is not proven here:
 * Postgres behaviour. The jobs_touch_last_seen trigger only exists in a real database, so its behaviour under
 * this path is proven by scripts/test-ingest-pglite-integration.ts (which applies every migration and asserts
 * that existing rows come out with last_seen_at advanced), not by this file.
 *
 * Run: npx tsx scripts/test-ingest-batch-updates.ts
 */

const here = path.dirname(fileURLToPath(import.meta.url));
const repo = path.join(here, '..');

type Call = { op: 'upsert' | 'update'; table: string; payload: any[] | any; onConflict?: string };

function mockSupabase(options: { failUpsertTimes?: number; failEveryWrite?: boolean } = {}) {
  const calls: Call[] = [];
  let upsertAttempts = 0;
  const make = () => {
    const client: any = {
      from(table: string) {
        return {
          upsert(payload: any[], opts?: { onConflict?: string }) {
            upsertAttempts++;
            const failing = options.failEveryWrite || upsertAttempts <= (options.failUpsertTimes ?? 0);
            calls.push({ op: 'upsert', table, payload, onConflict: opts?.onConflict });
            return Promise.resolve({ error: failing ? { message: `upsert failed (${table})` } : null });
          },
          update(payload: any) {
            const failing = options.failEveryWrite;
            calls.push({ op: 'update', table, payload });
            return {
              eq(_col: string, _val: string) {
                return Promise.resolve({ error: failing ? { message: `update failed (${table})` } : null });
              },
            };
          },
        };
      },
    };
    return client;
  };
  return { supabase: make(), calls };
}

function stats() {
  return { inserted: 0, updated: 0, failed: 0, skipped: 0 } as any;
}

function item(shape: 'plain' | 'with_salary', i: number) {
  const base: any = {
    title: `Job ${i}`,
    company: 'Acme',
    location: 'Remote',
    posted_at: '2026-11-24T10:00:00Z',
    discovered_at: '2026-11-01T00:00:00Z',
    source: 'example-co',
    source_job_id: `example-co-j${i}`,
    description: `Description ${i}`,
  };
  if (shape === 'with_salary') {
    base.salary_min = 100;
    base.salary_max = 200;
  }
  return base;
}

const original = (i: number) => ({
  source: 'example-co',
  source_job_id: `example-co-j${i}`,
  description: `Description ${i}`,
} as any);

let passed = 0;
let failed = 0;
function check(name: string, ok: boolean, detail?: unknown) {
  if (ok) {
    passed++;
    console.log(`  ✓ ${name}`);
  } else {
    failed++;
    console.log(`  ✗ ${name}`);
    if (detail !== undefined) console.log(`      ${JSON.stringify(detail).slice(0, 800)}`);
  }
}

async function main() {
  const ingest = await import(path.join(repo, 'scripts', 'ingest.ts'));
  const { updateExistingJobs, groupByKeySignature, INGEST_DB_CHUNK } = ingest as any;

  check('INGEST_DB_CHUNK is exported and is the batch size', INGEST_DB_CHUNK === 200, INGEST_DB_CHUNK);

  console.log('\n1. 200 rows of one shape produce exactly one jobs statement');
  {
    const { supabase, calls } = mockSupabase();
    const rows = Array.from({ length: 200 }, (_, i) => ({ id: `id-${i}`, item: item('plain', i), original: original(i) }));
    const st = stats();
    const err = await updateExistingJobs(supabase, rows, st, true, 0);
    const jobCalls = calls.filter((c) => c.table === 'jobs');
    check('one jobs statement', jobCalls.length === 1, calls.map((c) => `${c.op}:${c.table}`));
    check('it is an upsert on id', jobCalls[0]?.op === 'upsert' && jobCalls[0]?.onConflict === 'id', jobCalls[0]?.onConflict);
    check('the payload carries all 200 rows', Array.isArray(jobCalls[0]?.payload) && (jobCalls[0].payload as any[]).length === 200);
    check('no per-row update was used', calls.every((c) => c.op !== 'update'), calls.length);
    check('stats.updated is row-accurate (200)', st.updated === 200, st);
    check('no error returned', err === null, err);
    check('descriptions still batch once per chunk',
      calls.filter((c) => c.table === 'job_descriptions').length === 1,
      calls.filter((c) => c.table === 'job_descriptions').length);
  }

  console.log('\n2. Two shapes in one chunk produce two statements, and no payload carries a key its row lacked');
  {
    const { supabase, calls } = mockSupabase();
    const rows = [
      { id: 'a', item: item('plain', 1), original: original(1) },
      { id: 'b', item: item('with_salary', 2), original: original(2) },
      { id: 'c', item: item('plain', 3), original: original(3) },
    ];
    const st = stats();
    await updateExistingJobs(supabase, rows, st, false, 0);
    const upserts = calls.filter((c) => c.op === 'upsert' && c.table === 'jobs');
    check('two jobs statements, one per key signature', upserts.length === 2, upserts.length);
    const groups = groupByKeySignature(rows);
    check('groupByKeySignature splits by sorted key set', groups.length === 2 && groups[0].length === 2 && groups[1].length === 1,
      groups.map((g: any[]) => g.length));
    const byId = new Map<string, any>();
    for (const u of upserts) for (const row of u.payload as any[]) byId.set(row.id, row);
    check('row a (no salary) carries no salary keys', !('salary_min' in byId.get('a')!) && !('salary_max' in byId.get('a')!), Object.keys(byId.get('a')!));
    check('row b (with salary) carries both salary keys', 'salary_min' in byId.get('b')! && 'salary_max' in byId.get('b')!, Object.keys(byId.get('b')!));
    check('every payload row carries the fresh last_seen_at', [...byId.values()].every((r) => typeof r.last_seen_at === 'string' && r.last_seen_at.length > 0));
    check('every payload row is active', [...byId.values()].every((r) => r.is_active === true && r.status === 'active'));
  }

  console.log('\n3. An unknown source date does not travel, and discovered_at never travels');
  {
    const { supabase, calls } = mockSupabase();
    const nullDate = { ...item('plain', 9), posted_at: null };
    const rows = [{ id: 'z', item: nullDate, original: original(9) }];
    await updateExistingJobs(supabase, rows, stats(), false, 0);
    const payload = (calls.find((c) => c.table === 'jobs')!.payload as any[])[0];
    check('no posted_at key when the source date is unknown', !('posted_at' in payload), Object.keys(payload));
    check('no discovered_at key (insert-only)', !('discovered_at' in payload), Object.keys(payload));
  }

  console.log('\n4. A group that fails twice falls back to per-row updates, and the numbers stay row-accurate');
  {
    const { supabase, calls } = mockSupabase({ failUpsertTimes: 2 });
    const rows = Array.from({ length: 5 }, (_, i) => ({ id: `id-${i}`, item: item('plain', i), original: original(i) }));
    const st = stats();
    const err = await updateExistingJobs(supabase, rows, st, false, 0);
    const upserts = calls.filter((c) => c.op === 'upsert' && c.table === 'jobs');
    const updates = calls.filter((c) => c.op === 'update' && c.table === 'jobs');
    check('the group was tried twice before falling back', upserts.length === 2, upserts.length);
    check('the fallback is one update per row', updates.length === 5, updates.length);
    check('every row was updated through the fallback', st.updated === 5 && st.failed === 0, st);
    check('firstError carries the group failure', typeof err === 'string' && err.includes('upsert failed'), err);
  }

  console.log('\n5. When the fallback also fails, stats.failed counts rows and firstError is set once');
  {
    const { supabase } = mockSupabase({ failEveryWrite: true });
    const rows = Array.from({ length: 4 }, (_, i) => ({ id: `id-${i}`, item: item('plain', i), original: original(i) }));
    const st = stats();
    const err = await updateExistingJobs(supabase, rows, st, false, 0);
    check('stats.failed equals the group size, once', st.failed === 4, st);
    check('stats.updated did not move', st.updated === 0, st);
    check('one error message returned', typeof err === 'string' && err.length > 0, err);
  }

  console.log('\n6. Default chunk size is INGEST_DB_CHUNK, so 250 rows are two chunks');
  {
    const { supabase, calls } = mockSupabase();
    const rows = Array.from({ length: 250 }, (_, i) => ({ id: `id-${i}`, item: item('plain', i), original: original(i) }));
    const st = stats();
    await updateExistingJobs(supabase, rows, st, false, 0);
    const upserts = calls.filter((c) => c.op === 'upsert' && c.table === 'jobs');
    check('two chunks, one statement each', upserts.length === 2, upserts.length);
    check('200 then 50 rows', JSON.stringify(upserts.map((u) => (u.payload as any[]).length)) === JSON.stringify([200, 50]),
      upserts.map((u) => (u.payload as any[]).length));
    check('stats.updated is 250', st.updated === 250, st);
  }

  console.log('\n7. The old per-row default is gone from the source');
  {
    const src = fs.readFileSync(path.join(repo, 'scripts', 'ingest.ts'), 'utf8');
    check('chunkSize no longer defaults to 5', !/chunkSize:\s*number\s*=\s*5\b/.test(src));
    check('chunkSize defaults to INGEST_DB_CHUNK', /chunkSize:\s*number\s*=\s*INGEST_DB_CHUNK/.test(src));
  }

  console.log(`\n${passed} passed, ${failed} failed.`);
  console.log('Local proof of the function only: the jobs_touch_last_seen trigger is exercised by scripts/test-ingest-pglite-integration.ts.');
  if (failed > 0) process.exit(1);
}

main().catch((e) => {
  console.error(e);
  process.exit(1);
});
