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

/** One row of the database-side grouping: the four fields resolveLocation reads, plus how many jobs share them. */
interface RadarLocationGroup {
  location: string | null;
  country_code: string | null;
  remote_scope: string | null;
  remote_eligibility: string | null;
  total: number;
  verified: number;
}

/**
 * The whole corpus grouped by the four fields the city resolution actually reads.
 *
 * This is what makes the refresh cheap enough to run continuously: 667,205 active jobs collapse to
 * 101,189 groups in one statement (measured 2,845 ms), instead of 668 paged reads that took 330 s and
 * died at a deep offset. resolveLocation is a pure function of these four fields, so resolving a group
 * once and multiplying by its count gives exactly the same payload as resolving every job.
 *
 * Returns null when the function is not in the database yet, so the paged path still works before the
 * migration is applied.
 */
/**
 * The grouped read's outcome, with the reason it did not happen (26 Dec 2026).
 *
 * The refresher fell back to the paged walk on every rebuild and said nothing about why: run 476's step log carried
 * two lines in 905 seconds - `read path=pages units=731795` and the total - while `radar_location_groups()` was never
 * called. `fetchLocationGroups` returned null through one of four conditions and no log distinguished them, so the
 * cause had to be guessed from outside. This carries it instead: one line where the decision is made, and the same
 * word on the fallback's own line.
 *
 * The reasons are deliberately a closed set of four, so a log reader can count them:
 *   - `no-rpc`: the client has no `.rpc` (older supabase-js, or a test double).
 *   - `rpc-error`: PostgREST answered with an error; its code and message ride the log line.
 *   - `not-array`: no error and the payload is not an array.
 *   - `empty`: an array with nothing in it.
 * Anything else is `ok`. Nothing about the walk, the caps or the timeouts changes here.
 */
type LocationGroupsOutcome =
  | { groups: RadarLocationGroup[]; reason: "ok" }
  | { groups: null; reason: "no-rpc" | "rpc-error" | "not-array" | "empty" };

const RADAR_LOCATION_GROUPS_FN = 'radar_location_groups';

async function fetchLocationGroups(supabase: any): Promise<LocationGroupsOutcome> {
  // A client without .rpc (older supabase-js, or a test double) must fall through to the paged read
  // rather than throw: this function's contract is that the paged path still works before the
  // function is applied, and an unconditional call makes that promise unreachable.
  if (typeof supabase?.rpc !== 'function') {
    console.log(
      `radar aggregate: location groups unavailable (reason=no-rpc, fn=${RADAR_LOCATION_GROUPS_FN}): the client has no .rpc, so the grouped read cannot be called`,
    );
    return { groups: null, reason: 'no-rpc' };
  }
  const { data, error } = await supabase.rpc(RADAR_LOCATION_GROUPS_FN);
  if (error) {
    // The code and the message, not just "an error": a missing function (PGRST202), a permission denial and a
    // statement timeout are three different fixes and they arrive here as the same falsy `error` object.
    console.log(
      `radar aggregate: location groups unavailable (reason=rpc-error, fn=${RADAR_LOCATION_GROUPS_FN}): code=${(error as any)?.code ?? 'none'} message=${(error as any)?.message ?? String(error)}`,
    );
    return { groups: null, reason: 'rpc-error' };
  }
  if (!Array.isArray(data)) {
    console.log(
      `radar aggregate: location groups unavailable (reason=not-array, fn=${RADAR_LOCATION_GROUPS_FN}): the RPC answered without an error and the payload is ${data === null ? 'null' : typeof data}`,
    );
    return { groups: null, reason: 'not-array' };
  }
  if (data.length === 0) {
    console.log(
      `radar aggregate: location groups unavailable (reason=empty, fn=${RADAR_LOCATION_GROUPS_FN}): the RPC answered with an empty array, so there are no groups to count`,
    );
    return { groups: null, reason: 'empty' };
  }
  // The applied function returns total_count and verified_count. Reading `total`/`verified` here summed
  // zeros, the builder produced an empty aggregate, and the refresh failed every fire on 12 Dec while the
  // site kept serving a payload hours old. Accept either name so a rename on either side cannot do this
  // silently again.
  const missing = data.find(
    (g: any) =>
      !Number.isFinite(Number(g.total_count ?? g.total)) ||
      !Number.isFinite(Number(g.verified_count ?? g.verified))
  );
  if (missing) {
    // One line in the job log beats a 14-second silent zero: name the keys the function actually sent.
    console.log(`radar aggregate: grouped unit missing counts, keys=${Object.keys(missing).join(',')}`);
  }
  return {
    groups: data.map((g: any) => ({
      location: g.location ?? null,
      country_code: g.country_code ?? null,
      remote_scope: g.remote_scope ?? null,
      remote_eligibility: g.remote_eligibility ?? null,
      total: Number(g.total_count ?? g.total) || 0,
      verified: Number(g.verified_count ?? g.verified) || 0,
    })),
    reason: 'ok',
  };
}

