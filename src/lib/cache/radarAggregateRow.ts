/**
 * Single-row cache of the /api/radar aggregate in public.radar_aggregate_cache (service role only, id = 1).
 *
 * The row is written by the rebuild job at the end of an ingest run and read by the route. The route never rebuilds:
 * a rebuild on a user request path is what put a 662-request read in front of a user.
 *
 * Every call is best effort: a missing table, a missing or malformed row, a non-service key or any error is a miss
 * (read) or a no-op (write).
 */
export const RADAR_ROW_FRESH_MS = 15 * 60 * 1000;
const MAX_PAYLOAD_BYTES = 250_000; // table CHECK is 262144 bytes

export interface RadarCacheRow {
  payload: any;
  /** When the data was read (captured_at), falling back to the row's computed_at for rows written before that column. */
  capturedAt: number;
}

function usablePayload(p: any): boolean {
  return !!p && typeof p === "object" && !Array.isArray(p) && !!p.header && Array.isArray(p.cities) && Number(p.header.totalActive) > 0;
}

export async function readRadarCacheRow(supabase: any): Promise<RadarCacheRow | null> {
  try {
    const { data, error } = await supabase
      .from("radar_aggregate_cache")
      .select("payload, computed_at, captured_at")
      .eq("id", 1)
      .maybeSingle();
    if (error || !data || !usablePayload(data.payload)) return null;
    const captured = Date.parse(data.captured_at ?? data.computed_at);
    return { payload: data.payload, capturedAt: Number.isFinite(captured) ? captured : 0 };
  } catch {
    return null;
  }
}

/**
 * Never writes an empty aggregate, one over the size cap, or one without a read time. Returns true when the row was
 * written. The caller must not call this when the read failed: a stale snapshot with an old captured_at is usable, a
 * half-computed one with a fresh timestamp is a lie.
 */
export async function writeRadarCacheRow(supabase: any, payload: any, capturedAt: Date): Promise<boolean> {
  try {
    if (!usablePayload(payload)) return false;
    if (!(capturedAt instanceof Date) || !Number.isFinite(capturedAt.getTime())) return false;
    const bytes = new TextEncoder().encode(JSON.stringify(payload)).length; // UTF-8 bytes, what the table CHECK counts
    if (bytes > MAX_PAYLOAD_BYTES) return false;
    const { error } = await supabase.from("radar_aggregate_cache").upsert(
      [{
        id: 1,
        payload,
        captured_at: capturedAt.toISOString(),
        computed_at: new Date().toISOString(),
        total_active: Number(payload.header.totalActive) || 0,
        payload_bytes: bytes,
      }],
      { onConflict: "id" }
    );
    return !error;
  } catch {
    return false;
  }
}
