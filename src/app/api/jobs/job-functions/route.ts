import { NextResponse } from "next/server";
import { getSupabaseAdminClient, getRuntimeEnv } from "@/lib/ai/serviceHandler";
import { getRequestContext } from "@cloudflare/next-on-pages";
import {
  JOB_FUNCTION_FACETS_RPC,
  JOB_FUNCTION_PILL_FILTER_FLAG,
  jobFunctionPillFilterEnabled,
  parseJobFunctionNames,
} from "@/lib/jobs/jobFunctionFilterV3";
import { FACETS_DEADLINE_MS } from "@/lib/jobs/jobFunctionFacetsDeadline";
import { FACET_SNAPSHOT_FRESH_MS } from "@/lib/cache/jobFunctionFacetSnapshot";
import { curatedTree, knownNames, mergeCounts, TAXONOMY_PROVENANCE, type FacetCountRow } from "@/lib/jobs/jobFunctionTaxonomy";

export const runtime = "edge";

/** One row read; a snapshot that cannot answer in this long is treated as absent rather than making the reader wait. */
const SNAPSHOT_READ_BUDGET_MS = 2500;

/**
 * The flag that takes the corpus count off the reader path (23 Dec).
 *
 * OFF: a cold colo runs `job_function_facet_counts`, a GROUP BY over the whole jobs table, and pays 9.2-9.8s for a
 * payload that is 19 categories and the same for every reader.
 * ON: the definition from the repo plus a counts snapshot row - one small read, no scan, and a complete answer (the
 * definition without numbers) when the snapshot is missing.
 *
 * This comment used to say "OFF is today" and quote 9.2-9.8s as what a reader pays. That stopped being true when the
 * flag was turned on, and it was left behind: measured live on build 9b4f5c9af45c (26 Dec 2026), four cold colos
 * answered in 0.336-0.934s on the snapshot path, none of them calling the RPC. A comment that describes a path the
 * build does not take is how the next person measures the wrong thing, so it no longer states which way the flag is
 * set - the deploy does, and the `facetsnapshot` mark on any live response says which path answered.
 */
const JOB_FUNCTION_TAXONOMY_STATIC = "JOB_FUNCTION_TAXONOMY_STATIC";
const taxonomyStaticEnabled = (value: string | undefined) => String(value ?? "").trim().toLowerCase() === "true";

// The deadline lives in a lib module: a route file may only export the route's own fields, and this failed the
// production build when it was exported from here (22 Dec).

