import { describe, expect, it } from 'vitest';
import { BACKFILL_SOURCE_ORDER, DETAIL_MODE_SOURCES, LIST_MODE_SOURCES } from '../backfillSourceOrder';

describe('description backfill run order', () => {
  it('runs every detail-mode source before any list-mode source', () => {
    const firstList = Math.min(...LIST_MODE_SOURCES.map((s) => BACKFILL_SOURCE_ORDER.indexOf(s)));
    const lastDetail = Math.max(...DETAIL_MODE_SOURCES.map((s) => BACKFILL_SOURCE_ORDER.indexOf(s)));
    expect(firstList).toBeGreaterThan(lastDetail);
  });

  it('keeps the detail group in backlog order', () => {
    expect(BACKFILL_SOURCE_ORDER.filter((s) => (DETAIL_MODE_SOURCES as readonly string[]).includes(s))).toEqual([
      ...DETAIL_MODE_SOURCES,
    ]);
  });

  it('names every source exactly once', () => {
    expect(BACKFILL_SOURCE_ORDER).toHaveLength(DETAIL_MODE_SOURCES.length + LIST_MODE_SOURCES.length);
    expect(new Set(BACKFILL_SOURCE_ORDER).size).toBe(BACKFILL_SOURCE_ORDER.length);
  });
});
