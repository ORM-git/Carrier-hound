import { it, expect } from 'vitest';
import { buildRadarPayloadFromGroups } from '@/lib/jobs/radarAggregate';

/**
 * The Radar payload is public. It must never carry an employer name: jobs_public masks the company column to
 * "Verified Employer", and reading the unmasked table to fill a public aggregate is a disclosure that was ruled out.
 * The grouped read has no company column at all, so topCompanies stays empty everywhere.
 */
it('the public radar payload carries no employer names anywhere', () => {
  const payload = buildRadarPayloadFromGroups([
    { country_code: 'IN', location: 'Bangalore', remote_scope: null, remote_eligibility: null, total_count: 5, verified_count: 5 },
    { country_code: null, location: 'Remote worldwide', remote_scope: 'remote', remote_eligibility: 'worldwide', total_count: 5, verified_count: 5 },
  ]);

  expect(payload.cities.find((c: any) => c.name === 'Bangalore').topCompanies).toEqual([]);
  expect(payload.worldwideRemote.topCompanies).toEqual([]);
  expect(payload.header.totalActive).toBe(10);

  const serialized = JSON.stringify(payload);
  expect(serialized).not.toContain('Verified Employer');
  expect(serialized).not.toContain('company');
});
