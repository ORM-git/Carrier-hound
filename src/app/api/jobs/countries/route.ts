import { NextResponse } from "next/server";
import { getRequestContext } from "@cloudflare/next-on-pages";
import { getSupabaseAdminClient } from "@/lib/ai/serviceHandler";
import { readRadarCacheRow } from "@/lib/cache/radarAggregateRow";
import { SUPPORTED_COUNTRIES } from "@/lib/countries";
import { countriesFromAggregate, type CountryOptionWithCount } from "@/lib/jobs/countryCatalog";
import { appendServerTiming, serverTimingHeaders, startTiming } from "@/lib/observability/serverTiming";

/**
 * The country list the location filter offers: what the DATA holds, not a hand-kept shortlist (owner, 14 Dec).
 *
 * On 14 Dec the picker offered ~45 countries while the corpus carried 192 distinct country codes, so a reader
 * could not filter for most of the countries we actually hold jobs in. The list comes from the cached radar
 * aggregate (public.radar_aggregate_cache, rebuilt when an ingest finishes), which already counts active jobs per
 * country: one cheap read, no scan of jobs.
 *
 * "XX" is the remote-anywhere sentinel (owner rule, 9 Dec; countries.ts COUNTRY_REMOTE_ANYWHERE_CODE), not "no country"
 * - a NULL code is "no country". It is never offered as a country because it is not one. A code with no jobs is not
 * offered either. When the cache is cold the route answers the static list with no counts, so the filter keeps
 * working exactly as it did before rather than going empty.
 */
// Edge routes are never prerendered, so no `dynamic` export (it is rejected by the static-export CI build).
export const runtime = "edge";

export async function GET(request: Request) {
  // `app` is the whole handler and `db` is the cache read inside it, so a Resource Timing entry on the page can be
  // read against the server's own split instead of guessed at (15 Dec).
  const total = startTiming();
  const dbTimer = startTiming();
  const headers = (dbMs: number) =>
    serverTimingHeaders({ app: total(), db: dbMs }, { "Cache-Control": "public, max-age=300" });

  // The Cache API layer (15 Dec, site-wide speed pass). The response header alone does nothing on this deployment:
  // measured live, a public country list answering in 277-916ms came back cf-cache-status: DYNAMIC on every call, so
  // every reader on every cold isolate paid the radar-cache read before the feed could start. This stores the whole
  // response, exactly as /api/jobs/categories already does, and the stored entry expires on the same five-minute
  // window the header declares - so a country that appears in the data shows up within minutes, not hours.
  let cfEnv: Record<string, any> | undefined;
  try {
    const ctx = getRequestContext();
    if (ctx?.env) cfEnv = ctx.env as Record<string, any>;
  } catch {
    // No request context (tests, static export): the route still answers, it just cannot use the edge cache.
  }
  const url = new URL(request.url);
  const cache = (globalThis as any).caches?.default as
    | { match: (r: Request) => Promise<Response | undefined>; put: (r: Request, res: Response) => Promise<void> }
    | undefined;
  const cacheKey = new Request(url.toString(), { method: "GET" });
  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) {
        // A hit replays the Server-Timing of the request that filled the entry. Mark it as a hit so the next reader of
        // the header is not told the handler just spent that time.
        const replay = new Response(hit.body, hit);
        return appendServerTiming(replay, "edgecache", 0, "hit");
      }
    } catch {
      // A cache that cannot be read is not a reason to answer nothing: compute and store as usual.
    }
  }

  const fallback: CountryOptionWithCount[] = SUPPORTED_COUNTRIES
    .filter((c) => c.code)
    .map((c) => ({ code: c.code, name: c.name, count: null }));
  try {
    const supabase = getSupabaseAdminClient(cfEnv, false) as any;
    const row = await readRadarCacheRow(supabase);
    const dbMs = dbTimer();
    const list = countriesFromAggregate(row?.payload?.countries);
    // A cold aggregate answers the static list. That answer is not stored: a blip must not be served for five minutes.
    if (list.length === 0) return NextResponse.json({ countries: fallback, source: "static" }, { headers: headers(dbMs) });
    const response = NextResponse.json(
      { countries: list, source: "aggregate", computedAt: row?.computedAt ?? null },
      { headers: headers(dbMs) },
    );
    if (cache) {
      const store = cache.put(cacheKey, response.clone()).catch(() => {});
      try {
        const ctx = getRequestContext();
        if (typeof ctx?.ctx?.waitUntil === "function") ctx.ctx.waitUntil(store);
      } catch {
        // No request context (tests, or a prerender): the store still runs, it just is not waited on.
      }
    }
    return response;
  } catch {
    return NextResponse.json({ countries: fallback, source: "static" }, { headers: headers(dbTimer()) });
  }
}
