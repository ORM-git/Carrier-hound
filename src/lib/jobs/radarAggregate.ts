import { resolveLocation, TRUSTED_CITIES, COUNTRY_CENTROIDS } from '@/lib/geo/cities';
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";
import { radarCompanyName } from "@/lib/jobs/radarCompanies";

/**
 * The /api/radar aggregate (counts of active jobs per city and country, top company names). Shared by the route and
 * the refresh script. Reads the masked jobs_public view only.
 */
const RADAR_CHUNK_SIZE = 1000;
const RADAR_BATCH_SIZE = 5;

function radarChunkQuery(supabase: any, i: number, withCount: boolean) {
  const from = i * RADAR_CHUNK_SIZE;
  const to = from + RADAR_CHUNK_SIZE - 1;
  return supabase
    .from('jobs_public')
    .select('id, company, title, location, country_code, remote_scope, remote_eligibility, verified', withCount ? { count: 'exact' } : undefined)
    .or(VISIBLE_SOURCE_FILTER)
    .eq('is_active', true)
    .eq('status', 'active')
    .range(from, to);
}

// The first page also returns the exact total, so there is no separate count round trip.
// The remaining pages then run in parallel batches.
async function fetchJobsChunks(first: any): Promise<{ jobs: any[]; totalActive: number | null }> {
  if (first.error) {
    throw new Error(`Failed to fetch jobs chunk: ${first.error.message || JSON.stringify(first.error)}`);
  }
  const jobs: any[] = [...(first.data || [])];
  const totalActive: number | null = typeof first.count === 'number' ? first.count : null;
  return { jobs, totalActive };
}

async function fetchRemainingChunks(supabase: any, totalActive: number | null, jobs: any[]): Promise<void> {
  const chunkCount = Math.ceil((totalActive || 0) / RADAR_CHUNK_SIZE);
  for (let b = 1; b < chunkCount; b += RADAR_BATCH_SIZE) {
    const end = Math.min(b + RADAR_BATCH_SIZE, chunkCount);
    const batch = [];
    for (let i = b; i < end; i++) batch.push(radarChunkQuery(supabase, i, false));
    const results = await Promise.all(batch);
    for (const r of results) {
      if (r.error) {
        throw new Error(`Failed to fetch jobs chunk: ${r.error.message || JSON.stringify(r.error)}`);
      }
      if (r.data) jobs.push(...r.data);
    }
  }
}

export async function buildRadarPayload(supabase: any): Promise<any> {
    // 1. Latest ingest_run metadata and the first jobs page (which carries the exact total) in parallel
    const [runRes, firstChunk] = await Promise.all([
      supabase
        .from('ingest_runs')
        .select('finished_at, total_active, total_verified')
        // Order by when the run FINISHED, not when it started. A shard that starts first and finishes last is the
        // newest evidence there is, and ordering by started_at let a shorter run that began later and finished
        // sooner win, which walked dataAsOf backwards. A run still in flight has a null finished_at and is not
        // evidence yet, so it sorts last rather than first (DESC would otherwise put it first).
        .order('finished_at', { ascending: false, nullsFirst: false })
        .limit(1)
        .maybeSingle(),
      radarChunkQuery(supabase, 0, true),
    ]);
    const latestRun = runRes?.data;

    // 2. Remaining active-job pages in parallel batches (bypassing the PostgREST 1000 row cap)
    const { jobs, totalActive } = await fetchJobsChunks(firstChunk);
    await fetchRemainingChunks(supabase, totalActive, jobs);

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

