/**
 * Retained job records created today (IST), counted on raw public.jobs.
 *
 * Window: current IST midnight (inclusive) up to the query start (exclusive). NO is_active, status or
 * source filter: this is the same metric as the owner-run 24 Nov (4,530) and 25 Nov (965) counts. It counts
 * rows, not unique vacancies; archived/deleted rows are not included. Only the number leaves the server.
 *
 * Load bounds: one in-flight count per runtime instance (concurrent callers share it), a hard server
 * deadline that also aborts the request, and no caching of failures. Edge caching (s-maxage) is separate.
 * These bound work per instance; they are not a global DB cap.
 */
export const RETAINED_COUNT_DEADLINE_MS = 4_000;
const IST_OFFSET_MS = 5.5 * 60 * 60 * 1000;

export interface RetainedCountResult {
  count: number | null;
  /** UTC ISO instant the query window ended (query start). */
  asOf: string;
  ok: boolean;
}

/** IST midnight (UTC instant) of the IST day containing `now`. */
export function istMidnightOf(now: Date): Date {
  const ist = new Date(now.getTime() + IST_OFFSET_MS);
  return new Date(Date.UTC(ist.getUTCFullYear(), ist.getUTCMonth(), ist.getUTCDate()) - IST_OFFSET_MS);
}

// One in-flight count per column (row 39 adds first_seen_at beside the legacy created_at count).
const inflight = new Map<string, { key: string; promise: Promise<RetainedCountResult> }>();

export function __resetRetainedCountForTests() {
  inflight.clear();
}

/** created_at: today's legacy jobsToday. first_seen_at: row 39 "new today" (DB default now(), never written by ingestion). */
export type TodayCountColumn = "created_at" | "first_seen_at";

export function countRetainedJobsToday(supabase: any, now: Date = new Date(), column: TodayCountColumn = "created_at"): Promise<RetainedCountResult> {
  const midnight = istMidnightOf(now);
  const key = midnight.toISOString();
  // Coalesce only within the same IST day, so a count started before midnight is never shared after it.
  const current = inflight.get(column);
  if (current && current.key === key) return current.promise;

  const asOf = now.toISOString();
  const run = async (): Promise<RetainedCountResult> => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | null = null;
    try {
      let query = supabase
        .from("jobs")
        .select("id", { count: "exact", head: true })
        .gte(column, midnight.toISOString())
        .lt(column, asOf);
      if (typeof query.abortSignal === "function") query = query.abortSignal(controller.signal);
      const timeout = new Promise<never>((_, reject) => {
        timer = setTimeout(() => {
          controller.abort();
          reject(new Error("retained count deadline exceeded"));
        }, RETAINED_COUNT_DEADLINE_MS);
      });
      const { count, error } = (await Promise.race([query, timeout])) as { count: number | null; error: unknown };
      if (error || typeof count !== "number" || !Number.isSafeInteger(count) || count < 0) {
        return { count: null, asOf, ok: false };
      }
      return { count, asOf, ok: true };
    } catch {
      return { count: null, asOf, ok: false };
    } finally {
      if (timer) clearTimeout(timer);
    }
  };

  const promise = run().finally(() => {
    if (inflight.get(column)?.promise === promise) inflight.delete(column);
  });
  inflight.set(column, { key, promise });
  return promise;
}
