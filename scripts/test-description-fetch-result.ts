/**
 * How the last request for a posting's own page ended (row 335): what the adapters note, and what is written.
 *
 * The defect: every adapter that asks for postings one at a time caught a failed request and said nothing, so a posting
 * we could not read and a posting with no text left the same trace.
 *
 * Offline: no database, no network.
 * Run: npx tsx scripts/test-description-fetch-result.ts
 */
import assert from 'node:assert';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { noteDescriptionResult } from './adapters/descriptionFetch';
import type { FetchContext } from './adapters/types';
import { countDescriptionResults, writeDescriptionFetchResults } from './utils/descriptionFetchResult';

const here = path.dirname(fileURLToPath(import.meta.url));

async function run() {
  const ctx: FetchContext = {};
  noteDescriptionResult(ctx, 'a', { text: 'We are hiring.' });
  noteDescriptionResult(ctx, 'b', { text: '  ' });
  noteDescriptionResult(ctx, 'c', { text: null });
  noteDescriptionResult(ctx, 'd', 'failed');
  noteDescriptionResult(undefined, 'e', 'failed');
  assert.deepStrictEqual(Object.fromEntries(ctx.descriptionResults!), { a: 'ok', b: 'empty', c: 'empty', d: 'failed' });
  assert.deepStrictEqual(countDescriptionResults(ctx.descriptionResults), { ok: 1, empty: 2, failed: 1 });
  assert.deepStrictEqual(countDescriptionResults(undefined), { ok: 0, empty: 0, failed: 0 });

  // The write: scoped to the board, in batches, and only rows whose value differs.
  const calls: Array<Record<string, unknown>> = [];
  const client = (error: { message: string } | null = null) => ({
    from: (table: string) => {
      const call: Record<string, unknown> = { table };
      const q: any = {
        update: (patch: unknown) => ((call.patch = patch), q),
        eq: (c: string, v: string) => ((call[c] = v), q),
        in: (c: string, v: string[]) => ((call[c] = v), q),
        or: (e: string) => ((call.or = e), calls.push(call), Promise.resolve({ error })),
      };
      return q;
    },
  });
  const many = new Map<string, 'ok' | 'failed'>(Array.from({ length: 150 }, (_, i) => [`j${i}`, i < 120 ? 'ok' : 'failed']));
  assert.strictEqual(await writeDescriptionFetchResults(client(), 'oracle:acme', many), null);
  assert.deepStrictEqual(calls.map((c) => [(c.patch as any).description_fetch_result, (c.source_job_id as string[]).length]), [['ok', 100], ['ok', 20], ['failed', 30]]);
  assert.ok(calls.every((c) => c.table === 'jobs' && c.source_id === 'oracle:acme' && Object.keys(c.patch as object).length === 1));
  assert.strictEqual(calls[0].or, 'description_fetch_result.is.null,description_fetch_result.neq.ok');
  assert.strictEqual(await writeDescriptionFetchResults(client({ message: 'boom' }), 's', many), 'boom', 'an error is returned, not thrown');

  // Every adapter that asks for postings one at a time notes both endings. Read from source, so a new one cannot skip it.
  const dir = path.join(here, 'adapters');
  const asking = fs.readdirSync(dir).filter((f) => /\.ts$/.test(f) && /maxDetailFetchesPerBoard/.test(fs.readFileSync(path.join(dir, f), 'utf8')) && f !== 'types.ts' && f !== 'descriptionFetch.ts');
  assert.ok(asking.length >= 8, `expected the eight detail adapters, found ${asking.join(', ')}`);
  for (const f of asking) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    assert.ok(/noteDescriptionResult\(ctx, [^;]*\{ text: /.test(src), `${f} notes an answered request`);
    assert.ok(/noteDescriptionResult\(ctx, [^;]*'failed'\)/.test(src), `${f} notes a failed request`);
  }
  console.log(`description fetch result: all passed (${asking.length} adapters)`);
}

run().catch((err) => {
  console.error(err);
  process.exit(1);
});
