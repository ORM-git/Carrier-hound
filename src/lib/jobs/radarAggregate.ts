import { resolveLocation, TRUSTED_CITIES, COUNTRY_CENTROIDS } from '@/lib/geo/cities';
import { VISIBLE_SOURCE_FILTER } from "@/lib/jobs/sourcePolicy";
import { radarCompanyName } from "@/lib/jobs/radarCompanies";

/**
 * The /api/radar aggregate (counts of active jobs per city and country, top company names). Shared by the route and
 * the refresh script. Reads the masked jobs_public view only.
 *
 * The read is a time-window cursor, not OFFSET paging. jobs_public filters on
 * `is_active = true OR status = 'active'`, an OR no single index satisfies, so an OFFSET page makes Postgres scan the
 * table from the start and discard `offset` rows: measured 0.80s at offset 0 against 9.75s at offset 640,000, five
 * pages in flight, until the authenticator role's 15s statement_timeout killed the rebuild. A created_at window is
 * index-bounded instead, and inside a window the page cursor is the primary key, so no statement grows with depth.
 */
const RADAR_PAGE_SIZE = 1000;
const RADAR_WINDOW_MS = 6 * 60 * 60 * 1000;
/**
 * Windows read in parallel. Three, not five: measured against production at five in flight a page averaged 3.3s but
 * contention pushed individual pages past the authenticator role's 15s statement_timeout, and the rebuild died on
 * 2026-12-10T15:16Z..21:16Z with "canceling statement due to statement timeout". Three keeps headroom under the same
 * ceiling at a lower throughput. Once jobs.created_at is indexed each page reads ~1000 index entries instead of the
 * whole table and this can go back up.
 */
const RADAR_WINDOW_BATCH_SIZE = 3;
/** Hard stops: a rebuild that would need more than this is broken, and must fail loudly rather than truncate. */
const RADAR_MAX_WINDOWS = 4000;
const RADAR_MAX_PAGES = 20000;
const RADAR_FIELDS = 'id, company, title, location, country_code, remote_scope, remote_eligibility, verified';

function radarPageQuery(supabase: any, window: { from: string; to: string }, afterId: string | null) {
  let q = supabase
    .from('jobs_public')
    .select(RADAR_FIELDS)
    .or(VISIBLE_SOURCE_FILTER)
    .eq('is_active', true)
    .eq('status', 'active')
    .gte('created_at', window.from)
    .lt('created_at', window.to)
    .order('id', { ascending: true })
    .limit(RADAR_PAGE_SIZE);
  if (afterId) q = q.gt('id', afterId);
  return q;
}

/**
 * Where the oldest visible active row starts, found by probing backwards a month at a time.
 *
 * A single `ORDER BY created_at LIMIT 1` over the whole table is not cheap here: two of them in parallel took the
 * statement timeout during this work, because the view's OR filter means the planner cannot walk the created_at index
 * to the first row. A bounded month window is index-bounded instead (~0.5s each), and three empty months in a row is
 * the end of the data. The 60-month cap is a hard stop, not an assumption: if it is reached the oldest window is used
 * and the caller's row count still comes from what was read.
 */
const RADAR_PROBE_MS = 30 * 24 * 60 * 60 * 1000;
const RADAR_PROBE_LIMIT = 60;
const RADAR_PROBE_EMPTY_STOP = 3;

export async function radarOldestCreatedAtMs(supabase: any, nowMs: number): Promise<number> {
  let oldest = nowMs;
  let emptyRun = 0;
  for (let i = 0; i < RADAR_PROBE_LIMIT; i++) {
    const to = nowMs - i * RADAR_PROBE_MS;
    const from = to - RADAR_PROBE_MS;
    const { data, error } = await supabase
      .from('jobs_public')
      .select('id')
      .or(VISIBLE_SOURCE_FILTER)
      .eq('is_active', true)
      .eq('status', 'active')
      .gte('created_at', new Date(from).toISOString())
      .lt('created_at', new Date(to).toISOString())
      .limit(1);
    if (error) {
      throw new Error(`Failed to probe radar time range: ${error.message || JSON.stringify(error)}`);
    }
    if ((data?.length ?? 0) > 0) {
      oldest = from;
      emptyRun = 0;
    } else {
      emptyRun += 1;
      if (emptyRun >= RADAR_PROBE_EMPTY_STOP) return oldest;
    }
  }
  return oldest;
}

