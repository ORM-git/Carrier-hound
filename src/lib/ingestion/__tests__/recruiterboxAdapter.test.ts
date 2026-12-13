import { describe, it, expect, vi, beforeEach } from 'vitest';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';

const fixtureHtml = readFileSync(
  join(__dirname, 'fixtures', 'recruiterbox-widget-eclypsium.html'),
  'utf8',
);

vi.mock('../../../../scripts/utils/polite-fetch', () => ({
  politeFetchText: vi.fn(),
}));

import { politeFetchText } from '../../../../scripts/utils/polite-fetch';
import { RecruiterboxAdapter, parseRecruiterboxCards } from '../../../../scripts/adapters/recruiterbox';

const mocked = politeFetchText as unknown as ReturnType<typeof vi.fn>;
const source = { id: 'recruiterbox-eclypsium', name: 'Eclypsium (recruiterbox)', type: 'recruiterbox' as const, target: 'eclypsium', enabled: true };

describe('recruiterbox adapter', () => {
  beforeEach(() => {
    mocked.mockReset();
  });

  it('parses the recorded live widget page into cards', () => {
    const cards = parseRecruiterboxCards(fixtureHtml);
    expect(cards.length).toBeGreaterThan(3);
    expect(cards[0].href).toMatch(/\/widget\/jobs\/\d+/);
    expect(cards[0].title.length).toBeGreaterThan(2);
  });

  it('maps cards to normalized jobs with the stated location', async () => {
    mocked.mockResolvedValue(fixtureHtml);
    const report = { pages: [] as any[], reportedTotal: null };
    const jobs = await new RecruiterboxAdapter().fetchJobs(source as any, { report });
    const cards = parseRecruiterboxCards(fixtureHtml);

    expect(jobs).toHaveLength(cards.length);
    expect(report.pages).toEqual([{ index: 0, status: 'ok', httpStatus: 200, jobsReturned: cards.length }]);
    expect(jobs[0].source).toBe('recruiterbox');
    expect(jobs[0].title).toBe(cards[0].title);
    expect(jobs[0].apply_url.startsWith('https://eclypsium.recruiterbox.com/widget/jobs/')).toBe(true);
    expect(jobs[0].company).toBe('Eclypsium');
  });

  it('leaves posted_at null because the employer publishes no date, and carries first sighting in discovered_at', async () => {
    mocked.mockResolvedValue(fixtureHtml);
    const before = Date.now();
    const jobs = await new RecruiterboxAdapter().fetchJobs(source as any);
    const after = Date.now();
    for (const j of jobs) {
      expect(j.posted_at).toBeNull();
      const t = new Date(j.discovered_at as string).getTime();
      expect(t).toBeGreaterThanOrEqual(before - 1000);
      expect(t).toBeLessThanOrEqual(after + 1000);
    }
  });

  it('fails the board when the widget markup is gone instead of reporting zero jobs', async () => {
    mocked.mockResolvedValue('<html><body>No jobs</body></html>');
    await expect(new RecruiterboxAdapter().fetchJobs(source as any)).rejects.toThrow(/structure changed/);
  });

  it('rejects a target that is not a tenant slug', async () => {
    await expect(new RecruiterboxAdapter().fetchJobs({ ...source, target: 'a/b' } as any)).rejects.toThrow(/tenant/);
  });
});
