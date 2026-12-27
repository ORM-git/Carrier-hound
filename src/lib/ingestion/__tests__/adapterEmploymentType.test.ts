import { describe, it, expect, vi, beforeEach } from 'vitest';

vi.mock('../../../../scripts/utils/polite-fetch', () => ({
  politeFetchJson: vi.fn(),
  politeFetchText: vi.fn(),
}));

import { politeFetchJson } from '../../../../scripts/utils/polite-fetch';
import { GreenhouseAdapter } from '../../../../scripts/adapters/greenhouse';
import { RemoteOKAdapter } from '../../../../scripts/adapters/remoteok';

const json = politeFetchJson as unknown as ReturnType<typeof vi.fn>;

const greenhouseSource = {
  id: 'greenhouse-acme',
  name: 'Acme (Greenhouse)',
  type: 'greenhouse' as const,
  target: 'acme',
  enabled: true,
};

const remoteOkSource = {
  id: 'remoteok',
  name: 'RemoteOK',
  type: 'remoteok' as const,
  target: 'https://remoteok.com/api',
  enabled: true,
};

function board(metadata: Array<{ name: string; value: unknown }> | undefined, title = 'Senior Backend Engineer') {
  return {
    jobs: [
      {
        id: 1,
        title,
        absolute_url: 'https://boards.greenhouse.io/acme/jobs/1',
        location: { name: 'Berlin, Germany' },
        content: '<p>Build things.</p>',
        metadata,
      },
    ],
    meta: { total: 1 },
  };
}

async function greenhouseType(metadata: Array<{ name: string; value: unknown }> | undefined, title?: string) {
  json.mockResolvedValue(board(metadata, title));
  const jobs = await new GreenhouseAdapter().fetchJobs(greenhouseSource as any, { report: { pages: [], reportedTotal: null } } as any);
  expect(jobs).toHaveLength(1);
  return jobs[0].job_type;
}

describe('adapters keep the employment type the source states', () => {
  beforeEach(() => {
    json.mockReset();
  });

  it('greenhouse stores the type the board states, not "job"', async () => {
    expect(await greenhouseType([{ name: 'Employment Type', value: 'Full-time' }])).toBe('full-time');
  });

  it('greenhouse still stores "job" when the board states nothing', async () => {
    expect(await greenhouseType([])).toBe('job');
    expect(await greenhouseType(undefined)).toBe('job');
  });

  it('greenhouse reads a "Job Type" label too, and leaves an unrelated label unstated', async () => {
    expect(await greenhouseType([{ name: 'Job Type', value: 'Part-time' }])).toBe('part-time');
    expect(await greenhouseType([{ name: 'Team', value: 'Full-time' }])).toBe('job');
  });

  it('greenhouse: an intern title still outranks a stated full-time', async () => {
    expect(await greenhouseType([{ name: 'Employment Type', value: 'Full-time' }], 'Engineering Intern')).toBe('internship');
  });

  it('an adapter with no type field at all stores "job" for a plain title and internship for an intern title', async () => {
    json.mockResolvedValue([
      { position: 'Senior Backend Engineer', company: 'Acme', url: 'https://remoteok.com/1', description: 'x' },
      { position: 'Design Intern', company: 'Acme', url: 'https://remoteok.com/2', description: 'x' },
    ]);
    const jobs = await new RemoteOKAdapter().fetchJobs(remoteOkSource as any);
    expect(jobs.map((j) => j.job_type)).toEqual(['job', 'internship']);
  });
});