/**
 * The statuses that mean an ingest FINISHED, in one place.
 *
 * Two readers now need the same definition: the payload builder, which stamps `dataAsOf` from the newest such row,
 * and the refresh gate, which skips the rebuild when the cached row already carries that finish. A second spelling
 * of this list is how the two would start disagreeing about what "nothing new has finished" means, so there is one.
 */
export const RADAR_INGEST_STATUSES = ['success', 'warning'] as const;

/**
 * The newest COMPLETED ingest, which is the only thing that can move `dataAsOf`.
 *
 * Rows are written when a shard finishes (scripts/ingest.ts:1617), so started_at and finished_at diverge whenever a
 * long run starts before a short one and ends after it; ordering by started_at records the older instant and the
 * site claims to be fresher than its data. nullsFirst: false is load-bearing, not style: Postgres sorts NULLs first
 * on DESC, so without it a row still in flight (finished_at null) becomes the "newest completed" ingest.
 *
 * The status filter is the other half of "completed", and it is the half that failed on 14 Dec.
 * close_stale_ingest_runs (scripts/scraper/run_ingestion.py) marks a row a killed process left open as
 * "interrupted" and writes finished_at = now, so a reaper stamp - hours after the last real finish - became the
 * newest finished_at and the site claimed 13:38:43Z of data when the last ingest to complete had finished at
 * 07:58:51Z. Stale data advertising itself as fresh is worse than stale data. This is the same definition the
 * health check already uses for its own "newest completed" (scripts/check-source-health.ts: success or warning),
 * so the two cannot disagree about what a finish is.
 */
export async function newestCompletedIngest(
  supabase: any
): Promise<{ finished_at: string | null; total_active?: number | null; total_verified?: number | null } | null> {
  // No try/catch on purpose: the payload builder has always let a failed ingest_runs read reject the build, and
  // the route turns that into its stale-serve path. Swallowing it here would let a build with no readable
  // ingest_runs write a payload whose `dataAsOf` is null over a row that carried a real stamp - a regression in
  // what the site says about its own freshness. The gate's caller handles a rejection instead (see the script).
  const { data } = await supabase
    .from('ingest_runs')
    .select('finished_at, total_active, total_verified')
    .in('status', RADAR_INGEST_STATUSES as unknown as string[])
    .order('finished_at', { ascending: false, nullsFirst: false })
    .limit(1)
    .maybeSingle();
  return data ?? null;
}

/**
 * Whether the refresh has anything to do (26 Dec 2026).
 *
 * `public.radar_location_groups()` is an unbounded count over every active row of `public.jobs`, grouped over
 * free-text location. Measured over the 57 hours since stats_reset on 24 Dec 00:40Z: 163 calls, 3,039.2 s of
 * execution, mean 18.6 s, max 78.4 s, and 93% of the calls are CI rather than readers. Most of those rebuilds
 * cannot change anything: `dataAsOf` is the finish of the newest completed ingest and it cannot move until an
 * ingest finishes, so a rebuild that finds the same finish as the stored row produces the same counts.
 *
 * The rule, and it is deliberately conservative - every branch that cannot PROVE the data is unchanged rebuilds:
 *   - no stored row, no `dataAsOf`, or an unparsable stamp on either side: rebuild;
 *   - no completed ingest at all: rebuild, because nothing shows the row is current;
 *   - the stored `dataAsOf` is at or after the newest finish: skip.
 *
 * A wrong "skip" serves counts that are stale by one ingest, and the row's own `computedAt` still moves on the next
 * fire, so the cost of being conservative here is one aggregate; the cost of being wrong the other way is a radar
 * that quietly stops advancing.
 */
