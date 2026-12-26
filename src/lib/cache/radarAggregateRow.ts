/**
 * Single-row cache of the /api/radar aggregate in public.radar_aggregate_cache (service role only, id = 1).
 * Every call is best effort: a missing table, a missing or malformed row, a non-service key or any error is a miss
 * (read) or a no-op (write). The caller then computes as before.
 */
/**
 * How long the stored row is served as fresh.
 *
 * Owner, 26 Dec 2026: the row is written by the ingest run and by nothing else, and a wave fires every two hours
 * (`.github/workflows/ingest.yml`, `17 0-23/2 * * *`). Fifteen minutes was right when the reader route rebuilt the
 * aggregate itself - it meant "a reader has not paid for this yet" - and it is wrong now: it would mark the row stale
 * for most of every cycle and make the header say "old payload" about a row that is as fresh as anything can be. The
 * window is one wave plus the build's own worst case (78.4s recorded), so "stale" now means "a wave did not land",
 * which is the thing worth telling a client.
 */
export const RADAR_ROW_FRESH_MS = 2 * 60 * 60 * 1000 + 5 * 60 * 1000; // one 2h wave interval + 5 minutes of build margin
const MAX_PAYLOAD_BYTES = 250_000; // table CHECK is 262144 bytes

export interface RadarCacheRow {
  payload: any;
  computedAt: number;
}

function usablePayload(p: any): boolean {
  return !!p && typeof p === "object" && !Array.isArray(p) && !!p.header && Array.isArray(p.cities) && Number(p.header.totalActive) > 0;
}

export async function readRadarCacheRow(supabase: any): Promise<RadarCacheRow | null> {
  try {
    const { data, error } = await supabase.from("radar_aggregate_cache").select("payload, computed_at").eq("id", 1).maybeSingle();
    if (error || !data || !usablePayload(data.payload)) return null;
    const at = Date.parse(data.computed_at);
    return { payload: data.payload, computedAt: Number.isFinite(at) ? at : 0 };
  } catch {
    return null;
  }
}

/** Never writes an empty aggregate or one over the size cap. Returns true when the row was written. */
export async function writeRadarCacheRow(supabase: any, payload: any): Promise<boolean> {
  try {
    if (!usablePayload(payload)) return false;
    const bytes = new TextEncoder().encode(JSON.stringify(payload)).length; // UTF-8 bytes, what the table CHECK counts
    if (bytes > MAX_PAYLOAD_BYTES) return false;
    const { error } = await supabase.from("radar_aggregate_cache").upsert(
      [{ id: 1, payload, computed_at: new Date().toISOString(), total_active: Number(payload.header.totalActive) || 0, payload_bytes: bytes }],
      { onConflict: "id" }
    );
    return !error;
  } catch {
    return false;
  }
}
