import { resolveLocation, TRUSTED_CITIES, COUNTRY_CENTROIDS } from '@/lib/geo/cities';

/**
 * The /api/radar aggregate (counts of active jobs per city and country). Shared by the refresh script and the route.
 *
 * The read is one SQL GROUP BY, not 662 chunked pages. The old read paged jobs_public 1,000 rows at a time against an
 * exact total, overran its 12s budget, and threw the whole result away if one chunk errored. It also had to pull every
 * active row into Node just to count it: 632k rows on 2026-12-11, which took 10.9-25s per rebuild.
 *
 * public.radar_location_groups() returns the distinct (country_code, location, remote_scope, remote_eligibility) groups
 * with their total and verified counts as a single jsonb value, so the transfer is ~95k small groups instead of 632k
 * wide rows and PostgREST's 1,000-row cap cannot truncate it. City resolution stays here, in TypeScript, because the
 * city list is application data (src/lib/geo/cities), not database data.
 *
 * Employer names are not part of this payload. jobs_public masks the company column, and reading the unmasked table to
 * fill a public aggregate is a disclosure decision that was ruled out, so topCompanies is always empty.
 */

export interface RadarGroup {
  country_code: string | null;
  location: string | null;
  remote_scope: string | null;
  remote_eligibility: string | null;
  total_count: number;
  verified_count: number;
}

/** One RPC, one jsonb value. Throws rather than returning a partial aggregate. */
export async function fetchRadarGroups(supabase: any): Promise<RadarGroup[]> {
  const { data, error } = await supabase.rpc('radar_location_groups');
  if (error) {
    throw new Error(`Failed to fetch radar location groups: ${error.message || JSON.stringify(error)}`);
  }
  if (!Array.isArray(data)) {
    throw new Error('Failed to fetch radar location groups: expected a jsonb array');
  }
  return data as RadarGroup[];
}

export interface RadarBuildOptions {
  /** When the data was read. Stored with the snapshot so a reader sees its real age. */
  capturedAt?: Date;
  /** Latest ingest run's finished_at, used for header.dataAsOf. */
  dataAsOf?: string | null;
}

/**
 * Pure: groups in, payload out. No I/O, so the aggregation can be tested against synthetic groups.
 * Totals are summed from the same groups that produce the city and country counts, so the header cannot disagree
 * with the body.
 */
export function buildRadarPayloadFromGroups(groups: RadarGroup[], opts: RadarBuildOptions = {}): any {
  interface CityAggregate {
    id: string;
    name: string;
    countryCode: string;
    region: string;
    coordinates: [number, number];
    totalCount: number;
    verifiedCount: number;
  }

  const cityMap = new Map<string, CityAggregate>();

  // Pre-populate trusted cities so all major hubs exist even if 0 jobs
  for (const c of TRUSTED_CITIES) {
    cityMap.set(c.id, {
      id: c.id,
      name: c.name,
      countryCode: c.countryCode,
      region: c.region,
      coordinates: c.coordinates,
      totalCount: 0,
      verifiedCount: 0,
    });
  }

  const countryMap = new Map<string, { total: number; verified: number; name: string; coordinates: [number, number] }>();
  for (const [code, meta] of Object.entries(COUNTRY_CENTROIDS)) {
    countryMap.set(code, {
      total: 0,
      verified: 0,
      name: meta.name,
      coordinates: meta.coordinates,
    });
  }

  const worldwideRemote = { id: 'worldwide-remote', name: 'Worldwide Remote', totalCount: 0, verifiedCount: 0 };
  const unlocated = { id: 'unlocated', name: 'Unlocated', totalCount: 0, verifiedCount: 0 };

  let totalActive = 0;
  let totalVerified = 0;

  for (const g of groups) {
    const total = Number(g.total_count) || 0;
    const verified = Number(g.verified_count) || 0;
    if (total <= 0) continue;
    totalActive += total;
    totalVerified += verified;

    const resolved = resolveLocation(g.location ?? null, g.country_code ?? null, g.remote_scope ?? null, g.remote_eligibility ?? null);

    if (resolved.type === 'worldwide_remote') {
      worldwideRemote.totalCount += total;
      worldwideRemote.verifiedCount += verified;
    } else if (resolved.type === 'city') {
      let city = cityMap.get(resolved.id);
      if (!city && resolved.coordinates) {
        city = {
          id: resolved.id,
          name: resolved.name,
          countryCode: resolved.countryCode || 'US',
          region: resolved.region,
          coordinates: resolved.coordinates,
          totalCount: 0,
          verifiedCount: 0,
        };
        cityMap.set(resolved.id, city);
      }
      if (city) {
        city.totalCount += total;
        city.verifiedCount += verified;
      }
      if (resolved.countryCode && countryMap.has(resolved.countryCode)) {
        const c = countryMap.get(resolved.countryCode)!;
        c.total += total;
        c.verified += verified;
      }
    } else if (resolved.type === 'country') {
      if (resolved.countryCode && countryMap.has(resolved.countryCode)) {
        const c = countryMap.get(resolved.countryCode)!;
        c.total += total;
        c.verified += verified;
      }
    } else {
      unlocated.totalCount += total;
      unlocated.verifiedCount += verified;
    }
  }

  const formattedCities = Array.from(cityMap.values())
    .filter((c) => c.totalCount > 0)
    .map((c) => ({
      id: c.id,
      name: c.name,
      countryCode: c.countryCode,
      region: c.region,
      coordinates: c.coordinates,
      totalCount: c.totalCount,
      verifiedCount: c.verifiedCount,
      // Masked in jobs_public and never sourced from the unmasked table. See the file header.
      topCompanies: [] as string[],
    }))
    .sort((a, b) => b.totalCount - a.totalCount);

  const formattedCountries: Record<string, { total: number; verified: number; name: string; coordinates: [number, number] }> = {};
  countryMap.forEach((val, code) => {
    if (val.total > 0) formattedCountries[code] = val;
  });

  return {
    header: {
      totalActive,
      totalVerified,
      dataAsOf: opts.dataAsOf || (opts.capturedAt ?? new Date()).toISOString(),
      capturedAt: (opts.capturedAt ?? new Date()).toISOString(),
    },
    cities: formattedCities,
    countries: formattedCountries,
    worldwideRemote: { ...worldwideRemote, topCompanies: [] as string[] },
    unlocated,
  };
}

/** Reads the latest ingest run metadata and the one grouped query, then builds the payload. */
export async function buildRadarPayload(supabase: any, opts: { capturedAt?: Date } = {}): Promise<any> {
  // Captured before the read: a run that takes 25 seconds must report 25 seconds of age, not zero.
  const capturedAt = opts.capturedAt ?? new Date();
  const [runRes, groups] = await Promise.all([
    supabase
      .from('ingest_runs')
      .select('finished_at, total_active, total_verified')
      .order('started_at', { ascending: false })
      .limit(1)
      .maybeSingle(),
    fetchRadarGroups(supabase),
  ]);
  return buildRadarPayloadFromGroups(groups, {
    capturedAt,
    dataAsOf: runRes?.data?.finished_at || null,
  });
}
