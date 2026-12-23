import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The route reads its credentials from the request context, and this suite is the reason that is pinned: on live
// (22 Dec) the flag went on and GET /api/jobs/job-functions answered 500 in 80ms, because the route built its admin
// client from process.env, where a Pages secret does not exist in the edge runtime. Nothing caught it: the route had
// no test of its own and the picker's hook treats any failure as "flag off", so the surface looked merely dark.
const h = vi.hoisted(() => ({
  env: {} as Record<string, string | undefined>,
  client: null as null | { url: string; key: string },
  rows: [] as any[],
  rpcError: null as any,
  rpcName: "",
  rpcArgs: null as any,
  rpcHangs: false,
  rpcCalls: 0,
  filterArgs: false,
  // The counts snapshot (23 Dec): the static path reads one row and never scans.
  snapshotRows: null as null | any[],
  snapshotComputedAt: null as null | string,
  snapshotError: null as any,
  snapshotReads: 0,
}));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: h.env }) }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: (url: string, key: string) => {
    h.client = { url, key };
    return {
      from: (table: string) => ({
        select: () => ({
          eq: () => ({
            maybeSingle: async () => {
              if (table !== "job_function_facet_snapshot") return { data: null, error: null };
              h.snapshotReads += 1;
              if (h.snapshotError) return { data: null, error: h.snapshotError };
              return { data: h.snapshotRows ? { rows: h.snapshotRows, computed_at: h.snapshotComputedAt } : null, error: null };
            },
          }),
        }),
      }),
      rpc: async (name: string, args: any) => {
        h.rpcCalls += 1;
        h.rpcName = name;
        h.rpcArgs = args;
        if (h.rpcHangs) return new Promise(() => {});
        if (h.rpcError) return { data: null, error: h.rpcError };
        // The reference implementation for the parity cell: the filter the function applies to its own rows. Off by
        // default so the cells written before the tree path keep the harness they were written against.
        if (!h.filterArgs) return { data: h.rows, error: null };
        const cats: string[] = args?.p_category ?? [];
        const secs: string[] = args?.p_section ?? [];
        const data = h.rows.filter(
          (r: any) => (!cats.length || cats.includes(r.category)) && (!secs.length || secs.includes(r.section)),
        );
        return { data, error: null };
      },
    };
  },
}));

import { GET } from "../route";
import { FACETS_DEADLINE_MS } from "@/lib/jobs/jobFunctionFacetsDeadline";

const rows = [
  { category: "Software", section: "Backend", pill: "Node.js", jobs: 120 },
  { category: "Software", section: "Backend", pill: null, jobs: 300 },
  { category: "Software", section: "Frontend", pill: "React", jobs: 90 },
  { category: "Software", section: "Frontend", pill: null, jobs: 150 },
];

const call = (qs = "") => GET(new Request(`https://careermonke.com/api/jobs/job-functions${qs}`));

