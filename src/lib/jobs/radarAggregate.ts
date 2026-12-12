import { resolveLocation, TRUSTED_CITIES, COUNTRY_CENTROIDS } from '@/lib/geo/cities';
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";

/**
 * The /api/radar aggregate (counts of active jobs per city and country). Shared by the route and the refresh script.
 * Counting is done in SQL by radar_location_groups(); the exact active total comes from a head count on the masked
 * jobs_public view with the visible-source filter, so the header keeps its old definition.
 */
export interface RadarLocationGroup {
  country_code: string | null;
  location: string | null;
  remote_scope: string | null;
  remote_eligibility: string | null;
  total_count: number;
  verified_count: number;
}

/**
 * The counting half of the payload, done in SQL. radar_location_groups() (public schema, created outside this repo)
 * groups the visible active set by country_code, location, remote scope and eligibility and returns total_count and
 * verified_count per group. That is the same partition the old per-row loop walked, so the buckets come out identical,
 * but the payload no longer pulls every active row across the wire to count them (was 631,875 rows in 632 pages,
 * ~313s of a 5m13s rebuild).
 *
 * It does not carry company names, so topCompanies is empty: the function has no company dimension and inventing one
 * would mean a second full scan. The old payload's topCompanies was empty in practice; if it ever needs to be real,
 * the function gains a company aggregate, not this loop.
 */
async function fetchLocationGroups(supabase: any): Promise<RadarLocationGroup[]> {
  const { data, error } = await supabase.rpc('radar_location_groups');
  if (error) throw new Error(`radar_location_groups failed: ${error.message || JSON.stringify(error)}`);
  return Array.isArray(data) ? (data as RadarLocationGroup[]) : [];
}

// The exact active total, head-only so no rows come back. Falls back to the sum of the groups when the count is absent.
async function fetchActiveTotal(supabase: any): Promise<number | null> {
  const { count, error } = await supabase
    .from('jobs_public')
    .select('id', { count: 'exact', head: true })
    .or(VISIBLE_SOURCE_FILTER)
    .eq('is_active', true)
    .eq('status', 'active');
  if (error) return null;
  return typeof count === 'number' ? count : null;
}

export async function buildRadarPayload(supabase: any): Promise<any> {
    // 1. Latest ingest_run metadata, the exact active total, and the grouped counts, all in parallel.
    const [runRes, activeTotal, groups] = await Promise.all([
      supabase
        .from('ingest_runs')
        .select('finished_at, total_active, total_verified')
        .order('started_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      fetchActiveTotal(supabase),
      fetchLocationGroups(supabase),
    ]);
    const latestRun = runRes?.data;

    let groupTotal = 0;
    let groupVerified = 0;

    // Buckets
    interface CityAggregate {
      id: string;
      name: string;
      countryCode: string;
      region: string;
      coordinates: [number, number];
      totalCount: number;
      verifiedCount: number;
      companies: Set<string>;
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
        companies: new Set(),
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

    const worldwideRemote = {
      id: 'worldwide-remote',
      name: 'Worldwide Remote',
      totalCount: 0,
      verifiedCount: 0,
      companies: new Set<string>(),
    };

    const unlocated = {
      id: 'unlocated',
      name: 'Unlocated',
      totalCount: 0,
      verifiedCount: 0,
    };

    // Aggregate groups. Each group carries its own counts, so this loop runs once per distinct
    // (country, location, remote scope, eligibility) rather than once per job.
    for (const g of groups) {
      const total = Number(g.total_count) || 0;
      const verified = Number(g.verified_count) || 0;
      if (total <= 0) continue;
      groupTotal += total;
      groupVerified += verified;

      const resolved = resolveLocation(g.location, g.country_code, g.remote_scope, g.remote_eligibility);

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
            companies: new Set(),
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

    // Format cities list (filter out cities with 0 jobs or keep active ones)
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
        topCompanies: Array.from(c.companies).slice(0, 5),
      }))
      .sort((a, b) => b.totalCount - a.totalCount);

    const formattedCountries: Record<string, { total: number; verified: number; name: string; coordinates: [number, number] }> = {};
    countryMap.forEach((val, code) => {
      if (val.total > 0) {
        formattedCountries[code] = val;
      }
    });

    // Diagnostic only: the head count and the grouped sum are two independent reads of the same visible active set, so
    // a difference means radar_location_groups() filters differently from the head count (a source filter, or status).
    // It never changes the payload and never throws - a monitoring line that can fail a page is worse than the
    // disagreement it is watching for.
    if (activeTotal !== null && activeTotal !== groupTotal) {
      console.warn(
        `radar: header totalActive ${activeTotal} differs from the grouped sum ${groupTotal} ` +
          `(delta ${activeTotal - groupTotal}); the SQL function and the head count disagree on the visible active set`,
      );
    }

    const payload = {
      header: {
        // Same definition as before: the exact count of visible active rows. The group sum is the fallback only
        // when the count query fails, so a failed count never silently reports zero.
        totalActive: activeTotal ?? groupTotal,
        totalVerified: groupVerified,
        dataAsOf: latestRun?.finished_at || new Date().toISOString(),
      },
      cities: formattedCities,
      countries: formattedCountries,
      worldwideRemote: {
        id: worldwideRemote.id,
        name: worldwideRemote.name,
        totalCount: worldwideRemote.totalCount,
        verifiedCount: worldwideRemote.verifiedCount,
        topCompanies: Array.from(worldwideRemote.companies).slice(0, 5),
      },
      unlocated,
    };

    return payload;
}
