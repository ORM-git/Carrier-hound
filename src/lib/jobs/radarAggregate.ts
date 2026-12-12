import { resolveLocation, TRUSTED_CITIES, COUNTRY_CENTROIDS } from '@/lib/geo/cities';
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";
import { radarCompanyName } from "@/lib/jobs/radarCompanies";

/**
 * The /api/radar aggregate (counts of active jobs per city and country, top company names). Shared by the route and
 * the refresh script. Reads the masked jobs_public view only.
 */
const RADAR_PAGE_SIZE = 1000;
// The corpus grows, so a page size that works today will not always work. A page that hits the database
// statement timeout is retried at half the size, down to this floor, instead of failing the whole refresh.
const RADAR_MIN_PAGE_SIZE = 100;
const RADAR_MAX_PAGE_RETRIES = 4;

function isStatementTimeout(error: any): boolean {
  const code = String(error?.code ?? '');
  const message = String(error?.message ?? '');
  return code === '57014' || /statement timeout|canceling statement/i.test(message);
}

function radarPageQuery(supabase: any, afterId: string | null, size: number) {
  let query = supabase
    .from('jobs_public')
    .select('id, company, title, location, country_code, remote_scope, remote_eligibility, verified')
    .or(VISIBLE_SOURCE_FILTER)
    .eq('is_active', true)
    .eq('status', 'active')
    .order('id', { ascending: true })
    .limit(size);
  if (afterId) query = query.gt('id', afterId);
  return query;
}

/**
 * Read every active, visible job, one bounded page at a time, keyed on id.
 *
 * Pages are cut with `id > last id seen`, never with an offset. An offset page makes the database walk
 * every row it skips: measured on production, a 1,000-row page at offset 600,000 took 25 s and a 100-row
 * page at the same offset took 18 s, both past the 15 s statement timeout, which is how the refresh died.
 * A keyed page is an index scan over the rows it returns and stops there - the same 1,000 rows in 53 ms.
 *
 * No count query: an exact count over the whole view was the other cost this loop carried, and it is not
 * needed to page. The loop ends on a short page, so the row total is the rows actually read, deduped by
 * the caller, which is what the header reports.
 */
async function fetchActiveJobs(supabase: any): Promise<any[]> {
  const jobs: any[] = [];
  let afterId: string | null = null;
  let size = RADAR_PAGE_SIZE;
  let retries = 0;
  for (;;) {
    const page = await radarPageQuery(supabase, afterId, size);
    if (page.error) {
      if (isStatementTimeout(page.error) && size > RADAR_MIN_PAGE_SIZE && retries < RADAR_MAX_PAGE_RETRIES) {
        size = Math.max(RADAR_MIN_PAGE_SIZE, Math.floor(size / 2));
        retries++;
        continue;
      }
      throw new Error(
        `Failed to fetch jobs page after ${afterId ?? 'the first row'} (size ${size}): ${page.error.message || JSON.stringify(page.error)}`
      );
    }
    const rows = page.data || [];
    jobs.push(...rows);
    if (rows.length < size) return jobs;
    afterId = rows[rows.length - 1].id;
    retries = 0;
  }
}

export async function buildRadarPayload(supabase: any): Promise<any> {
    // 1. Latest ingest_run metadata (for the as-of time) and every active job, read in keyed pages
    const [runRes, jobs] = await Promise.all([
      supabase
        .from('ingest_runs')
        .select('finished_at, total_active, total_verified')
        .order('started_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      fetchActiveJobs(supabase),
    ]);
    const latestRun = runRes?.data;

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
        totalActive: distinctJobIds.size,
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

