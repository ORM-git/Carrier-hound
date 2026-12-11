/**
 * Rebuild the single-row Radar snapshot (public.radar_snapshot) from one grouped SQL read.
 *
 * Run at the end of each ingest run. Two read paths, chosen by environment:
 *
 *  - SUPABASE_ACCESS_TOKEN set: the Supabase Management API query endpoint. No statement_timeout, so the ~12-15s
 *    aggregate cannot brush the authenticator role's 15s limit. This is the path the ingest job uses.
 *  - otherwise: rpc('radar_location_groups') over PostgREST, as any ordinary client would.
 *
 *   NEXT_PUBLIC_SUPABASE_URL=... SUPABASE_SERVICE_ROLE_KEY=... SUPABASE_ACCESS_TOKEN=sbp_... npx tsx scripts/refresh-radar-cache.ts
 *
 * captured_at is the read time, taken before the query. If the read fails the previous row and its captured_at are
 * left exactly as they were: a stale snapshot with an old timestamp is usable, a half-computed one with a fresh
 * timestamp is not. Exits 1 on any failure, including a 401 from the Management API.
 */
import { createClient } from "@supabase/supabase-js";
import { fetchRadarGroups } from "../src/lib/jobs/radarAggregate";
import { chooseRadarReadPath, fetchRadarGroupsViaManagementApi, projectRefFromUrl, runRadarRefresh } from "../src/lib/jobs/radarRefresh";
import { writeRadarCacheRow } from "../src/lib/cache/radarAggregateRow";

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) {
    console.error("Missing NEXT_PUBLIC_SUPABASE_URL and SUPABASE_SERVICE_ROLE_KEY");
    process.exit(1);
  }

  // Fails loudly rather than quietly taking the 12.5-14.7s PostgREST path against a 15s cap. See chooseRadarReadPath.
  const choice = chooseRadarReadPath(process.env);
  if ("error" in choice) {
    console.error(choice.error);
    process.exit(1);
  }

  const token = choice.path === "management-api" ? process.env.SUPABASE_ACCESS_TOKEN : undefined;
  const projectRef = process.env.SUPABASE_PROJECT_REF || projectRefFromUrl(url);
  if (token && !projectRef) {
    console.error("SUPABASE_ACCESS_TOKEN is set but the project ref could not be resolved; set SUPABASE_PROJECT_REF");
    process.exit(1);
  }

  const supabase = createClient(url, key, { auth: { persistSession: false } });
  const source = choice.path;
  const started = Date.now();

  const result = await runRadarRefresh({
    readGroups: () =>
      token
        ? fetchRadarGroupsViaManagementApi({ token, projectRef: projectRef as string })
        : fetchRadarGroups(supabase),
    readDataAsOf: async () => {
      const { data } = await supabase
        .from("ingest_runs")
        .select("finished_at")
        .order("started_at", { ascending: false })
        .limit(1)
        .maybeSingle();
      return data?.finished_at ?? null;
    },
    write: (payload, capturedAt) => writeRadarCacheRow(supabase, payload, capturedAt),
  });

  if (!result.ok) {
    // No write happened: the previous snapshot is untouched.
    console.error(`radar snapshot rebuild failed via ${source}, previous snapshot left in place: ${result.reason}`);
    process.exit(1);
  }

  console.log(
    `radar snapshot via ${source}: totalActive=${result.totalActive} cities=${result.cities} ` +
      `captured_at=${result.capturedAt.toISOString()} built in ${Math.round((Date.now() - started) / 1000)}s, row written=true`
  );
}

main().catch((err) => {
  console.error(`radar snapshot rebuild failed, previous snapshot left in place: ${err?.message || err}`);
  process.exit(1);
});
