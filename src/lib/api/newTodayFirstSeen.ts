/**
 * Row 39: "new today" from first-seen only. jobs.first_seen_at is the DB insert default and no writer sets it
 * (rows 38 tests), so a re-fetch or an edit never moves it; fetch counts are never used.
 * Behind NEW_TODAY_FIRST_SEEN_ENABLED (default OFF): OFF returns {} so the stats body (and its ETag) is unchanged.
 * A failed or timed-out count is { count: null, status: "not_available" }: never 0, never the created_at number,
 * and never a 503 for the existing jobsToday response.
 */
import { isFlagEnabled } from "@/lib/flags/flags";
import { countRetainedJobsToday } from "@/lib/api/retainedJobsToday";

export const NEW_TODAY_FLAG = "NEW_TODAY_FIRST_SEEN_ENABLED";

export type NewToday =
  | { count: number; basis: "first_seen_at"; window: "ist_day"; status: "ok"; asOf: string }
  | { count: null; basis: "first_seen_at"; window: "ist_day"; status: "not_available"; reason: string };

export async function newTodayField(supabase: unknown, env: Record<string, string | undefined> = process.env, now: Date = new Date()): Promise<{} | { newToday: NewToday }> {
  if (!isFlagEnabled(NEW_TODAY_FLAG, env)) return {};
  const base = { basis: "first_seen_at" as const, window: "ist_day" as const };
  try {
    const r = await countRetainedJobsToday(supabase, now, "first_seen_at");
    if (r.ok && typeof r.count === "number") return { newToday: { ...base, count: r.count, status: "ok", asOf: r.asOf } };
    return { newToday: { ...base, count: null, status: "not_available", reason: "first-seen count failed or timed out" } };
  } catch {
    return { newToday: { ...base, count: null, status: "not_available", reason: "first-seen count failed" } };
  }
}
