import { NextResponse } from "next/server";
import { getRequestContext } from "@cloudflare/next-on-pages";
import { getSupabaseAdminClient } from "@/lib/ai/serviceHandler";
import { readRadarCacheRow } from "@/lib/cache/radarAggregateRow";
import { SUPPORTED_COUNTRIES } from "@/lib/countries";
import { countriesFromAggregate, type CountryOptionWithCount } from "@/lib/jobs/countryCatalog";
import { serverTimingHeaders, startTiming } from "@/lib/observability/serverTiming";

/**
 * The country list the location filter offers: what the DATA holds, not a hand-kept shortlist (owner, 14 Dec).
 *
 * On 14 Dec the picker offered ~45 countries while the corpus carried 192 distinct country codes, so a reader
 * could not filter for most of the countries we actually hold jobs in. The list comes from the cached radar
 * aggregate (public.radar_aggregate_cache, rebuilt every 15 minutes), which already counts active jobs per
 * country: one cheap read, no scan of jobs.
 *
 * "XX" is the ingest sentinel for "no country" and is never offered as a country. A code with no jobs is not
 * offered either. When the cache is cold the route answers the static list with no counts, so the filter keeps
 * working exactly as it did before rather than going empty.
 */
// Edge routes are never prerendered, so no `dynamic` export (it is rejected by the static-export CI build).
export const runtime = "edge";

export async function GET() {
  // `app` is the whole handler and `db` is the cache read inside it, so a Resource Timing entry on the page can be
  // read against the server's own split instead of guessed at (15 Dec).
  const total = startTiming();
  const dbTimer = startTiming();
  const headers = (dbMs: number) =>
    serverTimingHeaders({ app: total(), db: dbMs }, { "Cache-Control": "public, max-age=300" });
  const fallback: CountryOptionWithCount[] = SUPPORTED_COUNTRIES
    .filter((c) => c.code)
    .map((c) => ({ code: c.code, name: c.name, count: null }));
  try {
    const cfEnv = getRequestContext().env as any;
    const supabase = getSupabaseAdminClient(cfEnv, false) as any;
    const row = await readRadarCacheRow(supabase);
    const dbMs = dbTimer();
    const list = countriesFromAggregate(row?.payload?.countries);
    if (list.length === 0) return NextResponse.json({ countries: fallback, source: "static" }, { headers: headers(dbMs) });
    return NextResponse.json(
      { countries: list, source: "aggregate", computedAt: row?.computedAt ?? null },
      { headers: headers(dbMs) },
    );
  } catch {
    return NextResponse.json({ countries: fallback, source: "static" }, { headers: headers(dbTimer()) });
  }
}
