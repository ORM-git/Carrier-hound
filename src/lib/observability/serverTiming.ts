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
 *
 * The marks nest, and the names say it: `prepool` runs first, `builder` covers everything after it up to the response
 * being built (pool read, ranking, hydrate, compose), `serialized` is the whole handler including prepool, and `app`
 * is the whole request including the platform flag read. So builder is inside serialized, and serialized is inside
 * app - a mark reading larger than `builder` is outside a span narrower than its name once suggested, not a
 * contradiction. `builder` was published as `total` until 16 Dec and was read as the request's cost; it is not.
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
 * The request header the middleware writes its own elapsed time into. It lives here so the middleware and the routes
 * that publish it agree on one name, and so neither has to import the other.
 */
export const MIDDLEWARE_TIMING_HEADER = "x-cm-mw-ms";

/**
 * The middleware's own span, appended to whatever `Server-Timing` a response already carries.
 *
 * The API routes republish `x-cm-mw-ms` as `middleware;dur=..` themselves; a page response had no reader for it and
 * published only `earlyhints`, so a page's cost could be measured from the browser but never split. Measured 18 Dec:
 * a signed-in page load costs ~200-240ms more than the same URL without the session cookie, consistently across two
 * pages, with no way to tell middleware from render. Diagnostic only: durations, no request data, and an existing
 * `middleware` mark is never duplicated.
 */
export function withMiddlewareTiming(existing: string | null, ms: number): string {
  const mark = `middleware;dur=${Math.max(0, Math.round(ms))};desc="pre-handler"`;
  if (existing && /(^|[,\s])middleware;dur=/.test(existing)) return existing;
  return existing && existing.trim() ? `${existing}, ${mark}` : mark;
}

/**
 * The middleware's own elapsed time for this request, or null when the header is absent or not a number.
 * Middleware is the only layer on this path with no mark of its own: it runs before `flags` starts.
 */
export function middlewareTimingFrom(headers: { get(name: string): string | null }): number | null {
  const raw = headers.get(MIDDLEWARE_TIMING_HEADER);
  if (!raw) return null;
  const value = Number(raw);
  return Number.isFinite(value) && value >= 0 ? value : null;
}

/**
 * The `db` mark's description: how many times the request asked the database.
 *
 * A count of zero is not a fact, it is a claim - "this page read nothing" - and a path that answered before it reached the
 * database gives us no evidence for it. So the description appears only when at least one read was counted (main, 21 Dec,
 * from the flagGate cell: `q=0` on a path that made no read). A duration with no count is a fact about the path.
 *
 * Worded "reads N" rather than "q=N": `appendServerTiming` keeps only `[A-Za-z0-9 _.-]` in a description, so an `=` is
 * dropped and `q=3` reached the wire as `q3`. A description that renders as written is worth the extra word.
 */
export function dbReadCountDesc(count: number | undefined | null): string | undefined {
  const n = Number(count);
  return Number.isFinite(n) && n > 0 ? `reads ${Math.trunc(n)}` : undefined;
}

/**
 * Appends one mark to a response that was built elsewhere, for cost paid before or after the handler's own clock.
 * `desc` is for a mark whose name alone could be misread, and is quoted per the Server-Timing grammar.
 * A response whose headers are immutable keeps whatever timing it already carried; this never throws.
 */
export function appendServerTiming(response: Response, name: string, ms: number, desc?: string): Response {
  try {
    const description = desc ? `;desc="${desc.replace(/[^A-Za-z0-9 _.-]/g, "")}"` : "";
    const mark = `${name.replace(/[^A-Za-z0-9_-]/g, "")};dur=${Math.round(Math.max(0, ms))}${description}`;
    const existing = response.headers.get("Server-Timing");
    response.headers.set("Server-Timing", existing ? `${existing}, ${mark}` : mark);
  } catch {
    /* A frozen response keeps its own timing. */
  }
  return response;
}