const saved: Record<string, string | undefined> = {};
const KEYS = ["SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SERVICE_KEY", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL"];

beforeEach(() => {
  h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true" };
  h.client = null;
  h.rows = rows;
  h.rpcError = null;
  h.rpcName = "";
  h.rpcArgs = null;
  h.rpcHangs = false;
  h.rpcCalls = 0;
  h.filterArgs = false;
  h.snapshotRows = null;
  h.snapshotError = null;
  h.snapshotReads = 0;
  // Nothing in process.env: whatever the route needs has to come from the request context, which is what the edge
  // runtime gives it. A test that leaves the key in process.env would pass on the broken code.
  for (const k of KEYS) {
    saved[k] = process.env[k];
    delete process.env[k];
  }
});

afterEach(() => {
  for (const k of KEYS) {
    if (saved[k] === undefined) delete process.env[k];
    else process.env[k] = saved[k];
  }
});

describe("GET /api/jobs/job-functions", () => {
  it("reads the admin credentials from the request context, not process.env", async () => {
    h.env = {
      JOB_FUNCTION_PILL_FILTER_ENABLED: "true",
      NEXT_PUBLIC_SUPABASE_URL: "https://project.supabase.co",
      SUPABASE_SERVICE_ROLE_KEY: "service-key-from-request-context",
    };

    const res = await call();
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    // The client was built from the request's own env: the key the edge runtime actually has.
    expect(h.client).toEqual({ url: "https://project.supabase.co", key: "service-key-from-request-context" });
    expect(h.rpcName).toBe("job_function_facet_counts");
  });

  it("answers 404 when the flag is off, so a caller cannot read an empty taxonomy as real", async () => {
    h.env = { SUPABASE_SERVICE_ROLE_KEY: "k" };
    const res = await call();
    expect(res.status).toBe(404);
    expect(h.client).toBeNull();
  });

  it("reports a broken RPC as 503, not as a crash", async () => {
    h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true", SUPABASE_SERVICE_ROLE_KEY: "k" };
    h.rpcError = { code: "XX000", message: "boom" };
    const res = await call();
    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe("unavailable");
  });

  it("passes the requested category and section through, and returns sections with their pills", async () => {
    h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true", SUPABASE_SERVICE_ROLE_KEY: "k" };
    const res = await call("?jobFunctionCategory=Software&jobFunctionSection=Backend");
    const body = await res.json();

    expect(h.rpcArgs).toEqual({ p_category: ["Software"], p_section: ["Backend"] });
    expect(res.status).toBe(200);
    expect(body.categories).toHaveLength(1);
    const software = body.categories[0];
    expect(software.category).toBe("Software");
    // A section's jobs is its no-pill count PLUS its pills: the rows partition the section, so 300 with no pill and
    // 120 under Node.js is 420. Reading the null-pill row as the total answered 300 and understated it. The category is
    // the sum of its sections: Backend 420 + Frontend (150 + 90) 240 = 660.
    expect(software.jobs).toBe(660);
    const backend = software.sections.find((s: any) => s.section === "Backend");
    expect(backend.jobs).toBe(420);
    expect(backend.pills).toEqual([{ pill: "Node.js", jobs: 120 }]);
  });
});

describe("the facets answer is cached, bounded, and honest about a filter that matches nothing", () => {
  const makeCache = () => {
    const store = new Map<string, Response>();
    return {
      store,
      match: vi.fn(async (r: Request) => store.get(r.url)),
      put: vi.fn(async (r: Request, res: Response) => {
        store.set(r.url, res);
      }),
    };
  };
  let cache: ReturnType<typeof makeCache>;

  beforeEach(() => {
    cache = makeCache();
    vi.stubGlobal("caches", { default: cache });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("serves the next reader from the cache instead of paying the scan again", async () => {
    h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true", SUPABASE_SERVICE_ROLE_KEY: "k" };

    const first = await call();
    expect(first.status).toBe(200);
    expect(cache.put).toHaveBeenCalledTimes(1);

    // If the route read again, this empty answer would come back instead of the payload it already had.
    h.rows = [];
    const second = await call();
    const body = await second.json();

    expect(cache.match).toHaveBeenCalledTimes(2);
    expect(second.status).toBe(200);
    expect(body.categories).toHaveLength(1);
    expect(body.categories[0].category).toBe("Software");
    // One scan for two readers: the second answer came out of the store.
    expect(cache.put).toHaveBeenCalledTimes(1);
  });

  it("does not answer until the store has landed when nothing else will wait on it", async () => {
    // The harness gives no `ctx.waitUntil` (getRequestContext returns only env), which is the Pages case that made one
    // cold read in three populate the cache from the same colo (measured on the preview, 22 Dec).
    //
    // Gate rule 9: the write is held open by the test, not by a timer, so the answer cannot depend on how fast the
    // machine is. A route that fires and forgets resolves while the store is still pending; an awaiting route cannot
    // resolve until this test releases it. Nothing but the bug moves that result.
    let release!: () => void;
    let landed = false;
    cache.put = vi.fn(
      (r: Request, res: Response) =>
        new Promise<void>((resolve) => {
          release = () => {
            landed = true;
            cache.store.set(r.url, res);
            resolve();
          };
        }),
    );
    h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true", SUPABASE_SERVICE_ROLE_KEY: "k" };

    let answered = false;
    const pending = call().then((res) => {
      answered = true;
      return res;
    });
    // Let every microtask the route has queued run: an unawaited write has nothing left to wait for by now.
    await new Promise((r) => setTimeout(r, 20));

    expect(answered, "the route must not answer while the cache write is still in flight").toBe(false);
    expect(landed).toBe(false);

    release();
    const res = await pending;
    expect(res.status).toBe(200);
    expect(landed, "and the write it waited for actually landed").toBe(true);
  });

  it("stores a copy the Workers cache can honour, while the client keeps the route's own header", async () => {
    // `stale-while-revalidate` is documented as unsupported by `cache.put`/`cache.match`, and a Cache-Control the cache
    // reads as "do not store" turns the write into a silent 413. The stored copy carries `max-age`; the client still gets
    // the route's header. Remove the swap and the stored header assertion fails.
    h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true", SUPABASE_SERVICE_ROLE_KEY: "k" };

    const res = await call();

    const stored = cache.store.get("https://careermonke.com/api/jobs/job-functions");
    expect(stored, "the answer was stored").toBeTruthy();
    expect(stored!.headers.get("Cache-Control")).toBe("public, max-age=600");
    expect(res.headers.get("Cache-Control")).toBe("public, s-maxage=600, stale-while-revalidate=300");
  });

  it("says so when the cache refuses the write, instead of looking like it stored", async () => {
    // The defect that cost a night: `cache.put` resolves to undefined whether or not it stored, and the rejection was
    // caught and dropped, so a cache that never stored anything read as healthy. Remove the catch-and-report and this
    // cell reads `stored` on a refused write.
    cache.put = vi.fn(async () => {
      const err: any = new Error("response too large");
      err.status = 413;
      throw err;
    });
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true", SUPABASE_SERVICE_ROLE_KEY: "k" };
    try {
      const res = await call();

      expect(res.status).toBe(200);
      expect(res.headers.get("x-cm-cache-store")).toBe("refused:413:response too large");
      expect(res.headers.get("Server-Timing") || "").toContain("cachestore;dur=");
      expect(logged).toHaveBeenCalled();
    } finally {
      logged.mockRestore();
    }
  });

  it("marks a served answer as a hit", async () => {
    h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true", SUPABASE_SERVICE_ROLE_KEY: "k" };
    const first = await call();
    expect(first.headers.get("x-cm-cache-store")).toBe("stored");

    const second = await call();

    expect(second.headers.get("x-cm-cache-store")).toBe("hit");
  });

  it("leaves no deadline timer behind when the read answers first", async () => {
    // Rule 9: this fails when the clear is missing, and nothing else can move it. With the timer paired, a fast read
    // leaves nothing armed; remove the `clearTimeout` and this reads 1. Before 22 Dec the clear sat inside each settle
    // callback, which is why the lifecycle guard reported the timer as unpaired on the release head.
    vi.useFakeTimers();
    h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true", SUPABASE_SERVICE_ROLE_KEY: "k" };

    const res = await call();

    expect(res.status).toBe(200);
    expect(vi.getTimerCount(), "the deadline timer must not outlive the read it was guarding").toBe(0);
  });

  it("rejects an unknown filter name from the cached tree instead of paying the scan to find out", async () => {
    // Production, 23 Dec: a mistyped `jobFunctionCategory=Software` cost 10.0s to answer 422, because the name was only
    // checked after the whole taxonomy had been scanned. With the tree already in this colo's cache, the check costs
    // nothing. Rule 9: the RPC call count is what moves - remove the fast check and the second call scans again.
    h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true", SUPABASE_SERVICE_ROLE_KEY: "k" };
    const warm = await call();
    expect(warm.status).toBe(200);
    expect(h.rpcCalls).toBe(1);

    const res = await call("?jobFunctionCategory=NotARealCategory");

    // The scan count first: it is the defect this cell is named for. The status would pass on the old code too, ten
    // seconds and one wasted scan later.
    expect(h.rpcCalls, "no second scan for a name the cached tree already rules out").toBe(1);
    expect(res.status).toBe(422);
    expect((await res.json()).error).toBe("unknown-job-function");
  });

  it("still reads for a known name when the tree is not cached in this colo", async () => {
    // The tree path only answers where the tree is already held. On a cold colo the filter still costs the read, which is
    // the honest bound of this change rather than something the change hides.
    h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true", SUPABASE_SERVICE_ROLE_KEY: "k" };

    const res = await call("?jobFunctionCategory=Software");

    expect(res.status).toBe(200);
    expect(h.rpcCalls, "a cold colo still reads for a filtered request").toBe(1);
  });

  it("the filtered answer matches the filtered read, case by case", async () => {
    // The worker now answers a filtered request from the cached tree, and the RPC is the reference. Two implementations
    // of one rule drift silently - the section filter diverged between preview and production tonight and nobody could
    // tell which was right - so every case is compared as a whole body, not a count (gate rule 10).
    h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true", SUPABASE_SERVICE_ROLE_KEY: "k" };
    h.filterArgs = true; // the mocked read filters like the function it stands in for
    const cases = [
      "?jobFunctionCategory=Software",
      "?jobFunctionSection=Backend",
      "?jobFunctionCategory=Software&jobFunctionSection=Backend",
      "?jobFunctionCategory=Software&jobFunctionSection=Frontend",
      "?jobFunctionCategory=Software&jobFunctionSection=Nope",
      "?jobFunctionCategory=Nope",
    ];

    for (const qs of cases) {
      cache.store.clear(); // cold: the request takes the read, and the read is the reference
      const viaRead = await call(qs);
      const expected = await viaRead.json();

      // The cold read stored its own filtered answer under the filtered URL, so a plain hit would answer the second
      // call and the tree path would never run. Drop that entry: what is being compared is the tree path, not the cache.
      cache.store.delete(`https://careermonke.com/api/jobs/job-functions${qs}`);
      await call(); // warm the tree, so the same request is answered from it
      const viaTree = await call(qs);
      const actual = await viaTree.json();

      expect(actual, `filtered answer must match the filtered read for ${qs || "(no filter)"}`).toEqual(expected);
      expect(viaTree.status, `status must match for ${qs}`).toBe(viaRead.status);
    }
  });

  it("never stores a failed read: a blip must not become the answer for the whole TTL", async () => {
    h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true", SUPABASE_SERVICE_ROLE_KEY: "k" };
    h.rpcError = { code: "XX000", message: "boom" };

    const res = await call();

    expect(res.status).toBe(503);
    expect(cache.put).not.toHaveBeenCalled();
  });

  it("answers on its own deadline instead of sitting on the platform ceiling", async () => {
    h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true", SUPABASE_SERVICE_ROLE_KEY: "k" };
    h.rpcHangs = true;
    vi.useFakeTimers();

    const pending = call();
    await vi.advanceTimersByTimeAsync(FACETS_DEADLINE_MS + 10);
    const res = await pending;

    expect(res.status).toBe(503);
    expect((await res.json()).error).toBe("timeout");
    expect(res.headers.get("retry-after")).toBe("2");
    expect(cache.put).not.toHaveBeenCalled();
  });

  it("fails honestly when a filter matches nothing, instead of ok:true with an empty tree", async () => {
    h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true", SUPABASE_SERVICE_ROLE_KEY: "k" };
    h.rows = [];

    // The corpus's own names are "Healthcare", "Software/Internet/AI"; a display label is not one of them.
    const res = await call("?jobFunctionCategory=Engineering%20%26%20Software");
    const body = await res.json();

    expect(res.status).toBe(422);
    expect(body.ok).toBe(false);
    expect(body.error).toBe("unknown-job-function");
    expect(cache.put).not.toHaveBeenCalled();
  });

  it("still returns the filtered tree when the filter does match", async () => {
    h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true", SUPABASE_SERVICE_ROLE_KEY: "k" };

    const res = await call("?jobFunctionCategory=Software");
    const body = await res.json();

    expect(res.status).toBe(200);
    expect(body.ok).toBe(true);
    expect(body.categories).toHaveLength(1);
  });

  // The cold read's stages (23 Dec). A cold call costs 9.2-9.8s from a US colo and the only mark it carried was
  // `cachestore;dur=5` - the cheapest step. These cells pin that the RPC and the mapping now say what they cost, that
  // the total is reported, and that a timeout says so instead of leaving a reader to infer it from the wall time.
  it("reports where a cold read's time went: the RPC, the mapping and the total", async () => {
    h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true", SUPABASE_SERVICE_ROLE_KEY: "k" };
    const res = await GET(new Request("http://localhost/api/jobs/job-functions"));
    expect(res.status).toBe(200);
    const timing = res.headers.get("Server-Timing") ?? "";
    expect(timing).toMatch(/facetsrpc;dur=\d+;desc="ok"/);
    expect(timing).toMatch(/facetsmap;dur=\d+;desc="rows=\d+"/);
    expect(timing).toMatch(/app;dur=\d+/);
    // The marks describe the read; they must not change the answer.
    const body = await res.json();
    expect(body.ok).toBe(true);
    expect(Array.isArray(body.categories)).toBe(true);
  }, 30000);
});

describe("the static taxonomy path (23 Dec)", () => {
  const staticEnv = () => ({ JOB_FUNCTION_PILL_FILTER_ENABLED: "true", JOB_FUNCTION_TAXONOMY_STATIC: "true", SUPABASE_SERVICE_ROLE_KEY: "k" });

  // The whole point of the change: a cold colo stops running a GROUP BY over the jobs table for a 19-category payload
  // that is the same for every reader. Measured live 23 Dec: 9.2-9.8s per cold colo, and most colos are cold.
  it("serves the curated definition with no scan and no RPC at all", async () => {
    h.env = staticEnv();
    const res = await GET(new Request("http://localhost/api/jobs/job-functions"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(h.rpcCalls).toBe(0);
    expect(body.ok).toBe(true);
    expect(body.categories.length).toBe(19);
    expect(body.counts).toBe("none");
    expect(body.taxonomy.source).toContain("jobright");
    const software = body.categories.find((c: any) => c.category === "Software/Internet/AI");
    expect(software.sections.length).toBeGreaterThan(0);
    expect(software.sections[0].pills.length).toBeGreaterThan(0);
  }, 30000);

  it("decorates the definition with the counts snapshot and drops what has nothing behind it", async () => {
    h.env = staticEnv();
    h.snapshotRows = [
      { category: "Software/Internet/AI", section: "Backend Engineering", pill: null, jobs: 300 },
      { category: "Software/Internet/AI", section: "Backend Engineering", pill: "Backend Engineer", jobs: 120 },
      { category: "Healthcare", section: "Healthcare IT", pill: null, jobs: 40 },
    ];
    const res = await GET(new Request("http://localhost/api/jobs/job-functions"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.counts).toBe("snapshot");
    // Only the categories the snapshot counted survive, and only their counted sections.
    expect(body.categories.map((c: any) => c.category).sort()).toEqual(["Healthcare", "Software/Internet/AI"]);
    const software = body.categories.find((c: any) => c.category === "Software/Internet/AI");
    expect(software.sections).toHaveLength(1);
    expect(software.sections[0].section).toBe("Backend Engineering");
    // 300 with no pill plus the 120 under Backend Engineer: the snapshot's rows partition the section too.
    expect(software.sections[0].jobs).toBe(420);
    expect(software.sections[0].pills).toEqual([{ pill: "Backend Engineer", jobs: 120 }]);
    expect(h.rpcCalls).toBe(0);
  }, 30000);

  // The parity cell (23 Dec). The snapshot path and the live path are two aggregations over the same rows, and until
  // this existed nothing compared them: one set of cells pinned the writer's rows, another pinned the static path's
  // shape from a fixture, and neither asked whether the two answers agree. The discard is the same predicate on both
  // sides, so the ROW SETS match - but the fold after it is different code (the route's map loop against mergeCounts),
  // and agreement there is an assumption until something checks it. A snapshot that is fast and quietly wrong is worse
  // than an eleven-second page, because nobody looks again.
  it("answers the same tree as the live read for the same rows, field by field", async () => {
    const payload = [
      // The row the RPC returns for every active job the classifier has not placed: present in both, dropped by both.
      { category: null, section: null, pill: null, jobs: 40 },
      { category: "Software/Internet/AI", section: "Backend Engineering", pill: null, jobs: 500 },
      // Deliberately NOT in curated order by count, so an ordering difference cannot hide.
      { category: "Software/Internet/AI", section: "Backend Engineering", pill: "Python Engineer", jobs: 300 },
      { category: "Software/Internet/AI", section: "Backend Engineering", pill: "Backend Engineer", jobs: 100 },
      { category: "Software/Internet/AI", section: "Machine Learning & AI", pill: null, jobs: 200 },
      { category: "Software/Internet/AI", section: "Machine Learning & AI", pill: "AI Engineer", jobs: 200 },
      { category: "Healthcare", section: "Healthcare IT", pill: null, jobs: 50 },
      // A second null-pill row for the same section. The RPC never emits one, and that is exactly why it is here: a
      // section total is the MAX of its null-pill rows, not their sum, and with a single row per section the two rules
      // are indistinguishable - so a fold that summed them would pass a comparison that could not see the difference.
      { category: "Healthcare", section: "Healthcare IT", pill: null, jobs: 50 },
    ];

    h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true", SUPABASE_SERVICE_ROLE_KEY: "k" };
    h.rows = payload;
    const liveRes = await GET(new Request("http://localhost/api/jobs/job-functions?parity=live"));
    expect(liveRes.status).toBe(200);
    expect(h.rpcCalls).toBe(1);
    const live = (await liveRes.json()).categories;

    h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true", JOB_FUNCTION_TAXONOMY_STATIC: "true", SUPABASE_SERVICE_ROLE_KEY: "k" };
    h.rows = [];
    h.snapshotRows = payload;
    const snapshotRes = await GET(new Request("http://localhost/api/jobs/job-functions?parity=snapshot"));
    expect(snapshotRes.status).toBe(200);
    expect(h.rpcCalls).toBe(1); // unchanged: the static path ran no RPC of its own
    const snapshot = (await snapshotRes.json()).categories;

    // Field by field, in the order the reader receives them: a category, section or pill in a different place is a
    // different sheet even when the numbers agree.
    expect(snapshot).toEqual(live);
  }, 30000);

  // The gate has to be checkable from outside (23 Dec): a row that is present but stale looks identical to a fresh one
  // in the body, and the refresh that should have replaced it is the thing that fails silently. The mark says both the
  // size and the age, so one live read answers "is the snapshot real and current" without a database session.
  it("says in the header how many rows the snapshot carries and how old it is", async () => {
    h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true", JOB_FUNCTION_TAXONOMY_STATIC: "true", SUPABASE_SERVICE_ROLE_KEY: "k" };
    h.snapshotRows = [
      { category: "Software/Internet/AI", section: "Backend Engineering", pill: null, jobs: 300 },
      { category: "Healthcare", section: "Healthcare IT", pill: null, jobs: 40 },
    ];
    h.snapshotComputedAt = new Date(Date.now() - 3 * 60 * 1000).toISOString();
    const res = await GET(new Request("http://localhost/api/jobs/job-functions?mark=snapshot"));
    expect(res.status).toBe(200);
    const timing = res.headers.get("server-timing") || "";
    expect(timing).toContain("facetsnapshot");
    expect(timing).toMatch(/rows=2/);
    expect(timing).toMatch(/age=(3|4)m/);
    // And a missing row says so, rather than claiming a hit with no numbers behind it.
    h.snapshotRows = null;
    const missing = await GET(new Request("http://localhost/api/jobs/job-functions?mark=missing"));
    expect(missing.headers.get("server-timing") || "").toContain("facetsnapshot");
    expect(missing.headers.get("server-timing") || "").toContain("missing");
  }, 30000);

  it("validates a filter name against the definition, not against this hour's counts", async () => {
    h.env = staticEnv();
    h.snapshotRows = [{ category: "Healthcare", section: "Healthcare IT", pill: null, jobs: 40 }];
    const known = await GET(new Request("http://localhost/api/jobs/job-functions?jobFunctionCategory=Software%2FInternet%2FAI"));
    // A real category with nothing counted this hour is an empty answer, not an unknown name.
    expect(known.status).toBe(422);
    const unknown = await GET(new Request("http://localhost/api/jobs/job-functions?jobFunctionCategory=Engineering%20%26%20Software"));
    expect(unknown.status).toBe(422);
    expect((await unknown.json()).error).toBe("unknown-job-function");
  }, 30000);

  it("serves the definition when the snapshot read fails, instead of failing the sheet", async () => {
    h.env = staticEnv();
    h.snapshotError = { code: "42P01", message: "relation does not exist" };
    const res = await GET(new Request("http://localhost/api/jobs/job-functions"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.categories.length).toBe(19);
    expect(body.counts).toBe("none");
  }, 30000);
});

describe("a section's total is its no-pill count plus its pills (23 Dec)", () => {
  // Both wrong readings were live. Reading the null-pill row as the total understated every section that has both
  // halves (Academic Teaching: 3,278 no-pill + 6,493 + 880 = 10,651). Reading the pills alone reported the sections with
  // no null-pill row as empty over live jobs (Product Marketing 439, VC/PE 13, Environmental Protection 5).
  const productMarketing = [{ category: "Marketing", section: "Product Marketing", pill: "Product Marketing", jobs: 439 }];
  const academicTeaching = [
    { category: "Education and Training", section: "Academic Teaching", pill: null, jobs: 3278 },
    { category: "Education and Training", section: "Academic Teaching", pill: "K-12 Teaching", jobs: 6493 },
    { category: "Education and Training", section: "Academic Teaching", pill: "Higher Education Teaching", jobs: 880 },
  ];
  const sectionOf = (body: any, category: string, section: string) =>
    body.categories.find((c: any) => c.category === category)?.sections.find((s: any) => s.section === section);

  it("the snapshot path sums a section with no null-pill row (Product Marketing 439)", async () => {
    h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true", JOB_FUNCTION_TAXONOMY_STATIC: "true", SUPABASE_SERVICE_ROLE_KEY: "k" };
    h.snapshotRows = productMarketing;
    const res = await GET(new Request("http://localhost/api/jobs/job-functions?sectiontotal=snapshot-pm"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(sectionOf(body, "Marketing", "Product Marketing")?.jobs).toBe(439);
    expect(body.categories.find((c: any) => c.category === "Marketing")?.jobs).toBe(439);
  }, 30000);

  it("the snapshot path sums both halves when the section has them (Academic Teaching 10,651)", async () => {
    h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true", JOB_FUNCTION_TAXONOMY_STATIC: "true", SUPABASE_SERVICE_ROLE_KEY: "k" };
    h.snapshotRows = academicTeaching;
    const res = await GET(new Request("http://localhost/api/jobs/job-functions?sectiontotal=snapshot-at"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(sectionOf(body, "Education and Training", "Academic Teaching")?.jobs).toBe(10651);
    expect(body.categories.find((c: any) => c.category === "Education and Training")?.jobs).toBe(10651);
  }, 30000);

  it("the RPC path sums a section with no null-pill row (Product Marketing 439)", async () => {
    h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true", SUPABASE_SERVICE_ROLE_KEY: "k" };
    h.rows = productMarketing;
    const res = await GET(new Request("http://localhost/api/jobs/job-functions?sectiontotal=rpc-pm"));
    expect(res.status).toBe(200);
    expect(sectionOf(await res.json(), "Marketing", "Product Marketing")?.jobs).toBe(439);
  }, 30000);

  it("the RPC path sums both halves when the section has them (Academic Teaching 10,651)", async () => {
    h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true", SUPABASE_SERVICE_ROLE_KEY: "k" };
    h.rows = academicTeaching;
    const res = await GET(new Request("http://localhost/api/jobs/job-functions?sectiontotal=rpc-at"));
    expect(res.status).toBe(200);
    expect(sectionOf(await res.json(), "Education and Training", "Academic Teaching")?.jobs).toBe(10651);
  }, 30000);
});

// The per-colo cache on the static path (23 Dec). The static answer returned before the route's own cache, so every
// reader in every colo paid the one row read: measured live, 739-776ms of a 0.84-0.88s response, and the row is the same
// for every reader. These cells pin the three things that make the cache safe rather than just faster: a repeat does not
// read the row again, a hit is the same shape as a fresh answer, and an entry whose snapshot has moved does not live out
// its 600s.
describe("the static answer is cached per colo (23 Dec)", () => {
  const staticEnv = () => ({ JOB_FUNCTION_PILL_FILTER_ENABLED: "true", JOB_FUNCTION_TAXONOMY_STATIC: "true", SUPABASE_SERVICE_ROLE_KEY: "k" });
  const snapshotRows = () => [
    { category: "Software/Internet/AI", section: "Backend Engineering", pill: null, jobs: 300 },
    { category: "Software/Internet/AI", section: "Backend Engineering", pill: "Backend Engineer", jobs: 120 },
    { category: "Healthcare", section: "Healthcare IT", pill: null, jobs: 40 },
  ];
  const makeCache = () => {
    const store = new Map<string, Response>();
    return {
      store,
      match: vi.fn(async (r: Request) => store.get(r.url)),
      put: vi.fn(async (r: Request, res: Response) => {
        store.set(r.url, res);
      }),
      delete: vi.fn(async (r: Request) => store.delete(r.url)),
    };
  };
  let cache: ReturnType<typeof makeCache>;

  beforeEach(() => {
    cache = makeCache();
    vi.stubGlobal("caches", { default: cache });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("serves the next reader from the colo cache instead of paying the row read again", async () => {
    h.env = staticEnv();
    h.snapshotRows = snapshotRows();
    h.snapshotComputedAt = "2026-12-23T08:34:00.000Z";

    const first = await call();
    expect(first.status).toBe(200);
    expect(first.headers.get("x-cm-cache-store")).toBe("stored");
    expect(h.snapshotReads).toBe(1);

    // If the route read the row again, this empty snapshot would come back as the definition with no counts.
    h.snapshotRows = [];
    const second = await call();
    const body = await second.json();

    expect(second.status).toBe(200);
    expect(second.headers.get("x-cm-cache-store")).toBe("hit");
    // One row read for two readers: the second answer came out of the colo cache.
    expect(h.snapshotReads).toBe(1);
    expect(body.counts).toBe("snapshot");
  }, 30000);

  it("serves a hit that is the same shape as a fresh answer, counts field included", async () => {
    h.env = staticEnv();
    h.snapshotRows = snapshotRows();
    h.snapshotComputedAt = "2026-12-23T08:34:00.000Z";

    const freshRes = await call();
    const fresh = await freshRes.json();
    const hitRes = await call();
    const hit = await hitRes.json();

    // A hit, not a rebuild: without this the cell would pass on the code it is meant to test.
    expect(hitRes.headers.get("x-cm-cache-store")).toBe("hit");
    expect(hit.ok).toBe(true);
    expect(hit.counts).toBe("snapshot");
    expect(hit.taxonomy).toEqual(fresh.taxonomy);
    expect(hit.categories).toEqual(fresh.categories);
  }, 30000);

  // The condition on turning this on: a cached entry must not be able to outlive the snapshot row it came from. A hit
  // older than the revalidate window re-checks the row off the response path, and when computed_at has moved the entry
  // is dropped so the next reader rebuilds instead of the colo serving the old tree for the rest of its 600s.
  it("drops the entry when the snapshot row has moved, so the next reader rebuilds", async () => {
    h.env = staticEnv();
    h.snapshotRows = snapshotRows();
    h.snapshotComputedAt = "2026-12-23T08:34:00.000Z";
    await call();
    const key = [...cache.store.keys()][0];
    const stored = cache.store.get(key)!;
    const aged = new Headers(stored.headers);
    aged.set("x-cm-static-stored-at", String(Date.now() - 120_000));
    cache.store.set(key, new Response(await stored.text(), { status: 200, headers: aged }));

    // The refresh wrote a newer row while this colo held the old tree.
    h.snapshotComputedAt = "2026-12-23T10:34:00.000Z";
    await call();
    await vi.waitFor(() => expect(cache.delete).toHaveBeenCalledTimes(1), { timeout: 2000 });
    expect(cache.store.has(key)).toBe(false);

    const rebuilt = await call();
    expect(rebuilt.headers.get("x-cm-cache-store")).toBe("stored");
    // Two reads for three requests: the second was a hit, the third rebuilt after the drop.
    expect(h.snapshotReads).toBeGreaterThanOrEqual(2);
  }, 30000);

  it("keeps the entry when the row has not moved", async () => {
    h.env = staticEnv();
    h.snapshotRows = snapshotRows();
    h.snapshotComputedAt = "2026-12-23T08:34:00.000Z";
    await call();
    const key = [...cache.store.keys()][0];
    const stored = cache.store.get(key)!;
    const aged = new Headers(stored.headers);
    aged.set("x-cm-static-stored-at", String(Date.now() - 120_000));
    cache.store.set(key, new Response(await stored.text(), { status: 200, headers: aged }));

    await call();
    await new Promise((r) => setTimeout(r, 20));
    expect(cache.delete).not.toHaveBeenCalled();
    expect(cache.store.has(key)).toBe(true);
  }, 30000);

  // The static answer carries `taxonomy` and `counts`; the RPC path's entry at the same URL is a bare tree. One key for
  // both would let either path serve a body the other never wrote, which is the kind of mixed cache that only shows up
  // as a wrong field months later.
  it("stores under its own key, so the RPC path can never serve a static body", async () => {
    h.env = staticEnv();
    h.snapshotRows = snapshotRows();
    h.snapshotComputedAt = "2026-12-23T08:34:00.000Z";
    await call();

    const keys = [...cache.store.keys()];
    expect(keys).toHaveLength(1);
    expect(keys[0]).toContain("__cm_static=1");
    expect(keys[0]).not.toBe("https://careermonke.com/api/jobs/job-functions");
  }, 30000);

  it("still answers when the cache cannot be read, and says refused when it will not store", async () => {
    h.env = staticEnv();
    h.snapshotRows = snapshotRows();
    h.snapshotComputedAt = "2026-12-23T08:34:00.000Z";
    cache.match.mockRejectedValueOnce(new Error("cache down"));
    const readFailed = await call();
    expect(readFailed.status).toBe(200);
    expect((await readFailed.json()).counts).toBe("snapshot");

    // A fresh colo for the second half: the call above did store, so a hit here would never reach the write.
    cache.store.clear();
    cache.put.mockRejectedValueOnce(new Error("quota"));
    const storeRefused = await call();
    expect(storeRefused.status).toBe(200);
    expect(storeRefused.headers.get("x-cm-cache-store")).toBe("refused");
  }, 30000);

  // The gate this path was turned on under: an empty or stale snapshot must not replace good counts. A definition-only
  // answer is not cached at all, so one bad minute in a colo cannot become every reader's answer for the next 600s.
  it("never caches an answer with no counts, so a missing row cannot become the answer for the TTL", async () => {
    h.env = staticEnv();
    h.snapshotRows = null;
    const missing = await call();
    expect(missing.status).toBe(200);
    expect((await missing.json()).counts).toBe("none");
    expect(missing.headers.get("x-cm-cache-store")).toBe("empty");
    expect(cache.put).not.toHaveBeenCalled();
    expect(cache.store.size).toBe(0);

    // The row comes back and the next reader gets counts, not the definition it saw a minute earlier.
    h.snapshotRows = snapshotRows();
    h.snapshotComputedAt = "2026-12-23T08:34:00.000Z";
    const recovered = await call();
    expect((await recovered.json()).counts).toBe("snapshot");
    expect(recovered.headers.get("x-cm-cache-store")).toBe("stored");
  }, 30000);

  it("caches a filtered answer under its own filtered key", async () => {
    h.env = staticEnv();
    h.snapshotRows = snapshotRows();
    h.snapshotComputedAt = "2026-12-23T08:34:00.000Z";
    const filtered = "?jobFunctionCategory=Healthcare";
    await call(filtered);
    const keys = [...cache.store.keys()];
    expect(keys).toHaveLength(1);
    expect(keys[0]).toContain("jobFunctionCategory=Healthcare");
    expect(keys[0]).toContain("__cm_static=1");

    const again = await call(filtered);
    expect(again.headers.get("x-cm-cache-store")).toBe("hit");
    const body = await again.json();
    expect(body.categories.map((c: any) => c.category)).toEqual(["Healthcare"]);
  }, 30000);
});
