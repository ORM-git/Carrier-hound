import { describe, it, expect, vi } from 'vitest';

// The counting half of the Radar payload moved from a 632-page row walk to one SQL group-by
// (public.radar_location_groups(), created outside the repo). These tests pin the things that must not move with the
// plumbing: the payload shape, the header's definitions, and that every grouped row lands in exactly one bucket.

const GROUPS = [
  { country_code: 'IN', location: 'Bengaluru, India', remote_scope: 'onsite', remote_eligibility: 'onsite', total_count: 40, verified_count: 38 },
  { country_code: 'IN', location: 'Mumbai, India', remote_scope: 'onsite', remote_eligibility: 'onsite', total_count: 10, verified_count: 10 },
  { country_code: 'US', location: 'San Francisco, CA', remote_scope: 'onsite', remote_eligibility: 'onsite', total_count: 25, verified_count: 24 },
  { country_code: null, location: null, remote_scope: 'remote', remote_eligibility: 'worldwide', total_count: 20, verified_count: 20 },
  { country_code: null, location: null, remote_scope: null, remote_eligibility: null, total_count: 5, verified_count: 0 },
];

function makeSupabase(opts: { groups?: any[]; count?: number | null; rpcError?: any } = {}) {
  const groups = opts.groups ?? GROUPS;
  const count = opts.count === undefined ? 100 : opts.count;
  return {
    rpc: vi.fn(async (name: string) => {
      if (name !== 'radar_location_groups') throw new Error(`unexpected rpc ${name}`);
      if (opts.rpcError) return { data: null, error: opts.rpcError };
      return { data: groups, error: null };
    }),
    from: vi.fn((table: string) => {
      if (table === 'ingest_runs') {
        const b: any = {
          select: () => b,
          order: () => b,
          limit: () => b,
          maybeSingle: async () => ({ data: { finished_at: '2026-12-12T01:46:17Z', total_active: 631875, total_verified: 624039 }, error: null }),
        };
        return b;
      }
      if (table === 'jobs_public') {
        const b: any = {
          select: () => b,
          or: () => b,
          eq: () => b,
          then: undefined,
        };
        // head-count query: awaited directly
        b.select = () => b;
        return Object.assign(b, {
          or: () => b,
          eq: () => b,
          // supabase awaits the builder; emulate by making it thenable
          [Symbol.toStringTag]: 'builder',
        });
      }
      throw new Error(`unexpected table ${table}`);
    }),
    __count: count,
  };
}

describe('buildRadarPayload', () => {
  it('keeps the payload shape and header definitions', async () => {
    const { buildRadarPayload } = await import('@/lib/jobs/radarAggregate');
    const sb: any = makeSupabase();
    // The head-count builder is awaited by the implementation; give it a real thenable result.
    const from = sb.from;
    sb.from = (t: string) => {
      const b: any = from(t);
      if (t === 'jobs_public') {
        return {
          select: () => ({
            or: () => ({ eq: () => ({ eq: async () => ({ count: 100, error: null }) }) }),
          }),
        };
      }
      return b;
    };
    const payload = await buildRadarPayload(sb);
    expect(Object.keys(payload).sort()).toEqual(['cities', 'countries', 'header', 'unlocated', 'worldwideRemote']);
    expect(Object.keys(payload.header).sort()).toEqual(['dataAsOf', 'totalActive', 'totalVerified']);
    expect(payload.header.totalActive).toBe(100);
    expect(payload.header.totalVerified).toBe(92); // 38 + 10 + 24 + 20 + 0
    expect(payload.header.dataAsOf).toBe('2026-12-12T01:46:17Z');
    expect(payload.cities[0]).toHaveProperty('topCompanies');
  });

  it('places every grouped row in exactly one bucket', async () => {
    const { buildRadarPayload } = await import('@/lib/jobs/radarAggregate');
    const sb: any = makeSupabase();
    const from = sb.from;
    sb.from = (t: string) => {
      if (t === 'jobs_public') {
        return { select: () => ({ or: () => ({ eq: () => ({ eq: async () => ({ count: 100, error: null }) }) }) }) };
      }
      return from(t);
    };
    const payload = await buildRadarPayload(sb);
    const cityTotal = payload.cities.reduce((n: number, c: any) => n + c.totalCount, 0);
    const countryTotal = Object.values(payload.countries).reduce((n: number, c: any) => n + c.total, 0);
    // Cities and countries overlap by design (a city row also counts toward its country), so the invariant is on the
    // disjoint buckets: worldwide remote plus unlocated plus the city total equals the group total.
    expect(cityTotal + payload.worldwideRemote.totalCount + payload.unlocated.totalCount).toBe(100);
    expect(countryTotal).toBeGreaterThanOrEqual(cityTotal);
    expect(payload.worldwideRemote.totalCount).toBe(20);
    expect(payload.unlocated.totalCount).toBe(5);
  });

  it('falls back to the group sum when the exact count fails', async () => {
    const { buildRadarPayload } = await import('@/lib/jobs/radarAggregate');
    const sb: any = makeSupabase();
    const from = sb.from;
    sb.from = (t: string) => {
      if (t === 'jobs_public') {
        return { select: () => ({ or: () => ({ eq: () => ({ eq: async () => ({ count: null, error: { message: 'boom' } }) }) }) }) };
      }
      return from(t);
    };
    const payload = await buildRadarPayload(sb);
    expect(payload.header.totalActive).toBe(100); // 40 + 10 + 25 + 20 + 5
  });

  it('warns when the head count and the group sum disagree, and leaves the payload alone', async () => {
    const { buildRadarPayload } = await import('@/lib/jobs/radarAggregate');
    // The same groups, except Bengaluru reports 35 instead of 40, so the groups sum to 95 while the head count says 100.
    const sb: any = makeSupabase({ groups: GROUPS.map((g) => (g.location === 'Bengaluru, India' ? { ...g, total_count: 35 } : g)) });
    const from = sb.from;
    sb.from = (t: string) => {
      if (t === 'jobs_public') {
        return { select: () => ({ or: () => ({ eq: () => ({ eq: async () => ({ count: 100, error: null }) }) }) }) };
      }
      return from(t);
    };
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    try {
      const payload = await buildRadarPayload(sb);
      const line = warn.mock.calls.map((c) => String(c[0])).find((m) => m.includes('differs from the grouped sum'));
      expect(line, 'the divergence line fired').toBeTruthy();
      expect(line).toContain('delta 5');
      // Diagnostic only: the payload keeps the exact head count and every bucket is unchanged.
      expect(payload.header.totalActive).toBe(100);
      expect(payload.header.totalVerified).toBe(92);
      expect(payload.cities.reduce((n: number, c: any) => n + c.totalCount, 0) + payload.worldwideRemote.totalCount + payload.unlocated.totalCount).toBe(95);
    } finally {
      warn.mockRestore();
    }
  });

  it('throws when the group function fails instead of serving an empty page', async () => {
    const { buildRadarPayload } = await import('@/lib/jobs/radarAggregate');
    const sb: any = makeSupabase({ rpcError: { message: 'function missing' } });
    const from = sb.from;
    sb.from = (t: string) => {
      if (t === 'jobs_public') {
        return { select: () => ({ or: () => ({ eq: () => ({ eq: async () => ({ count: 100, error: null }) }) }) }) };
      }
      return from(t);
    };
    await expect(buildRadarPayload(sb)).rejects.toThrow(/radar_location_groups failed/);
  });
});
