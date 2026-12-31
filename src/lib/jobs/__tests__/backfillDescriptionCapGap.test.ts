/**
 * The source backfill writes no body over the store cap (DESCRIPTION_STORE_CHARS, "what we STORE per posting").
 *
 * This file was an expected failure until 31 Dec 2026: writeDescriptions handed `u.description` straight to the client,
 * so the only cap in the chain was the adapter's. The cap now sits at the write as well.
 *
 * Boundary: the cases assert on the text the client is actually asked to write, not on the intermediate update list.
 *
 * The client is a strictly local fake: it records the payload and answers as a successful write would. No database, no
 * network. All fixtures are invented.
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
  // Setup only: one payload was recorded, and it is a body.
  expect(log.descriptionWrites).toHaveLength(1);
  expect(typeof log.descriptionWrites[0]).toBe('string');
  expect(log.descriptionWrites[0].length).toBeGreaterThan(0);
  writes = log.descriptionWrites;
});

describe('the store cap on the backfill write path', () => {
  it('writes no more than the store cap into the row', () => {
    expect(writes[0].length).toBeLessThanOrEqual(DESCRIPTION_STORE_CHARS);
  });

  it('holds on the path that fills an existing empty row, and leaves a body inside the cap unchanged', async () => {
    const log = { descriptionWrites: [] as string[] };
    const inside = INVENTED_BODY.slice(0, DESCRIPTION_STORE_CHARS - 1).trim();
    const row = { hasDescriptionRow: true, storedText: '', title: 'Bench Keeper' };
    await writeDescriptions(recordingClient(log) as never, [
      { ...row, id: 'job-1', description: INVENTED_BODY },
      { ...row, id: 'job-2', description: inside },
    ] as never);
    expect(log.descriptionWrites).toHaveLength(2);
    expect(log.descriptionWrites[0].length).toBeLessThanOrEqual(DESCRIPTION_STORE_CHARS);
    expect(log.descriptionWrites[1]).toBe(inside);
  });
});
