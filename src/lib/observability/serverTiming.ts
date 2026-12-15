/**
 * Server-Timing for the cheap jobs endpoints (diagnostic, 15 Dec).
 *
 * On 15 Dec a guest /jobs load fired four of these in the same few milliseconds, and the same calls measured around
 * 300ms when asked on their own. Nothing in the response said whether the time went to the function or to the
 * database read behind it, so the burst could only be guessed at. `app` is the whole handler and `db` is the
 * Supabase section inside it, which lets a browser's Resource Timing entry be read against the server's own split.
 *
 * Two rules. The header never changes an answer, a status or a cache directive. And it is built from durations
 * only, so nothing about the request or the reader can travel through it.
 *
 * A cached response (countries and categories ship max-age=300) replays the header of the request that filled the
 * cache: read a Server-Timing on a cache hit as the timing of the fill, not of that hit.
 */

const now = (): number =>
  typeof performance !== "undefined" && typeof performance.now === "function"
    ? performance.now()
    : Date.now();

/** Starts a stopwatch and returns a reader that answers elapsed whole milliseconds. */
export function startTiming(): () => number {
  const started = now();
  return () => Math.max(0, Math.round(now() - started));
}

/** A `Server-Timing` header for these marks, merged over the headers the route already sets. */
export function serverTimingHeaders(
  marks: Record<string, number>,
  base: Record<string, string> = {}
): Record<string, string> {
  const parts = Object.entries(marks)
    .filter(([, value]) => Number.isFinite(value))
    .map(
      ([name, value]) =>
        `${name.replace(/[^A-Za-z0-9_-]/g, "")};dur=${Math.round(Math.max(0, value))}`
    );
  return parts.length > 0 ? { ...base, "Server-Timing": parts.join(", ") } : { ...base };
}

/**
 * Appends one mark to a response that was built elsewhere, for cost paid before the handler's own clock started.
 * A response whose headers are immutable keeps whatever timing it already carried; this never throws.
 */
export function appendServerTiming(response: Response, name: string, ms: number): Response {
  try {
    const mark = `${name.replace(/[^A-Za-z0-9_-]/g, "")};dur=${Math.round(Math.max(0, ms))}`;
    const existing = response.headers.get("Server-Timing");
    response.headers.set("Server-Timing", existing ? `${existing}, ${mark}` : mark);
  } catch {
    /* A frozen response keeps its own timing. */
  }
  return response;
}
