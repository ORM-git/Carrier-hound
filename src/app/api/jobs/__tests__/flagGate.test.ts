import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The kill switch on a cold isolate, and the cost of reading it.
 *
 * The flag read now runs inside the route's own clock and is still awaited before anything is served: paused must
 * answer 503 before the handler runs, on the first request in a fresh isolate, and unpaused must still carry the
 * `flags` mark so the read can never hide from Server-Timing again (15 Dec: it cost 345ms to 1.7s invisibly).
 */
const runtimeFlagOn = vi.fn();
vi.mock("@/lib/flags/flagOverrides", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/flags/flagOverrides")>();
  return { ...actual, runtimeFlagOn: (...args: any[]) => runtimeFlagOn(...args) };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: {} }) }));
// The handler behind the gate is not what this test is about, and it needs a live database: stand it in.
const handlerRan = vi.fn();
// What the stubbed handler returns in Server-Timing. Empty by default: the real handler narrows its own marks to one
// coarse total for an anonymous reader, so a stub that speaks for it must not hand out per-phase names either.
let handlerTiming = "";
vi.mock("@/lib/monitoring/tracing", () => ({
  withRouteSpan: async (_route: string, _req: Request, _fn: () => Promise<Response>) => {
    handlerRan();
    const headers: Record<string, string> = { "content-type": "application/json" };
    if (handlerTiming) headers["server-timing"] = handlerTiming;
    return new Response(JSON.stringify({ ok: true }), { status: 200, headers });
  },
}));

const { GET: recommendedGET } = await import("@/app/api/jobs/recommended/route");
const { GET: searchGET } = await import("@/app/api/jobs/search/route");

const req = (url: string) => new Request(`http://localhost${url}`);

beforeEach(() => {
  runtimeFlagOn.mockReset();
  handlerRan.mockReset();
  handlerTiming = "";
});

