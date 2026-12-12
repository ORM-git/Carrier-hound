import { describe, it, expect, vi } from 'vitest';

// The counting half of the Radar payload moved from a 632-page row walk to one SQL group-by
// (public.radar_location_groups(), created outside the repo), and topCompanies is filled by a bounded second pass over the
// biggest buckets. These tests pin the things that must not move with the plumbing: the payload shape, the header's
// definitions, that every grouped row lands in exactly one bucket, and that the page still gets company names.

const GROUPS = [
  { country_code: 'IN', location: 'Bengaluru, India', remote_scope: 'onsite', remote_eligibility: 'onsite', total_count: 40, verified_count: 38 },
  { country_code: 'IN', location: 'Mumbai, India', remote_scope: 'onsite', remote_eligibility: 'onsite', total_count: 10, verified_count: 10 },
  { country_code: 'US', location: 'San Francisco, CA', remote_scope: 'onsite', remote_eligibility: 'onsite', total_count: 25, verified_count: 24 },
  { country_code: null, location: null, remote_scope: 'remote', remote_eligibility: 'worldwide', total_count: 20, verified_count: 20 },
  { country_code: null, location: null, remote_scope: null, remote_eligibility: null, total_count: 5, verified_count: 0 },
];

// What the second pass returns for each bucket. The point of the test is that these names reach the payload, not how the
// query is shaped.
const COMPANIES_BY_LOCATION: Record<string, string[]> = {
  'Bengaluru, India': ['Acme', 'Acme', 'Globex'],
  'Mumbai, India': ['Initech'],
  'San Francisco, CA': ['Hooli'],
};

function makeSupabase(opts: { groups?: any[]; count?: number | null; countError?: any; rpcError?: any; companyError?: any } = {}) {
  const groups = opts.groups ?? GROUPS;
  const count = opts.count === undefined ? 100 : opts.count;
  const companyQueries: any[] = [];

  const client: any = {
    __companyQueries: companyQueries,
    rpc: vi.fn(async (name: string) => {
      if (name !== 'radar_location_groups') throw new Error(`unexpected rpc ${name}`);
      if (opts.rpcError) return { data: null, error: opts.rpcError };
      return { data: groups, error: null };
    }),
    from: (table: string) => {
      if (table === 'ingest_runs') {
        const b: any = {
          select: () => b,
          order: () => b,
          limit: () => b,
          maybeSingle: async () => ({ data: { finished_at: '2026-12-12T01:46:17Z', total_active: 631875, total_verified: 624039 }, error: null }),
        };
        return b;
      }
      if (table !== 'jobs_public') throw new Error(`unexpected table ${table}`);
      // One builder serves both shapes: the head-only count and the company query.
      let isCount = false;
      let companyOrders: any[] = [];
      let locations: string[] | null = null;
      let worldwide = false;
      const finish = async () => {
        if (isCount) return opts.countError ? { count: null, error: opts.countError } : { count, error: null };
        companyQueries.push({ locations, worldwide, orders: companyOrders });
        if (opts.companyError) return { data: null, error: opts.companyError };
        // One sample query now: company + location for each row.
        const rows: any[] = Object.entries(COMPANIES_BY_LOCATION).flatMap(([location, names]) =>
          names.map((company) => ({ company, location, country_code: location.includes('India') ? 'IN' : 'US', remote_scope: null as string | null, remote_eligibility: null as string | null })),
        );
        for (const company of ['RemoteCo', 'RemoteCo', 'FarCo']) {
          rows.push({ company, location: null, country_code: null, remote_scope: 'remote', remote_eligibility: 'worldwide' });
        }
        return { data: rows, error: null };
      };
      const orders: any[] = [];
      const b: any = {
        select: (_fields: string, o?: any) => { if (o?.head) isCount = true; return b; },
        order: (field: string, opts?: any) => { orders.push({ field, opts }); companyOrders = orders; return b; },
        or: () => b,
        eq: (field: string, value: any) => { if (field === 'remote_eligibility' && value === 'worldwide') worldwide = true; return b; },
        in: (field: string, values: string[]) => { if (field === 'location') locations = values; return b; },
        limit: () => finish(),
        then: (resolve: any, reject: any) => finish().then(resolve, reject),
      };
      return b;
    },
  };
  return client;
}

describe('buildRadarPayload', () => {
  it('keeps the payload shape and header definitions', async () => {
    const { buildRadarPayload } = await import('@/lib/jobs/radarAggregate');
    const payload = await buildRadarPayload(makeSupabase());
    expect(Object.keys(payload).sort()).toEqual(['cities', 'countries', 'header', 'unlocated', 'worldwideRemote']);
    expect(Object.keys(payload.header).sort()).toEqual(['dataAsOf', 'totalActive', 'totalVerified']);
    expect(payload.header.totalActive).toBe(100);
    expect(payload.header.totalVerified).toBe(92); // 38 + 10 + 24 + 20 + 0
    expect(payload.header.dataAsOf).toBe('2026-12-12T01:46:17Z');
  });

  it('still gives the page company names for the biggest buckets', async () => {
    const { buildRadarPayload } = await import('@/lib/jobs/radarAggregate');
    const client = makeSupabase();
    const payload = await buildRadarPayload(client);
    const bangalore = payload.cities.find((c: any) => c.totalCount === 40);
    expect(bangalore).toBeTruthy();
    // The hover panel renders this block only when the array is non-empty, and the city subtitle shows two names.
    expect(bangalore.topCompanies.length).toBeGreaterThan(0);
    expect(bangalore.topCompanies).toContain('Acme');
    expect(payload.worldwideRemote.topCompanies).toContain('RemoteCo');
    // The sample must be deterministic: newest first with id as the tiebreak, or the names under a city change between
    // builds for no reason and the page looks unstable.
    const sample = client.__companyQueries[0];
    expect(sample.orders.map((o: any) => o.field)).toEqual(['posted_at', 'id']);
    expect(sample.orders[0].opts).toMatchObject({ ascending: false, nullsFirst: false });
  });

  it('places every grouped row in exactly one bucket', async () => {
    const { buildRadarPayload } = await import('@/lib/jobs/radarAggregate');
    const payload = await buildRadarPayload(makeSupabase());
    const cityTotal = payload.cities.reduce((n: number, c: any) => n + c.totalCount, 0);
    expect(cityTotal + payload.worldwideRemote.totalCount + payload.unlocated.totalCount).toBe(100);
    expect(payload.worldwideRemote.totalCount).toBe(20);
    expect(payload.unlocated.totalCount).toBe(5);
  });

  it('fails the build when the active count cannot be read, instead of caching a payload the route would refuse', async () => {
    const { buildRadarPayload } = await import('@/lib/jobs/radarAggregate');
    await expect(buildRadarPayload(makeSupabase({ countError: { message: 'boom' } }))).rejects.toThrow(/radar active count failed/);
  });

  it('fails the build when the company sample cannot be read', async () => {
    const { buildRadarPayload } = await import('@/lib/jobs/radarAggregate');
    await expect(buildRadarPayload(makeSupabase({ companyError: { message: 'boom' } }))).rejects.toThrow(/radar company sample failed/);
  });

  it('throws when the group function fails instead of serving an empty page', async () => {
    const { buildRadarPayload } = await import('@/lib/jobs/radarAggregate');
    await expect(buildRadarPayload(makeSupabase({ rpcError: { message: 'function missing' } }))).rejects.toThrow(/radar_location_groups failed/);
  });
});
