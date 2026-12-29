import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The route reads its credentials from the request context, and this suite is the reason that is pinned: on live
// (22 Dec) the flag went on and GET /api/jobs/job-functions answered 500 in 80ms, because the route built its admin
// client from process.env, where a Pages secret does not exist in the edge runtime. Nothing caught it: the route had
// no test of its own and the picker's hook treats any failure as "flag off", so the surface looked merely dark.
const h = vi.hoisted(() => ({
  env: {} as Record<string, string | undefined>,
  client: null as null | { url: string; key: string },
  rpcCalls: 0,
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
      // The whole-corpus count. No reader request may call it (row 321), so it only records that it was asked.
      rpc: async () => {
        h.rpcCalls += 1;
        return { data: [], error: null };
      },
    };
  },
}));

import { GET } from "../route";

const call = (qs = "") => GET(new Request(`https://careermonke.com/api/jobs/job-functions${qs}`));

const saved: Record<string, string | undefined> = {};
const KEYS = ["SUPABASE_SERVICE_ROLE_KEY", "SUPABASE_SERVICE_KEY", "NEXT_PUBLIC_SUPABASE_URL", "SUPABASE_URL"];

beforeEach(() => {
  h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true" };
  h.client = null;
  h.rpcCalls = 0;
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
  });

  it("answers 404 when the flag is off, so a caller cannot read an empty taxonomy as real", async () => {
    h.env = { SUPABASE_SERVICE_ROLE_KEY: "k" };
    const res = await call();
    expect(res.status).toBe(404);
    expect(h.client).toBeNull();
  });

});

describe("the facets answer is cached and bounded", () => {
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
    h.snapshotRows = [{ category: "Healthcare", section: "Healthcare IT", pill: null, jobs: 40 }];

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

});

describe("the static taxonomy path (23 Dec)", () => {
  const staticEnv = () => ({ JOB_FUNCTION_PILL_FILTER_ENABLED: "true", SUPABASE_SERVICE_ROLE_KEY: "k" });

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

  // Row 321: the count takes nine to eleven seconds, and one deploy setting decided whether a reader paid for it.
  it.each([undefined, "", "false", "true"])("never runs the whole-corpus count, whatever the deploy sets (%s)", async (setting) => {
    h.env = { ...staticEnv(), JOB_FUNCTION_TAXONOMY_STATIC: setting };
    h.snapshotRows = [{ category: "Healthcare", section: "Healthcare IT", pill: null, jobs: 40 }];
    const res = await call();
    expect(h.rpcCalls).toBe(0);
    expect(h.snapshotReads).toBe(1);
    const body = await res.json();
    expect(body.counts).toBe("snapshot");
    expect(body.categories.map((c: any) => [c.category, c.jobs])).toEqual([["Healthcare", 40]]);
  });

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

  // The gate has to be checkable from outside (23 Dec): a row that is present but stale looks identical to a fresh one
  // in the body, and the refresh that should have replaced it is the thing that fails silently. The mark says both the
  // size and the age, so one live read answers "is the snapshot real and current" without a database session.
  it("says in the header how many rows the snapshot carries and how old it is", async () => {
    h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true", SUPABASE_SERVICE_ROLE_KEY: "k" };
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

  // The snapshot read and the merge are the only two pieces of work in this handler a reader can wait on, and one mark
  // around the handler could only report their sum (29 Dec 2026). Both get their own clock, and the definition gets a
  // third, so a slow tree build cannot be read as a slow merge.
  it("times the snapshot read and the merge separately, so the header says which half the wait is in", async () => {
    h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true", SUPABASE_SERVICE_ROLE_KEY: "k" };
    h.snapshotRows = [
      { category: "Software/Internet/AI", section: "Backend Engineering", pill: null, jobs: 300 },
    ];
    h.snapshotComputedAt = new Date().toISOString();
    const res = await GET(new Request("http://localhost/api/jobs/job-functions?mark=stages"));
    expect(res.status).toBe(200);
    const timing = res.headers.get("server-timing") || "";
    expect(timing).toContain("facetsnapshot");
    expect(timing).toContain("taxdef");
    expect(timing).toContain("taxmerge");
    // The merge names its inputs and its output, so "0ms" cannot be a mark that silently did nothing.
    expect(timing).toMatch(/taxmerge;dur=\d+;desc="cats=\d+,counts=1,out=\d+"/);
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
    h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true", SUPABASE_SERVICE_ROLE_KEY: "k" };
    h.snapshotRows = productMarketing;
    const res = await GET(new Request("http://localhost/api/jobs/job-functions?sectiontotal=snapshot-pm"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(sectionOf(body, "Marketing", "Product Marketing")?.jobs).toBe(439);
    expect(body.categories.find((c: any) => c.category === "Marketing")?.jobs).toBe(439);
  }, 30000);

  it("the snapshot path sums both halves when the section has them (Academic Teaching 10,651)", async () => {
    h.env = { JOB_FUNCTION_PILL_FILTER_ENABLED: "true", SUPABASE_SERVICE_ROLE_KEY: "k" };
    h.snapshotRows = academicTeaching;
    const res = await GET(new Request("http://localhost/api/jobs/job-functions?sectiontotal=snapshot-at"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(sectionOf(body, "Education and Training", "Academic Teaching")?.jobs).toBe(10651);
    expect(body.categories.find((c: any) => c.category === "Education and Training")?.jobs).toBe(10651);
  }, 30000);

});

// The per-colo cache on the static path (23 Dec). The static answer returned before the route's own cache, so every
// reader in every colo paid the one row read: measured live, 739-776ms of a 0.84-0.88s response, and the row is the same
// for every reader. These cells pin the three things that make the cache safe rather than just faster: a repeat does not
// read the row again, a hit is the same shape as a fresh answer, and an entry whose snapshot has moved does not live out
// its 600s.
describe("the static answer is cached per colo (23 Dec)", () => {
  const staticEnv = () => ({ JOB_FUNCTION_PILL_FILTER_ENABLED: "true", SUPABASE_SERVICE_ROLE_KEY: "k" });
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

  // An entry of an older build at the plain URL is a bare tree, with no `taxonomy` and no `counts`.
  it("stores under its own key, so an entry of an older build is never served", async () => {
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
