import { resolveLocation, TRUSTED_CITIES, COUNTRY_CENTROIDS } from '@/lib/geo/cities';
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";
import { radarCompanyName } from "@/lib/jobs/radarCompanies";

/**
 * The /api/radar aggregate (counts of active jobs per city and country, top company names). Shared by the route and
 * the refresh script. Reads the masked jobs_public view only.
 */
const RADAR_PAGE_SIZE = 1000;
// Hard stop. A paging bug must not hold the cron job for its full 20-minute limit.
const RADAR_MAX_PAGES = 2000;
const RADAR_JOB_COLUMNS = 'id, company, location, country_code, remote_scope, remote_eligibility, verified';

/**
 * One page of the aggregate read, keyset-paged on the primary key.
 *
 * This used to page with `range(from, to)`, which is OFFSET paging: PostgREST makes the database scan and discard
 * every row before the offset, so the cost grew with the offset and the last pages of a 400k-row jobs_public blew
 * the statement timeout. That is why the scheduled refresh failed on both of its only two runs (#1460: runs
 * 48700053317 and 48587404201, "canceling statement due to statement timeout"). Paging on id makes every page the
 * same cost, and the row count is then the rows actually read rather than a second `count: 'exact'` scan.
 */
function radarPageQuery(supabase: any, afterId: string | null) {
  let query = supabase
    .from('jobs_public')
    .select(RADAR_JOB_COLUMNS)
    .or(VISIBLE_SOURCE_FILTER)
    .eq('is_active', true)
    .eq('status', 'active')
    .order('id', { ascending: true })
    .limit(RADAR_PAGE_SIZE);
  if (afterId) query = query.gt('id', afterId);
  return query;
}

async function fetchAllJobs(supabase: any): Promise<{ jobs: any[]; totalActive: number }> {
  const jobs: any[] = [];
  let afterId: string | null = null;
  for (let page = 0; page < RADAR_MAX_PAGES; page++) {
    const { data, error } = await radarPageQuery(supabase, afterId);
    if (error) {
      throw new Error(`Failed to fetch jobs page after ${afterId ?? 'start'}: ${error.message || JSON.stringify(error)}`);
    }
    const rows: any[] = data || [];
    jobs.push(...rows);
    const lastId = rows.length ? rows[rows.length - 1].id : null;
    if (rows.length < RADAR_PAGE_SIZE || !lastId) break;
    afterId = lastId;
  }
  return { jobs, totalActive: jobs.length };
}

export async function buildRadarPayload(supabase: any): Promise<any> {
    // 1. Latest ingest_run metadata and the first jobs page (which carries the exact total) in parallel
    const [runRes, aggregateRows] = await Promise.all([
      supabase
        .from('ingest_runs')
        .select('finished_at, total_active, total_verified')
        .order('started_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      fetchAllJobs(supabase),
    ]);
    const latestRun = runRes?.data;

    // 2. Every active job, keyset-paged past the PostgREST 1000 row cap (see radarPageQuery)
    const { jobs, totalActive } = aggregateRows;

    const distinctJobIds = new Set<string>();
    const distinctVerifiedIds = new Set<string>();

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

    // Aggregate jobs
    for (const j of jobs) {
      distinctJobIds.add(j.id);
      const isVerified = Boolean(j.verified);
      if (isVerified) distinctVerifiedIds.add(j.id);

      const resolved = resolveLocation(j.location, j.country_code, j.remote_scope, j.remote_eligibility);

      if (resolved.type === 'worldwide_remote') {
        worldwideRemote.totalCount++;
        if (isVerified) worldwideRemote.verifiedCount++;
        { const name = radarCompanyName(j.company); if (name) worldwideRemote.companies.add(name); }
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
          city.totalCount++;
          if (isVerified) city.verifiedCount++;
          { const name = radarCompanyName(j.company); if (name) city.companies.add(name); }
        }
        if (resolved.countryCode && countryMap.has(resolved.countryCode)) {
          const c = countryMap.get(resolved.countryCode)!;
          c.total++;
          if (isVerified) c.verified++;
        }
      } else if (resolved.type === 'country') {
        if (resolved.countryCode && countryMap.has(resolved.countryCode)) {
          const c = countryMap.get(resolved.countryCode)!;
          c.total++;
          if (isVerified) c.verified++;
        }
      } else {
        unlocated.totalCount++;
        if (isVerified) unlocated.verifiedCount++;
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

    const payload = {
      header: {
        totalActive: totalActive || distinctJobIds.size,
        totalVerified: distinctVerifiedIds.size,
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

