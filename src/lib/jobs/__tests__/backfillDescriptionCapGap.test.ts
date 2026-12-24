/**
 * EXPECTED FAILURE FILE: the source backfill writes a body over the store cap into the row uncapped.
 *
 * scripts/backfill-source-descriptions.ts never applies the storage cap itself. writeDescriptions hands
 * `description_text: u.description` straight to the client, and the fill path does the same, so the only cap in the
 * chain is the adapter's. The sanitizer states the budget as a fact about what we store
 * (DESCRIPTION_STORE_CHARS = 16,000, "what we STORE per posting") and every adapter applies it, so a real body arrives
 * capped today and this gap is latent: it goes live the moment an adapter, a caller or a new source hands the backfill
 * a longer body.
 *
 * Boundary: this case asserts at the payload boundary, on the text the client is actually asked to write, not on the
 * intermediate update list. A cap added anywhere above the client would flip it.
 *
 * Structure, on purpose: every fixture and every setup assertion runs in beforeAll, outside the wrapper. The `it.fails`
 * below contains the one assertion that does not hold today, so a broken fixture cannot pass as the cap failure, and no
 * setup assertion pins the current payload text, so a cap added at the write boundary reaches that case and reports
 * "expected to fail but passed" rather than failing setup. When that happens, move the case into the passing suite.
 *
 * The client is a strictly local fake: it records the payload and answers as a successful write would. No database, no
 * network. All fixtures are invented. The implementation is not touched.
 */
import { beforeAll, describe, expect, it } from 'vitest';
import { DESCRIPTION_STORE_CHARS } from '../../../../scripts/utils/sanitizer';
import { descriptionUpdatesFor, writeDescriptions } from '../../../../scripts/backfill-source-descriptions';

const INVENTED_BODY = 'A tidy bench, a shared kettle, and a wall of labelled drawers. '.repeat(400);

/** Records every description_text the client is asked to write, and answers like a successful write. */
function recordingClient(log: { descriptionWrites: string[] }) {
  const builder = (table: string, kind: 'upsert' | 'update', payload: unknown) => {
    const self: Record<string, unknown> = {
      eq: () => self,
      is: () => self,
      in: () => self,
      select: async () => {
        if (table !== 'job_descriptions') return { data: null, error: null };
        const rows = (kind === 'upsert' ? (payload as Array<{ description_text: string }>) : [payload as { description_text: string }]);
        for (const row of rows) log.descriptionWrites.push(row.description_text);
        return { data: rows.map((row) => ({ job_id: (row as { job_id?: string }).job_id ?? 'job-1' })), error: null };
      },
      then: (resolve: (value: unknown) => unknown) => Promise.resolve({ data: null, error: null }).then(resolve),
    };
    return self;
  };
  return {
    from: (table: string) => ({
      upsert: (rows: unknown, _options?: unknown) => builder(table, 'upsert', rows),
      update: (patch: unknown) => builder(table, 'update', patch),
    }),
  };
}

let writes: string[] = [];

beforeAll(async () => {
  const log = { descriptionWrites: [] as string[] };
  const stored = new Map([
    [
      'src-1',
      {
        id: 'job-1',
        source_job_id: 'src-1',
        title: 'Bench Keeper',
        description: null,
        hasDescriptionRow: false,
        posted_at: null,
      },
    ],
  ]);

  // Fixture and setup, asserted here so they cannot be mistaken for the cap failure.
  expect(INVENTED_BODY.length).toBeGreaterThan(DESCRIPTION_STORE_CHARS);
  const updates = descriptionUpdatesFor([{ source_job_id: 'src-1', description: INVENTED_BODY }], stored as never);
  expect(updates).toHaveLength(1);
  expect(updates[0].description).toBe(INVENTED_BODY);

  const written = await writeDescriptions(recordingClient(log) as never, updates);
  expect(written).toBe(1);
  // Setup only: one payload was recorded, and it is a body. Its text is deliberately NOT compared here, so that a
  // cap added at the write boundary reaches the `it.fails` case below and reports "expected to fail but passed"
  // instead of breaking this setup.
  expect(log.descriptionWrites).toHaveLength(1);
  expect(typeof log.descriptionWrites[0]).toBe('string');
  expect(log.descriptionWrites[0].length).toBeGreaterThan(0);
  writes = log.descriptionWrites;
});

describe('the store cap the backfill write path does not apply', () => {
  it.fails('writes no more than the store cap into the row', () => {
    expect(writes[0].length).toBeLessThanOrEqual(DESCRIPTION_STORE_CHARS);
  });
});