describe("PLATFORM_JOBS_API_PAUSED on a cold isolate", () => {
  it("the feed answers 503 before its handler runs, and says so in Server-Timing", async () => {
    runtimeFlagOn.mockResolvedValue(true);
    const res = await recommendedGET(req("/api/jobs/recommended?page=1&pageSize=25"));
    expect(res.status).toBe(503);
    expect(((await res.json()) as any).error.code).toBe("platform_paused");
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(res.headers.get("server-timing")).toMatch(/flags;dur=\d+/);
    expect(handlerRan).not.toHaveBeenCalled();
    expect(runtimeFlagOn).toHaveBeenCalledWith("PLATFORM_JOBS_API_PAUSED");
  });

  it("search answers 503 before its handler runs, the same way", async () => {
    runtimeFlagOn.mockResolvedValue(true);
    const res = await searchGET(req("/api/jobs/search?q=engineer"));
    expect(res.status).toBe(503);
    expect(((await res.json()) as any).error.code).toBe("platform_paused");
    expect(res.headers.get("server-timing")).toMatch(/flags;dur=\d+/);
    expect(handlerRan).not.toHaveBeenCalled();
  });

  it("an unpaused platform serves, and an anonymous reader gets one coarse total", async () => {
    // Owner, 16 Dec: the phase names describe how the route is built, so only a reader whose session resolved sees
    // them. This harness stubs the handler, so every request here is anonymous; the resolved reader's marks (app,
    // flags, middleware, serialized) are pinned in recommended/__tests__/route.test.ts against the real handler.
    runtimeFlagOn.mockResolvedValue(false);
    const res = await recommendedGET(req("/api/jobs/recommended?page=1&pageSize=25"));
    expect(res.status).toBe(200);
    expect(handlerRan).toHaveBeenCalledTimes(1);
    const timing = res.headers.get("server-timing") || "";
    // The wrapper's fallback: a handler that reported nothing still gives an anonymous reader one coarse total.
    expect(timing).toMatch(/^total;dur=\d+$/);
  });

  it("leaves an anonymous reader's own coarse total alone instead of stacking a second one", async () => {
    runtimeFlagOn.mockResolvedValue(false);
    handlerTiming = "total;dur=42";
    const res = await recommendedGET(req("/api/jobs/recommended?page=1&pageSize=25"));
    expect(res.headers.get("server-timing")).toBe("total;dur=42");
  });

  it("keeps the middleware and serialisation marks away from an anonymous reader", async () => {
    // The same rule covers the post-handler marks: middleware names the layer, serialized and app name where route
    // work ends. A resolved reader keeps them (route.test.ts); an anonymous one gets the coarse total alone.
    runtimeFlagOn.mockResolvedValue(false);
    const withMiddleware = new Request("http://localhost/api/jobs/recommended?page=1&pageSize=25", {
      headers: { "x-cm-mw-ms": "17" },
    });
    const res = await recommendedGET(withMiddleware);
    const timing = res.headers.get("server-timing") || "";
    expect(timing).toMatch(/^total;dur=\d+$/);
    expect(timing).not.toContain("middleware;dur");
    // The mark is called `handler` since 28 Dec 2026 - it never measured serialization. Assert the name it has now, so
    // this cell keeps its meaning instead of passing because the old name disappeared.
    expect(timing).not.toContain("handler;dur");
    expect(timing).not.toContain("app;dur");
  });

  it("says nothing about middleware when the header is absent", async () => {
    runtimeFlagOn.mockResolvedValue(false);
    const res = await recommendedGET(req("/api/jobs/recommended?page=1&pageSize=25"));
    expect(res.headers.get("server-timing") || "").not.toContain("middleware;dur");
  });

  it("an unpaused search keeps its handler's response and timing", async () => {
    runtimeFlagOn.mockResolvedValue(false);
    const res = await searchGET(req("/api/jobs/search?q=engineer"));
    expect(res.status).toBe(200);
    const timing = res.headers.get("server-timing") || "";
    expect(timing).toMatch(/flags;dur=\d+/);
    // The same app/db split the cheap endpoints carry, so a slow search reads as one side or the other.
    expect(timing).toMatch(/db;dur=\d+/);
    expect(timing).toMatch(/app;dur=\d+/);
  });

  it("labels the search flags mark with the source the read paid for", async () => {
    // Owner, 17 Dec: the mark keeps its name and its duration, and the desc says which of three it was. Five of ten
    // cold samples cost 261-429ms with the shared copy configured, so the duration alone cannot say whether the GET
    // is slow, the key keeps missing, or the GET fails and falls through.
    runtimeFlagOn.mockImplementation(async (_flag: string, opts: any) => {
      opts?.onSource?.("cache-miss");
      return false;
    });
    const res = await searchGET(req("/api/jobs/search?q=engineer"));
    expect(res.headers.get("server-timing") || "").toMatch(/flags;dur=\d+;desc="cache-miss"/);
  });

  it("adds no desc when the read reported no source", async () => {
    // The environment kill switch answers before any read, and a read that threw reports nothing: the mark is then
    // exactly what it was before this diagnostic.
    runtimeFlagOn.mockResolvedValue(false);
    const res = await searchGET(req("/api/jobs/search?q=engineer"));
    const timing = res.headers.get("server-timing") || "";
    const flagsMark = timing.split(",").map((part) => part.trim()).find((part) => part.startsWith("flags;")) || "";
    expect(flagsMark).toMatch(/^flags;dur=\d+$/);
    expect(flagsMark).not.toContain("desc=");
    // And the page-wide claim holds again: on a path that made no read the `db` mark carries a duration and no count.
    // This assertion was narrowed on 21 Dec to accommodate a `q=0` the mark should never have emitted; the counter now
    // stays silent when it counted nothing, so the stronger claim is back and this cell guards it.
    expect(timing).not.toContain("desc=");
  });

  it("labels the paused answer too, so a 503 says what the read cost", async () => {
    runtimeFlagOn.mockImplementation(async (_flag: string, opts: any) => {
      opts?.onSource?.("db");
      return true;
    });
    const res = await searchGET(req("/api/jobs/search?q=engineer"));
    expect(res.status).toBe(503);
    expect(res.headers.get("server-timing") || "").toMatch(/flags;dur=\d+;desc="db"/);
  });
});
