// Job visibility: one place that decides whether a read has to exclude hidden jobs.
//
// The moderation column does not exist in production yet, so every read that must honour hiding asks this module first.
// While the column is missing the probe answers "no column", no filter is added, and every query is byte-identical to
// today's. When it lands, the filter turns on within one cache window with no deploy.
//
// Why a helper instead of one predicate on jobs_public: in the production configuration the feed, search, the radar
// drawer and the Pro detail read all query `jobs` directly, because the service key is present
// (`targetTable = hasServiceKey ? "jobs" : "jobs_public"`). `jobs_public` is the fallback for a keyless deployment, so a
// view predicate alone would hide a job in exactly the deployment nobody is looking at. The view predicate still goes
// in (docs/job-moderation.md) so the keyless path is covered too; this module covers the real one.
//
// Adding the filter is `.eq("hidden", false)` rather than an `or` chain: the column will be `not null default false`, so
// equality is enough, and it ANDs with the source/visibility filters these queries already carry instead of competing
// with them for the single `or=` slot PostgREST accepts.

/** How long a probe answer is trusted, in milliseconds. */
export const HIDDEN_PROBE_TTL_MS = 5 * 60 * 1000;

export interface HiddenColumnProbe {
  /** True when `jobs.hidden` exists and the filter can be applied. */
  exists: boolean;
  /** Why not, phrased for an admin reading the panel. Null when the column exists. */
  reason: string | null;
  checkedAt: number;
}

let cachedProbe: HiddenColumnProbe | null = null;

/**
 * Test-only override. Route test doubles record the selects and filters a route issues, so an extra probe query would
 * land in their assertions and make every existing route test look broken for a reason that has nothing to do with the
 * route. Under test the answer is therefore "off" unless a test asks for it explicitly, and the tests that do ask prove
 * the wiring end to end. Production never takes this path: NODE_ENV is not "test" there.
 */
let testOverride: boolean | "probe" | null = null;

export function __setHiddenFilterForTests(enabled: boolean | "probe" | null): void {
  testOverride = enabled;
}

/** Test seam: forget the cached answer. */
export function resetHiddenColumnProbe(): void {
  cachedProbe = null;
}

function isMissingColumn(err: any): boolean {
  const code = String(err?.code || "");
  const message = String(err?.message || "");
  return code === "42703" || /column .* does not exist/i.test(message) || /could not find the '.*' column/i.test(message);
}

/**
 * Does `jobs.hidden` exist? One cheap read, cached for HIDDEN_PROBE_TTL_MS.
 *
 * Any error answers "does not exist": a read that cannot confirm the column must never filter on it, because the filter
 * would turn a working query into a 500. The reason distinguishes a missing migration from a transient failure so the
 * admin panel can say which.
 */
export async function probeHiddenColumn(
  admin: any,
  opts: { now?: number; useCache?: boolean } = {}
): Promise<HiddenColumnProbe> {
  const now = opts.now ?? Date.now();
  const useCache = opts.useCache !== false;
  if (useCache && cachedProbe && now - cachedProbe.checkedAt < HIDDEN_PROBE_TTL_MS) return cachedProbe;

  let probe: HiddenColumnProbe;
  try {
    const { error } = await admin.from("jobs").select("hidden").limit(1);
    if (!error) {
      probe = { exists: true, reason: null, checkedAt: now };
    } else if (isMissingColumn(error)) {
      probe = {
        exists: false,
        reason: "The jobs.hidden column does not exist yet: the job moderation migration has not been applied.",
        checkedAt: now,
      };
    } else {
      probe = { exists: false, reason: `Job visibility could not be verified: ${error.message || "probe failed"}`, checkedAt: now };
    }
  } catch (err: any) {
    probe = { exists: false, reason: `Job visibility could not be verified: ${err?.message || "probe failed"}`, checkedAt: now };
  }
  cachedProbe = probe;
  return probe;
}

/** True when reads against `jobs` must exclude hidden rows right now. */
export async function hiddenFilterEnabled(admin: any): Promise<boolean> {
  if (testOverride === true || testOverride === false) return testOverride;
  // "probe" is the escape hatch the search route test uses: it runs the real probe and the real filter application,
  // so the production path is exercised rather than simulated by a boolean.
  if (testOverride !== "probe" && process.env.NODE_ENV === "test") return false;
  return (await probeHiddenColumn(admin)).exists;
}

/**
 * Add `.eq("hidden", false)` to a query against `jobs` when the column exists, and hand the query back untouched when it
 * does not. Callers keep building their query exactly as before; this only removes rows an admin has hidden.
 *
 * Every caller must be reading `jobs` (or an RPC that returns `SETOF jobs`). A `jobs_public` read needs nothing: the view
 * carries the predicate once it is replaced.
 */
export function applyHiddenFilter<T>(query: T, enabled: boolean): T {
  if (!enabled) return query;
  // The builder's eq() returns a new builder of the same shape; the cast keeps callers free of the generic dance.
  return (query as any).eq("hidden", false) as T;
}

export async function excludeHidden<T>(admin: any, query: T): Promise<T> {
  return applyHiddenFilter(query, await hiddenFilterEnabled(admin));
}
