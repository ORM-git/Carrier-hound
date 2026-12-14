import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const fixtureHtml = readFileSync(
  join(__dirname, 'fixtures', 'freshteam-jobs-10times.html'),
  'utf8',
);

vi.mock('../../../../scripts/utils/polite-fetch', () => ({
  politeFetchText: vi.fn(),
}));
vi.mock('../../../../scripts/utils/tenant-robots', () => ({
  tenantAllows: vi.fn(),
}));

import { politeFetchText } from '../../../../scripts/utils/polite-fetch';
import { tenantAllows } from '../../../../scripts/utils/tenant-robots';
import { FreshteamAdapter, parseFreshteamCards } from '../../../../scripts/adapters/freshteam';

const mocked = politeFetchText as unknown as ReturnType<typeof vi.fn>;
const robots = tenantAllows as unknown as ReturnType<typeof vi.fn>;
const source = { id: 'freshteam-10times', name: '10times (freshteam)', type: 'freshteam' as const, target: '10times', enabled: true };

describe('freshteam adapter', () => {
  beforeEach(() => {
    mocked.mockReset();
    robots.mockReset();
    robots.mockResolvedValue(true);
  });

  it('parses the recorded live list page into cards', () => {
    const cards = parseFreshteamCards(fixtureHtml);
    expect(cards.length).toBeGreaterThan(0);
    expect(cards[0].href).toMatch(/^\/jobs\/[^/]+\//);
    expect(cards[0].title.length).toBeGreaterThan(2);
  });

  it('maps cards to normalized jobs with the location the page states', async () => {
    mocked.mockResolvedValue(fixtureHtml);
    const report = { pages: [] as any[], reportedTotal: null };
    const jobs = await new FreshteamAdapter().fetchJobs(source as any, { report });
    const cards = parseFreshteamCards(fixtureHtml);

    expect(jobs).toHaveLength(cards.length);
    expect(report.pages).toEqual([{ index: 0, status: 'ok', httpStatus: 200, jobsReturned: cards.length }]);
    expect(jobs[0].source).toBe('freshteam');
    expect(jobs[0].title).toBe(cards[0].title);
    expect(jobs[0].location).toBe(cards[0].location);
    expect(jobs[0].apply_url).toBe(`https://10times.freshteam.com${cards[0].href}`);
    expect(jobs[0].company).toBe('10times');
    expect(jobs[0].source_job_id.startsWith('10times-')).toBe(true);
  });

  it('leaves posted_at null because the employer publishes no date, and carries first sighting in discovered_at', async () => {
    mocked.mockResolvedValue(fixtureHtml);
    const before = Date.now();
    const jobs = await new FreshteamAdapter().fetchJobs(source as any);
    const after = Date.now();
    for (const j of jobs) {
      expect(j.posted_at).toBeNull();
      const t = new Date(j.discovered_at as string).getTime();
      expect(t).toBeGreaterThanOrEqual(before - 1000);
      expect(t).toBeLessThanOrEqual(after + 1000);
    }
  });

  it('fails the board when the card markup is gone instead of reporting zero jobs', async () => {
    mocked.mockResolvedValue('<html><body>No openings right now</body></html>');
    await expect(new FreshteamAdapter().fetchJobs(source as any)).rejects.toThrow(/structure changed/);
  });

  it('follows the pager instead of cutting a big board at page one', async () => {
    const page1 = fixtureHtml.replace('</body>', '<a href="/jobs?page=2">Next</a></body>');
    mocked.mockResolvedValueOnce(page1).mockResolvedValueOnce(fixtureHtml);
    const report = { pages: [] as any[], reportedTotal: null } as any;
    const jobs = await new FreshteamAdapter().fetchJobs(source as any, { report });
    const perPage = parseFreshteamCards(fixtureHtml).length;
    expect(mocked).toHaveBeenCalledTimes(2);
    // Same fixture served as both pages, so the second page's ids are already seen and are dropped:
    // the pager is followed, and a repeated posting never becomes two rows.
    expect(jobs).toHaveLength(perPage);
    expect(report.pages).toHaveLength(2);
    expect(report.pages[1].jobsReturned).toBe(perPage);
  });

  it('rejects a target that is not a tenant slug', async () => {
    await expect(new FreshteamAdapter().fetchJobs({ ...source, target: 'a/b' } as any)).rejects.toThrow(/tenant/);
  });
  it('asks the tenant robots.txt and skips the shared check on its own fetch', async () => {
    mocked.mockResolvedValue(fixtureHtml);
    await new FreshteamAdapter().fetchJobs(source as any);
    expect(robots).toHaveBeenCalledWith('10times.freshteam.com', ['/jobs'], 1000);
    const [url, options] = mocked.mock.calls[0];
    expect(String(url)).toContain('/jobs');
    expect(options).toEqual({ skipRobotsCheck: true });
  });

  it('fails the board when our robots check refuses the path, naming the parser as the reason', async () => {
    robots.mockResolvedValue(false);
    await expect(new FreshteamAdapter().fetchJobs(source as any)).rejects.toThrow(/robots/);
    expect(mocked).not.toHaveBeenCalled();
  });
});
