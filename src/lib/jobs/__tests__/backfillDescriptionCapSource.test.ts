/**
 * Where the store cap lives for bodies the source backfill writes.
 *
 * scripts/backfill-source-descriptions.ts writes the body an adapter returned into job_descriptions. It does not clean
 * or cap that body itself, and that is deliberate today: every adapter the backfill reads bodies from applies
 * cleanAndTruncateDescription(..., DESCRIPTION_STORE_CHARS) before returning a posting, so the text reaches the write
 * path already cleaned and already inside the storage budget the sanitizer states.
 *
 * These cells pin that division. They are what makes the missing write cap a latent gap rather than a live one: if an
 * adapter drops its cap, the backfill starts storing whatever that source publishes, and this file fails first.
 *
 * The write path's own missing cap is pinned as an expected failure in backfillDescriptionCapGap.test.ts, next door.
 * All fixtures here are invented.
 */
import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { DESCRIPTION_STORE_CHARS } from '../../../../scripts/utils/sanitizer';
import { descriptionUpdatesFor } from '../../../../scripts/backfill-source-descriptions';

/** The eight sources the backfill fetches bodies for, as the script's own header lists them. */
const BACKFILL_ADAPTERS = [
  'workable',
  'breezy',
  'bamboohr',
  'oracle',
  'paylocity',
  'careerplug',
  'rippling',
  'successfactors',
];

function adapterSource(name: string): string {
  return readFileSync(`scripts/adapters/${name}.ts`, 'utf8');
}

describe('the store cap on bodies the backfill writes', () => {
  it('is applied by every adapter the backfill reads a body from, at the shared constant', () => {
    // The cap is not re-typed per adapter: each one passes the same constant, so the storage budget moves in one place.
    // A source that stopped capping would otherwise be invisible here and would store an uncapped body through the
    // backfill, because the backfill's write has no cap of its own.
    for (const name of BACKFILL_ADAPTERS) {
      const source = adapterSource(name);
      expect(source, `${name} imports the shared store cap`).toContain('DESCRIPTION_STORE_CHARS');
      expect(source, `${name} caps a body at the shared store cap`).toMatch(
        /cleanAndTruncateDescription\([\s\S]{0,400}?DESCRIPTION_STORE_CHARS/
      );
    }
  });

  it('carries an adapter-cleaned body at exactly the store cap through the update builder byte for byte', () => {
    // The largest body the storage budget allows, and the marker an adapter leaves when it had to cut one: the builder
    // must not clean or cut it a second time. A second pass would add a second "..." and change stored text that a
    // reader may already have seen. The fixture is built to exactly DESCRIPTION_STORE_CHARS for that reason.
    const invented = 'A tidy bench, a shared kettle, and a wall of labelled drawers. '.repeat(300);
    const cleanedByAdapter = invented.slice(0, DESCRIPTION_STORE_CHARS - 3) + '...';
    expect(cleanedByAdapter).toHaveLength(DESCRIPTION_STORE_CHARS);
    expect(cleanedByAdapter.endsWith('...')).toBe(true);
    const stored = new Map([
      [
        'src-1',
        {
          id: 'job-1',
          source_job_id: 'src-1',
          title: 'Bench Keeper',
          description: null,
          hasDescriptionRow: true,
          posted_at: null,
        },
      ],
    ]);
    const updates = descriptionUpdatesFor([{ source_job_id: 'src-1', description: cleanedByAdapter }], stored as never);
    expect(updates).toHaveLength(1);
    expect(updates[0].description).toBe(cleanedByAdapter);
    expect(updates[0].description).toHaveLength(DESCRIPTION_STORE_CHARS);
  });
});
