import { describe, it, expect, vi, beforeEach } from 'vitest';
import fixture from './fixtures/greythr-published-jobs.json';

vi.mock('../../../../scripts/utils/polite-fetch', () => ({
  politeFetchJson: vi.fn(),
}));

import { politeFetchJson } from '../../../../scripts/utils/polite-fetch';
import { GreythrAdapter } from '../../../../scripts/adapters/greythr';

const mocked = politeFetchJson as unknown as ReturnType<typeof vi.fn>;

const source = { id: 'greythr-greytip', name: 'Greytip (greythr)', type: 'greythr' as const, target: 'greytip', enabled: true };

describe('greythr adapter', () => {
  beforeEach(() => {
    mocked.mockReset();
  });

  it('maps a recorded live response to normalized jobs', async () => {
    mocked.mockResolvedValue(fixture);
    const report = { pages: [] as any[], reportedTotal: null };
    const jobs = await new GreythrAdapter().fetchJobs(source as any, { report });

    const rows = (fixture as any).data;
    expect(jobs).toHaveLength(rows.length);
    expect(report.pages).toEqual([{ index: 0, status: 'ok', httpStatus: 200, jobsReturned: rows.length }]);

    const first = jobs[0];
    expect(first.source).toBe('greythr');
    expect(first.source_type).toBe('ats');
    expect(first.source_job_id).toBe(`greytip-${rows[0].id}`);
    expect(first.title).toBe(rows[0].title);
    expect(first.apply_url).toBe(rows[0].apply_url);
    expect(first.company).toBe('Greytip');
    expect(first.company_slug).toBe('greytip');
  });

  it('carries the provider publication date on every posting', async () => {
    mocked.mockResolvedValue(fixture);
    const jobs = await new GreythrAdapter().fetchJobs(source as any);
    const undated = jobs.filter((j) => !j.posted_at);
    expect(undated).toHaveLength(0);
    const rows = (fixture as any).data;
    // published_on_career_page wins over created_at when both are present
    const idx = rows.findIndex((r: any) => r.published_on_career_page && r.created_at);
    expect(new Date(jobs[idx].posted_at as string).toISOString()).toBe(
      new Date(rows[idx].published_on_career_page).toISOString(),
    );
  });

  it('posts to the published_jobs endpoint for the target tenant', async () => {
    mocked.mockResolvedValue({ data: [] });
    await new GreythrAdapter().fetchJobs({ ...source, target: 'acme.greythr.com' } as any);
    const [url, options] = mocked.mock.calls[0];
    expect(url).toBe('https://acme.greythr.com/hire/api/career/published_jobs/');
    expect(options.method).toBe('POST');
  });

  it('refuses a response without a data array instead of reporting an empty board', async () => {
    mocked.mockResolvedValue({ jobs: [] });
    await expect(new GreythrAdapter().fetchJobs(source as any)).rejects.toThrow(/no data array/);
  });

  it('throws on a duplicate job id rather than silently dropping one', async () => {
    const row = (fixture as any).data[0];
    mocked.mockResolvedValue({ data: [row, row] });
    await expect(new GreythrAdapter().fetchJobs(source as any)).rejects.toThrow(/duplicate job id/);
  });

  it('rejects a target that is not a tenant slug', async () => {
    await expect(new GreythrAdapter().fetchJobs({ ...source, target: 'https://x/y' } as any)).rejects.toThrow(/tenant/);
  });
});