/** Windows are half-open [from, to) so a row belongs to exactly one of them. */
export function radarWindows(fromMs: number, toMs: number, windowMs = RADAR_WINDOW_MS): { from: string; to: string }[] {
  const windows: { from: string; to: string }[] = [];
  for (let start = fromMs; start < toMs; start += windowMs) {
    windows.push({ from: new Date(start).toISOString(), to: new Date(Math.min(start + windowMs, toMs)).toISOString() });
  }
  return windows;
}

/** Drains one window: pages by primary key until a page comes back short. */
export async function fetchWindow(supabase: any, window: { from: string; to: string }, jobs: any[]): Promise<number> {
  let pages = 0;
  let afterId: string | null = null;
  for (;;) {
    const { data, error } = await radarPageQuery(supabase, window, afterId);
    if (error) {
      throw new Error(`Failed to fetch jobs window ${window.from}..${window.to}: ${error.message || JSON.stringify(error)}`);
    }
    const rows = data || [];
    jobs.push(...rows);
    pages += 1;
    if (rows.length < RADAR_PAGE_SIZE) return pages;
    afterId = rows[rows.length - 1].id;
    if (!afterId) throw new Error(`Failed to page jobs window ${window.from}..${window.to}: a full page had no id to continue from`);
    if (pages >= RADAR_MAX_PAGES) throw new Error(`Radar rebuild exceeded ${RADAR_MAX_PAGES} pages in one window; refusing to return a partial aggregate`);
  }
}

/**
 * Every visible active job, each exactly once. `totalActive` is the number of distinct rows read: the old exact count
 * cost 3.39s on its own and produced a number this read already knows.
 */
export async function fetchAllActiveJobs(
  supabase: any,
  opts: { nowMs?: number; windowMs?: number } = {}
): Promise<{ jobs: any[]; totalActive: number | null }> {
  const nowMs = opts.nowMs ?? Date.now();
  const from = await radarOldestCreatedAtMs(supabase, nowMs);
  const to = nowMs + 24 * 60 * 60 * 1000;
  const windows = radarWindows(from, to, opts.windowMs ?? RADAR_WINDOW_MS);
  if (windows.length > RADAR_MAX_WINDOWS) {
    throw new Error(`Radar rebuild would need ${windows.length} windows; refusing to read a partial aggregate`);
  }
  const jobs: any[] = [];
  let pages = 0;
  for (let b = 0; b < windows.length; b += RADAR_WINDOW_BATCH_SIZE) {
    const batch = windows.slice(b, b + RADAR_WINDOW_BATCH_SIZE);
    const counts = await Promise.all(batch.map((w) => fetchWindow(supabase, w, jobs)));
    pages += counts.reduce((a, c) => a + c, 0);
    if (pages > RADAR_MAX_PAGES) throw new Error(`Radar rebuild exceeded ${RADAR_MAX_PAGES} pages; refusing to return a partial aggregate`);
  }
  // The header total is the number of distinct jobs aggregated, so it cannot disagree with the city counts.
  return { jobs, totalActive: null };
}

export async function buildRadarPayload(supabase: any): Promise<any> {
    // 1. Latest ingest_run metadata for dataAsOf, and every active job read through the window cursor.
    const [runRes, active] = await Promise.all([
      supabase
        .from('ingest_runs')
        .select('finished_at, total_active, total_verified')
        .order('started_at', { ascending: false })
        .limit(1)
        .maybeSingle(),
      fetchAllActiveJobs(supabase),
    ]);
    const latestRun = runRes?.data;
    const { jobs, totalActive } = active;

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

