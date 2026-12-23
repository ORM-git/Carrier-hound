import { reportClientError } from "@/components/monitoring/GlobalErrorReporter";

/**
 * A degraded answer that carries rows is only honest if the page says so. The deadline fallback has the notice above
 * the list and is a budget overrun we expect; any other reason is a real signal about the read, so it goes to the
 * error reporter once per answer rather than being left to a reader noticing (owner, 15 Dec).
 *
 * 19 Dec: neither feed route sends a degraded answer that carries rows any more. The search route answers a page it
 * had to cut short with `partial: true` and `partialReason` (route.ts:2448, header x-cm-partial), which the client now
 * parses and renders as its own notice, and the recommended route marks its own wider set. `degraded` still arrives on
 * a 503 with no rows, which is why the client keeps reading it, and this reporter stays as the guard for an answer
 * that turns up in the older rows-carrying shape. This comment is the only written record of why that parse is still
 * there.
 */
export function reportNonDeadlineDegradedAnswer(res: {
  isDegraded?: boolean;
  jobs?: unknown[];
  degradedReason?: string | null;
  serverTiming?: string | null;
  /** The server's own statement of which serve this was, from `x-cm-degraded-source`. */
  degradedSource?: "cache" | "fresh" | null;
}) {
  const rows = res.jobs?.length ?? 0;
  if (!res.isDegraded || rows === 0) return;
  const reason = res.degradedReason ?? "unnamed";
  if (reason === "deadline-fallback") return;
  // Owner, 17 Dec: a cached degraded pool is served back for up to a minute, so the event fired on every serve and
  // reported a fresh pool timeout each time. The cached entry is keyed on the full URL with a 60 second TTL, and the
  // 06:16:28 event carried pool=9ms strict=9ms total=152ms - the cost of a cache read, with the real overrun behind it
  // up to a minute earlier on a different request. The route already publishes which serve this was, so the report says
  // it rather than inferring it: pooldegradedcache is pushed only on the cached-degraded path, and poolcache carries
  // hit|miss|off in its desc. Absence of pooldegradedcache is NOT "fresh" - an older header has neither mark - so an
  // unmarked answer stays unknown rather than being called fresh.
  // Owner, 16 Dec: an event that says only "something was slow" cannot be acted on. The route already publishes the
  // phase durations, so the report carries the ones that answer the question - how much of the budget the pool read
  // took and how much the route spent - and says "?" for a mark the answer did not carry, so a missing mark is
  // visible rather than silently zero.
  const mark = (name: string) => {
    const m = new RegExp(`(?:^|,\\s*)${name};dur=(\\d+)`).exec(res.serverTiming ?? "");
    return `${name}=${m ? `${m[1]}ms` : "?"}`;
  };
  // plainPool is the fallback leg: in both reproductions of the cold-first-read shape, that is where the time after the
  // cap actually went, so an event that omits it names the phase but not the wait.
  const timing = res.serverTiming ?? "";
  const poolCache = /(?:^|,\s*)poolcache;dur=\d+;desc="([^"]+)"/.exec(timing)?.[1] ?? "?";
  const servedFromDegradedCache = /(?:^|,\s*)pooldegradedcache;dur=\d+/.test(timing);
  // The answer's own statement wins (owner, 17 Dec). It is the only signal that survives for a reader whose session did
  // not resolve, because that reader's Server-Timing is one coarse total and carries no phase marks at all - so the
  // marks below could only ever say "?" for exactly the guests who get served from the cached degraded pool.
  const stated = res.degradedSource === "cache" || res.degradedSource === "fresh" ? res.degradedSource : null;
  const src = stated ?? (servedFromDegradedCache ? "cache" : poolCache === "?" ? "?" : "fresh");
  // A cached serve is not a new condition: the overrun it reports already happened, on another request, and firing
  // again here is what made one real timeout look like a repeating one. Only a serve that read the pool reports.
  if (src === "cache") return;
  reportClientError(
    new Error(
      `degraded answer carried ${rows} rows: ${reason} ${mark("pool")} ${mark("strict")} ${mark("plainPool")} ${mark("cheap")} ${mark("total")} poolcache=${poolCache} src=${src}`
    )
  );
}
