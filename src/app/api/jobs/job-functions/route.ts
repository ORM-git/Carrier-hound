import { NextResponse } from "next/server";
import { getSupabaseAdminClient, getRuntimeEnv } from "@/lib/ai/serviceHandler";
import { getRequestContext } from "@cloudflare/next-on-pages";
import {
  JOB_FUNCTION_PILL_FILTER_FLAG,
  jobFunctionPillFilterEnabled,
  parseJobFunctionNames,
} from "@/lib/jobs/jobFunctionFilterV3";
import { FACET_SNAPSHOT_FRESH_MS } from "@/lib/cache/jobFunctionFacetSnapshot";
import { curatedTree, knownNames, mergeCounts, TAXONOMY_PROVENANCE, type FacetCountRow } from "@/lib/jobs/jobFunctionTaxonomy";

export const runtime = "edge";

/** One row read; a snapshot that cannot answer in this long is treated as absent rather than making the reader wait. */
const SNAPSHOT_READ_BUDGET_MS = 2500;

/** Thrown when the snapshot read outlives SNAPSHOT_READ_BUDGET_MS. */
class FacetsDeadline extends Error {}

async function withDeadline<T>(work: Promise<T>, ms: number): Promise<T> {
  // The timer is armed in the executor and cleared in this function's `finally`, which is the pairing the lifecycle
  // guard recognises. Clearing inside each settle callback looked paired and was not: every branch had to remember, a
  // branch added later would not, and a fast read that settled first still left a live timer behind (22 Dec).
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new FacetsDeadline(`facets read exceeded ${ms}ms`)), ms);
      }),
    ]);
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Sections and pills for the job function sheet, counted from the same join the feed filters with.
 *
 * One list for both surfaces, built from the data, for the reason the category list already follows: two hand-kept
 * lists drifted once and produced a category a reader could see on a card and not select in the sheet. A section or
 * pill with no jobs behind it is not returned, so no option is a dead end.
 *
 * Shape: [{ category, sections: [{ section, jobs, pills: [{ pill, jobs }] }] }]. A section's jobs is its total,
 * including rows that carry no pill, because most roles have no pill in Jobright's list and the sheet falls back to
 * the section for those.
 *
 * Flag off answers 404 with a reason, so a caller that has not been taught the flag cannot read an empty list as
 * "this taxonomy has nothing in it".
 */