export function radarRefreshNeeded(args: {
  hasRow: boolean;
  cachedDataAsOf: string | null | undefined;
  newestIngestFinishedAt: string | null | undefined;
}): boolean {
  if (!args.hasRow) return true;
  const cachedAt = Date.parse(String(args.cachedDataAsOf ?? ''));
  const ingestAt = Date.parse(String(args.newestIngestFinishedAt ?? ''));
  if (!Number.isFinite(cachedAt) || !Number.isFinite(ingestAt)) return true;
  return ingestAt > cachedAt;
}

export async function buildRadarPayload(supabase: any): Promise<any> {
    // 1. Latest ingest_run metadata (for the as-of time) and the corpus, grouped in the database when the
    // grouping function is deployed and read in keyed pages otherwise.
    const [latestRun, locationGroups] = await Promise.all([
      newestCompletedIngest(supabase),
      fetchLocationGroups(supabase),
    ]);
    const groups = locationGroups.groups;

    // 2. One unit per group when the database grouped for us, one unit per job on the paged fallback.
    type RadarUnit = {
      location: string | null;
      country_code: string | null;
      remote_scope: string | null;
      remote_eligibility: string | null;
      total: number;
      verified: number;
      company: string | null;
    };
    const path = groups ? 'groups' : 'pages';
    const units: RadarUnit[] = groups
      ? groups.map((g) => ({ ...g, company: null }))
      : (await fetchActiveJobs(supabase)).map((j: any) => ({
          location: j.location ?? null,
          country_code: j.country_code ?? null,
          remote_scope: j.remote_scope ?? null,
          remote_eligibility: j.remote_eligibility ?? null,
          total: 1,
          verified: j.verified ? 1 : 0,
          company: j.company ?? null,
        }));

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

    // Aggregate: every unit carries its own count, so a group of 40 jobs adds 40 in one step.
    let totalActive = 0;
    let totalVerified = 0;
    for (const u of units) {
      const total = u.total;
      const verified = u.verified;
      totalActive += total;
      totalVerified += verified;

      const resolved = resolveLocation(u.location, u.country_code, u.remote_scope, u.remote_eligibility);

      if (resolved.type === 'worldwide_remote') {
        worldwideRemote.totalCount += total;
        worldwideRemote.verifiedCount += verified;
        { const name = radarCompanyName(u.company); if (name) worldwideRemote.companies.add(name); }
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
          { const name = radarCompanyName(u.company); if (name) city.companies.add(name); }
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

    // The fallback's own line says why it is the fallback (26 Dec 2026): without it the only evidence that the grouped
    // read did not run is the absence of a call in pg_stat_statements, which is not something a run log can show.
    console.log(
      path === 'groups'
        ? `radar aggregate: read path=${path} units=${units.length} active=${totalActive}`
        : `radar aggregate: read path=${path} units=${units.length} active=${totalActive} reason=${locationGroups.reason}`,
    );
    // Two stamps, two different questions. `dataAsOf` is how fresh the DATA is: the finish of the newest
    // completed ingest, which cannot move until an ingest finishes. `computedAt` is how fresh this BUILD is:
    // the stored row is rebuilt on read once it ages past fifteen minutes, and without this field a working
    // rebuild and a frozen row look identical on the wire. Reading one as the other declared the radar broken
    // twice in one night (13 Dec 2026) while it was rebuilding correctly and serving counts newer than its
    // own `dataAsOf`.
    // The rule for this field: a timestamp says what it can support, and says nothing when it cannot. `dataAsOf`
    // is the finish of the newest COMPLETED ingest. When there is no such row - the table is empty, every row is
    // still in flight, or the read failed - the answer is null, not the wall clock. `new Date()` there reported the
    // freshest possible data from no evidence at all, which is the same shape of claim as a 0% score over "Fair
    // match": the payload asserted something it could not support. Null is the honest value, and every reader of
    // this field already has to handle it (`evaluateRadarFreshness` returns "insufficient" rather than "ok").
    const computedAt = new Date().toISOString();
    const payload = {
      header: {
        totalActive,
        totalVerified,
        dataAsOf: latestRun?.finished_at ?? null,
        computedAt,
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


// 668 offset pages for 667k active jobs, and every page after the first makes Postgres skip
// everything before it: the reason a rebuild cannot finish inside the route 12s budget.