/** Thrown when the facets read outlives FACETS_DEADLINE_MS. */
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
  // Stage marks for the cold read (23 Dec). A cold call costs 9.2-9.8s from a US colo and the only mark it carried was
  // `cachestore;dur=5` - the write, which is the cheapest thing in it. The RPC and the mapping had no mark at all, so
  // the expensive step could only be inferred from the total. These three say where a cold read's seconds go, on the
  // response the reader is waiting for, without changing what the route answers.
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

  // This deployment ignores `Cache-Control` on a Pages function: measured live 22 Dec, the header this route carries
  // came back cf-cache-status: DYNAMIC on every call, so every reader paid the full 7.8-15.3s scan. The sibling
  // categories route documents the same measurement (categories/route.ts:18-20) and works around it with the Workers
  // cache; this route now does the same, keyed on the request URL. Flag off is answered above, so a cached payload can
  // never outlive the flag.
  const cache = (globalThis as any).caches?.default as
    | { match: (r: Request) => Promise<Response | undefined>; put: (r: Request, res: Response) => Promise<void> }
    | undefined;
  const cacheKey = new Request(url.toString(), { method: "GET" });
  if (cache) {
    try {
      const hit = await cache.match(cacheKey);
      if (hit) {
        // A hit says so, so a reader of the headers can tell "the cache is working" from "the cache is being asked and
        // never answering" without waiting for a population measurement (22 Dec).
        const served = new Response(hit.body, { status: hit.status, headers: new Headers(hit.headers) });
        served.headers.set("x-cm-cache-store", "hit");
        return served;
      }
    } catch {
      // A cache that cannot be read is not a reason to answer nothing: read and store as usual.
    }
  }

  // An unknown name used to be discovered only AFTER the scan: measured on production 23 Dec, a mistyped
  // `jobFunctionCategory=Software` cost a reader 10.0s to be told `unknown-job-function`. When this colo already holds the
  // full tree, the names can be checked against it before any scan runs. When it does not, the read has to happen anyway,
  // so nothing changes on a cold colo - this only removes the cost from the case that was pure waste.
  if ((p_category.length || p_section.length) && cache) {
    try {
      const fullUrl = new URL(url.toString());
      fullUrl.searchParams.delete("jobFunctionCategory");
      fullUrl.searchParams.delete("jobFunctionSection");
      const known = await cache.match(new Request(fullUrl.toString(), { method: "GET" }));
      if (known) {
        const tree = (await known.json()) as { categories?: { category?: string; sections?: { section?: string }[] }[] };
        const categories = new Set((tree.categories ?? []).map((c) => c.category).filter(Boolean) as string[]);
        const sections = new Set((tree.categories ?? []).flatMap((c) => (c.sections ?? []).map((s) => s.section)).filter(Boolean) as string[]);
        const unknownCategory = p_category.some((name) => !categories.has(name));
        const unknownSection = p_section.some((name) => !sections.has(name));
        if (unknownCategory || unknownSection) {
          return NextResponse.json({ ok: false, error: "unknown-job-function" }, { status: 422 });
        }
        // The tree the RPC would have scanned is already here, so the filtered answer is built from it instead of paying
        // the scan again (23 Dec). The RPC stays the reference: `the filtered answer matches the filtered read` compares
        // this path against it case by case, because two implementations of one rule is how the section filter diverged
        // between preview and production tonight. A cold colo still takes the read below.
        const filtered = ((tree.categories ?? []) as { category?: string; jobs?: number; sections?: { section?: string; jobs?: number }[] }[])
          .filter((c) => !p_category.length || p_category.includes(c.category as string))
          .map((c) => {
            const sections = (c.sections ?? []).filter((s) => !p_section.length || p_section.includes(s.section as string));
            // A category's jobs is its sections' total, recomputed for the sections that survived the filter - the same
            // arithmetic the RPC path applies to its own rows.
            return { category: c.category, jobs: sections.reduce((sum, s) => sum + Number(s.jobs ?? 0), 0), sections };
          })
          .filter((c) => c.sections.length > 0);
        if (!filtered.length) {
          return NextResponse.json({ ok: false, error: "unknown-job-function" }, { status: 422 });
        }
        return NextResponse.json(
          { ok: true, categories: filtered },
          { headers: { "Cache-Control": "public, s-maxage=600, stale-while-revalidate=300" } },
        );
      }
    } catch {
      // A cache that cannot be read is not a reason to reject a filter: fall through to the read.
    }
  }

  if (taxonomyStaticEnabled(getRuntimeEnv(JOB_FUNCTION_TAXONOMY_STATIC, env))) {
    const supabaseForSnapshot = getSupabaseAdminClient(env);
    // Per-colo cache for the static answer (23 Dec). The static path returns before the route's own cache below, so every
    // reader in every colo paid the one row read - measured 739-776ms of a 0.84-0.88s response. The row is the same for
    // everyone and changes only when the refresh writes it, so the answer is cacheable for the same 600 seconds the RPC
    // path uses.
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
    // A distinct key from the RPC path's `cacheKey` (same URL): the two answers carry different shapes (`taxonomy` and
    // `counts` here, a bare tree there), and one cache entry serving both would be a body the other path never wrote.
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
    // The reader path becomes the definition plus a counts snapshot. No scan, no RPC, and a complete answer when the
    // snapshot is missing - which is the whole point: 9.2-9.8s of GROUP BY for 19 categories that never change per reader.
    const base = curatedTree();
    const snapshotStarted = Date.now();
    let counts: FacetCountRow[] | null = null;
    let snapshotState = "missing";
    /** The snapshot row's own computed_at, carried onto the cached entry so a hit can tell whether the row has moved. */
    let snapshotComputedAt = "";
    if (supabaseForSnapshot) {
      try {
        // Bounded far below the old facets deadline: this is one row, and a slow snapshot is not a reason to make a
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

  // The credentials come from THIS request's context, not from process.env: a Pages secret is not in process.env in
  // the edge runtime, so a bare getSupabaseAdminClient() throws its missing-env error and the route answers 500 before
  // it ever reaches Postgres. Every other route that needs the admin client passes its env in the same way. Found on
  // live, 22 Dec: the flag went on, the endpoint 500'd in 80ms, and the picker fell back to categories-only.
  const supabase = getSupabaseAdminClient(env);
  if (!supabase) {
    return NextResponse.json({ ok: false, error: "unavailable" }, { status: 503 });
  }

  let data: unknown = null;
  let error: { code?: string; message?: string } | null = null;
  let timedOut = false;
  const rpcStarted = Date.now();
  try {
    const out = await withDeadline(
      Promise.resolve(
        (supabase as any).rpc(JOB_FUNCTION_FACETS_RPC, {
          p_category: p_category.length ? p_category : null,
          p_section: p_section.length ? p_section : null,
        }),
      ),
      FACETS_DEADLINE_MS,
    );
    data = out?.data ?? null;
    error = out?.error ?? null;
  } catch (err: any) {
    if (err instanceof FacetsDeadline) timedOut = true;
    else error = { code: "XX000", message: err?.message || String(err) };
  } finally {
    mark("facetsrpc", Date.now() - rpcStarted, timedOut ? "timeout" : error ? "error" : "ok");
  }

  if (timedOut) {
    // Not cached and not silent: a retry costs the reader two seconds, and the sheet keeps its flat list meanwhile.
    // The timeout answer carries the marks too: it is the one response where a reader most needs to know how long the
    // read actually took before it was cut off.
    return withMarks(NextResponse.json({ ok: false, error: "timeout" }, { status: 503, headers: { "Retry-After": "2" } }));
  }

  if (error) {
    // A missing function is the deployment order, not a fault: the sheet then shows categories only, which is what a
    // reader got before the static path was turned on. This branch is on the RPC path, so a reader only reaches it with
    // the flag off - which is why it says "a reader got" rather than "a reader gets".
    const missing = String(error?.code || "") === "PGRST202" || /could not find the function|does not exist/i.test(String(error?.message || ""));
    return NextResponse.json({ ok: false, error: missing ? "not deployed" : "unavailable" }, { status: missing ? 404 : 503 });
  }

  // A filter that matches nothing is not the same answer as "this category has no sections": the RPC's names are the
  // corpus's own ("Healthcare", "Software/Internet/AI"), so a caller that passes a display label ("Engineering &
  // Software") would otherwise read ok:true with an empty tree and show the reader nothing. Fail honestly instead.
  if ((p_category.length || p_section.length) && !((data ?? []) as unknown[]).length) {
    return NextResponse.json({ ok: false, error: "unknown-job-function" }, { status: 422 });
  }

  const mapStarted = Date.now();
  type Row = { category: string | null; section: string | null; pill: string | null; jobs: number | string };
  // A section's rows partition it: the null-pill row is the jobs that carry no pill, each pill row is the jobs that
  // carry that pill, and the section is their sum. `jobs` below holds the null-pill count only. Same rule as
  // `mergeCounts`, which serves the snapshot path.
  const byCategory = new Map<string, { category: string; jobs: number; sections: Map<string, { section: string; jobs: number; pills: { pill: string; jobs: number }[] }> }>();
  for (const row of (data ?? []) as Row[]) {
    if (!row.category || !row.section) continue;
    const jobs = Number(row.jobs) || 0;
    let cat = byCategory.get(row.category);
    if (!cat) {
      cat = { category: row.category, jobs: 0, sections: new Map() };
      byCategory.set(row.category, cat);
    }
    let sec = cat.sections.get(row.section);
    if (!sec) {
      sec = { section: row.section, jobs: 0, pills: [] };
      cat.sections.set(row.section, sec);
    }
    if (row.pill) {
      sec.pills.push({ pill: row.pill, jobs });
      sec.pills.sort((a, b) => b.jobs - a.jobs || a.pill.localeCompare(b.pill));
    } else {
      // The null-pill row is the no-pill count, not the section: it is summed with the pills below.
      sec.jobs = Math.max(sec.jobs, jobs);
    }
    cat.jobs += 0;
  }

  const out = [...byCategory.values()]
    .map((cat) => {
      const sections = [...cat.sections.values()]
        // No-pill count plus every pill: the rows partition the section, so neither half is the whole. A section with
        // no null-pill row is its pills (Product Marketing 439, VC/PE 13); one with both is their sum (Academic
        // Teaching 3,278 + 7,373 = 10,651). Reporting the null-pill count alone understated the second, and reporting
        // zero for the first said the section was empty over 439 live rows.
        .map((s) => ({ section: s.section, jobs: s.jobs + s.pills.reduce((sum, p) => sum + p.jobs, 0), pills: s.pills }))
        .sort((a, b) => b.jobs - a.jobs || a.section.localeCompare(b.section));
      return { category: cat.category, jobs: sections.reduce((sum, s) => sum + s.jobs, 0), sections };
    })
    .sort((a, b) => b.jobs - a.jobs || a.category.localeCompare(b.category));

  mark("facetsmap", Date.now() - mapStarted, `rows=${((data ?? []) as unknown[]).length}`);
  const response = NextResponse.json(
    { ok: true, categories: out },
    { headers: { "Cache-Control": "public, s-maxage=600, stale-while-revalidate=300" } }
  );

  // A successful read is stored so the next reader in this colo does not pay the scan. A failure never is: a blip must
  // not become the answer for the rest of the TTL.
  //
  // The write is AWAITED and its outcome is reported (22 Dec). Two measured reasons: a write nobody waits on is cancelled
  // when the response ends (the preview populated 2 of 3 same-URL pairs), and a write the cache REFUSES looks exactly
  // like a successful one, because `cache.put` resolves to undefined either way - the code caught and dropped that
  // rejection, so a cache that never stored anything read as healthy for as long as nobody counted. Awaiting costs a few
  // milliseconds on a cold read and nothing on a hit, and it is the only way this answer can say what happened.
  if (cache) {
    const storeStarted = Date.now();
    // The stored copy carries a header the Workers cache can honour: `stale-while-revalidate` is documented as not
    // supported by `cache.put`/`cache.match`, and a Cache-Control the cache reads as "do not store" makes the write a
    // silent 413. The client still receives the route's own header above, which is the one browsers and the CDN read.
    const cacheable = new Response(response.clone().body, {
      status: response.status,
      headers: { "Content-Type": "application/json", "Cache-Control": "public, max-age=600" },
    });
    let outcome = "stored";
    try {
      await cache.put(cacheKey, cacheable);
    } catch (err: any) {
      const status = err?.status ?? err?.code ?? "error";
      const message = String(err?.message ?? err).replace(/"/g, "'").slice(0, 80);
      outcome = `refused:${status}:${message}`;
      console.error("facets cache store refused", { outcome, key: cacheKey.url });
    }
    response.headers.set("x-cm-cache-store", outcome);
    mark("cachestore", Date.now() - storeStarted, outcome);
  }

  mark("app", Date.now() - startedAt);
  return withMarks(response);
}
