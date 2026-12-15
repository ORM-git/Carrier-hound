import { describe, expect, it } from 'vitest';
import { findOwnedApplyUrls } from '../../../../scripts/utils/ownedApplyUrls';

function fakeJobs(rowsByUrl: Record<string, string | null>, opts: { failOn?: string[] } = {}) {
  const queries: string[][] = [];
  const client = {
    from(_table: string) {
      return {
        select(_columns: string) {
          return {
            async in(_column: string, values: readonly string[]) {
              queries.push([...values]);
              if (opts.failOn && values.some((v) => opts.failOn!.includes(v))) {
                return { data: null, error: { message: 'statement timeout' } };
              }
              const data = values
                .filter((v) => v in rowsByUrl)
                .map((v) => ({ apply_url: rowsByUrl[v] }));
              return { data, error: null };
            },
          };
        },
      };
    },
  };
  return { client, queries };
}

describe('findOwnedApplyUrls', () => {
  it('answers for the whole batch in one query and keeps only what a row owns', async () => {
    const { client, queries } = fakeJobs({ 'https://a/1': 'https://a/1', 'https://a/2': 'https://a/2' });
    const owned = await findOwnedApplyUrls(client as any, ['https://a/1', 'https://a/2', 'https://a/3']);
    expect([...owned].sort()).toEqual(['https://a/1', 'https://a/2']);
    expect(queries).toHaveLength(1);
  });

  it('dedupes the input and ignores empty urls', async () => {
    const { client, queries } = fakeJobs({ 'https://a/1': 'https://a/1' });
    const owned = await findOwnedApplyUrls(client as any, ['https://a/1', 'https://a/1', null, undefined, '']);
    expect([...owned]).toEqual(['https://a/1']);
    expect(queries[0]).toEqual(['https://a/1']);
  });

  it('asks nothing when the batch has no urls', async () => {
    const { client, queries } = fakeJobs({});
    const owned = await findOwnedApplyUrls(client as any, [null, undefined, '']);
    expect(owned.size).toBe(0);
    expect(queries).toHaveLength(0);
  });

  it('chunks a large batch instead of sending one oversized query', async () => {
    const urls = Array.from({ length: 5 }, (_, i) => `https://a/${i}`);
    const { client, queries } = fakeJobs({});
    await findOwnedApplyUrls(client as any, urls, 2);
    expect(queries.map((q) => q.length)).toEqual([2, 2, 1]);
  });

  it('fails open: a failed lookup returns nothing and the rest of the batch is still checked', async () => {
    const urls = Array.from({ length: 4 }, (_, i) => `https://a/${i}`);
    const { client, queries } = fakeJobs({ 'https://a/2': 'https://a/2', 'https://a/3': 'https://a/3' }, { failOn: ['https://a/0'] });
    const owned = await findOwnedApplyUrls(client as any, urls, 2);
    expect(queries).toHaveLength(2);
    expect([...owned].sort()).toEqual(['https://a/2', 'https://a/3']);
  });

  it('is a no-op without a client', async () => {
    await expect(findOwnedApplyUrls(null, ['https://a/1'])).resolves.toEqual(new Set());
  });
});