export async function GET(request: Request) {
  // Stage marks: they say where a cold read's time goes, on the response that the reader waits for.
  const startedAt = Date.now();
  const marks: string[] = [];
  const mark = (name: string, ms: number, desc?: string) =>
    marks.push(`${name};dur=${Math.round(ms)}${desc ? `;desc="${desc.replace(/"/g, "'")}"` : ""}`);
  const withMarks = (response: NextResponse) => {
    if (marks.length) {
      const prior = response.headers.get("Server-Timing");
      response.headers.set("Server-Timing", [prior, ...marks].filter(Boolean).join(", "));
    }
    return response;
  };
  const env = (() => {
    try {
      return getRequestContext().env as Record<string, string | undefined>;
    } catch {
      return {} as Record<string, string | undefined>;
    }
  })();

  if (!jobFunctionPillFilterEnabled(getRuntimeEnv(JOB_FUNCTION_PILL_FILTER_FLAG, env))) {
    return NextResponse.json({ ok: false, error: "job function filter is off" }, { status: 404 });
  }

  const url = new URL(request.url);
  const p_category = parseJobFunctionNames(url.searchParams.get("jobFunctionCategory"));
  const p_section = parseJobFunctionNames(url.searchParams.get("jobFunctionSection"));

  const supabaseForSnapshot = getSupabaseAdminClient(env);
  // Per-colo cache for the answer (23 Dec). Without it every reader in every colo paid the one row read - measured
  // 739-776ms of a 0.84-0.88s response. The row is the same for everyone and changes only when the refresh writes it, so
  // the answer is cacheable for 600 seconds.
  //
  // Two rules, because a cached tree that outlives its snapshot is a slower version of the bug this endpoint was fixed
  // for:
  //  - the entry carries the snapshot's `computed_at` and its own stored-at time;
  //  - a hit older than STATIC_REVALIDATE_MS re-checks the row OFF the response path, and if computed_at moved the entry
  //    is dropped so the NEXT request rebuilds. Without that the colo would serve the old tree for the rest of the TTL,
  //    which is the "cached entry lives its full 600s after the snapshot moved" case.
  // A cold colo still pays the one round trip: this fixes repeats, not first reads, and the first read is the US-to-Asia
  // distance rather than anything in the query.
  const staticCache = (globalThis as any).caches?.default as
    | { match: (r: Request) => Promise<Response | undefined>; put: (r: Request, r2: Response) => Promise<void>; delete: (r: Request) => Promise<boolean> }
    | undefined;
  // Not the plain URL: an older build stored a bare tree there, without `taxonomy` and `counts`.
  const staticKeyUrl = new URL(url.toString());
  staticKeyUrl.searchParams.set("__cm_static", "1");
  const staticCacheKey = new Request(staticKeyUrl.toString(), { method: "GET" });
  const STATIC_TTL_SECONDS = 600;
  const STATIC_REVALIDATE_MS = 60_000;
  const revalidateStaticEntry = (servedComputedAt: string) => {
    const run = async () => {
      try {
        const fresh = await withDeadline(
          Promise.resolve((supabaseForSnapshot as any).from("job_function_facet_snapshot").select("computed_at").eq("id", 1).maybeSingle()),
          SNAPSHOT_READ_BUDGET_MS,
        );
        const nowComputedAt = String(fresh?.data?.computed_at ?? "");
        if (nowComputedAt && nowComputedAt !== servedComputedAt) await staticCache!.delete(staticCacheKey);
      } catch {
        // A failed re-check keeps the entry: it expires on its own, and a cache that cannot be checked is not a reason
        // to serve nothing.
      }
    };
    try {
      const ctx = getRequestContext().ctx as { waitUntil?: (p: Promise<unknown>) => void } | undefined;
      if (ctx?.waitUntil) ctx.waitUntil(run());
      else void run();
    } catch {
      void run();
    }
  };
  if (staticCache) {
    try {
      const hit = await staticCache.match(staticCacheKey);
      if (hit) {
        const served = new Response(hit.body, { status: hit.status, headers: new Headers(hit.headers) });
        served.headers.set("x-cm-cache-store", "hit");
        const storedAt = Number(hit.headers.get("x-cm-static-stored-at") || 0);
        if (supabaseForSnapshot && Number.isFinite(storedAt) && Date.now() - storedAt > STATIC_REVALIDATE_MS) {
          revalidateStaticEntry(hit.headers.get("x-cm-static-snapshot") || "");
        }
        return served;
      }
    } catch {
      // A cache that cannot be read is not a reason to answer nothing: build and store as usual.
    }
  }
  // The definition from the repo plus a counts snapshot, and never `job_function_facet_counts`: that is a GROUP BY over the
  // whole jobs table, measured at 9.2-9.8s, for an answer that is the same for every reader (row 321). It runs only in
  // scripts/refresh-job-function-facets.ts, which writes the snapshot. A missing snapshot is still a complete answer.
  // The definition is rebuilt from the static JSON on every call. It is small (a few hundred rows) but it is NOT free,
  // and without its own mark its cost would land inside `taxmerge` and read as merge time (29 Dec 2026).
  const defStarted = Date.now();
  const base = curatedTree();
  mark("taxdef", Date.now() - defStarted, `cats=${base.length}`);
  const snapshotStarted = Date.now();
  let counts: FacetCountRow[] | null = null;
  let snapshotState = "missing";
  /** The snapshot row's own computed_at, carried onto the cached entry so a hit can tell whether the row has moved. */
  let snapshotComputedAt = "";
  if (supabaseForSnapshot) {
    try {
      // Bounded: this is one row, and a slow snapshot is not a reason to make a
      // reader wait. A miss falls back to the definition, which is a complete answer.
      const out = await withDeadline(
        // computed_at rides along (23 Dec) so the mark can say how old the counts are: a snapshot that is present but
        // hours stale looks exactly like a fresh one from the outside, and the refresh that was meant to update it is
        // the thing that would have failed silently.
        Promise.resolve((supabaseForSnapshot as any).from("job_function_facet_snapshot").select("rows, computed_at").eq("id", 1).maybeSingle()),
        SNAPSHOT_READ_BUDGET_MS,
      );
      const rows = out?.data?.rows;
      if (Array.isArray(rows) && rows.length) {
        counts = rows as FacetCountRow[];
        // `hit,rows=356,age=3m`: the row's size and age in the header, so the gate on turning this path on can be
        // checked from a single live read instead of a database session - and so every future refresh is checkable
        // the same way.
        snapshotComputedAt = String(out?.data?.computed_at ?? "");
        const computedAt = Date.parse(snapshotComputedAt);
        const age = Number.isFinite(computedAt) ? `${Math.max(0, Math.round((Date.now() - computedAt) / 60000))}m` : "unknown";
        snapshotState = `hit,rows=${rows.length},age=${age}`;
      }
    } catch {
      snapshotState = "missing";
    }
  }
  mark("facetsnapshot", Date.now() - snapshotStarted, snapshotState);

  // Names are validated against the DEFINITION: a category with no jobs this hour is still a real category, and
  // telling a caller its name is unknown would be a lie that changes hourly.
  if (p_category.length || p_section.length) {
    const known = knownNames(base);
    if (p_category.some((n) => !known.categories.has(n)) || p_section.some((n) => !known.sections.has(n))) {
      return withMarks(NextResponse.json({ ok: false, error: "unknown-job-function" }, { status: 422 }));
    }
  }

  // The merge, on its own clock and separate from the snapshot read above (29 Dec 2026). The two are the only work in
  // this handler that can cost a reader anything, and one mark around the handler could only ever report their sum.
  const mergeStarted = Date.now();
  const tree = counts ? mergeCounts(base, counts) : base;
  const filtered = (p_category.length || p_section.length)
    ? tree
        .filter((c) => !p_category.length || p_category.includes(c.category))
        .map((c) => {
          const sections = c.sections.filter((sec) => !p_section.length || p_section.includes(sec.section));
          return { ...c, sections, jobs: sections.reduce((sum, sec) => sum + (sec.jobs ?? 0), 0) };
        })
        .filter((c) => c.sections.length > 0)
    : tree;

  mark("taxmerge", Date.now() - mergeStarted, `cats=${tree.length},counts=${counts?.length ?? 0},out=${filtered.length}`);

  if ((p_category.length || p_section.length) && filtered.length === 0) {
    return withMarks(NextResponse.json({ ok: false, error: "unknown-job-function" }, { status: 422 }));
  }

  const staticResponse = NextResponse.json(
    {
      ok: true,
      categories: filtered,
      // Where the vocabulary came from, and whether the numbers in this answer are real: a sheet with no numbers can
      // tell "the snapshot is missing" from "the taxonomy is genuinely empty".
      taxonomy: TAXONOMY_PROVENANCE,
      counts: counts ? "snapshot" : "none",
    },
    { headers: { "Cache-Control": "public, s-maxage=600, stale-while-revalidate=300" } },
  );
  // How old the numbers are, in seconds, and whether they are past the freshness bound (26 Dec 2026). The
  // Server-Timing mark already carries the age, but a mark is for whoever is reading headers; this is the same fact in
  // a form the sheet can put on screen. A stale snapshot with an honest age beats an empty sheet, so an over-age row is
  // still served - it is labelled, not withheld.
  if (counts) {
    const computedMs = Date.parse(snapshotComputedAt);
    if (Number.isFinite(computedMs)) {
      const ageSeconds = Math.max(0, Math.round((Date.now() - computedMs) / 1000));
      staticResponse.headers.set("x-cm-facets-age", String(ageSeconds));
      if (Date.now() - computedMs > FACET_SNAPSHOT_FRESH_MS) staticResponse.headers.set("x-cm-facets-stale", "1");
    }
  }
  mark("app", Date.now() - startedAt);
  const answered = withMarks(staticResponse);
  if (staticCache && !counts) {
    // An answer with no counts is the definition alone, and caching it would let one bad minute in a colo replace good
    // counts for every reader there for the full TTL - the "a stale or empty snapshot must not replace good counts"
    // rule this path was gated on. It stays uncached, so the next reader asks the row again.
    answered.headers.set("x-cm-cache-store", "empty");
  } else if (staticCache) {
    try {
      // The stored copy carries the snapshot's identity and when it was stored, so a later hit can tell whether the row
      // it came from is still the row the refresh last wrote.
      // The Server-Timing marks ride along: they describe the response being replayed, and the snapshot mark's `age` is
      // how a reader tells how old the served counts are. Overwriting them with a fresh timing would be a lie about work
      // this response did not do.
      const storedHeaders = new Headers(answered.headers);
      storedHeaders.set("Cache-Control", `public, max-age=${STATIC_TTL_SECONDS}`);
      storedHeaders.set("x-cm-static-stored-at", String(Date.now()));
      storedHeaders.set("x-cm-static-snapshot", String((counts && (snapshotComputedAt || "")) || ""));
      const stored = new Response(answered.clone().body, { status: answered.status, headers: storedHeaders });
      await staticCache.put(staticCacheKey, stored);
      answered.headers.set("x-cm-cache-store", "stored");
    } catch {
      answered.headers.set("x-cm-cache-store", "refused");
    }
  }
  return answered;
}
