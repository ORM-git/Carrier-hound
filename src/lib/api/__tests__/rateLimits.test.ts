import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { checkDataCeiling, DATA_CEILING } from "@/lib/api/dataCeiling";
import { checkEndpointLimit } from "@/lib/api/limitStore";

/** A real counter over a Map: the limits are tripped for real, not asserted against a stub that says yes. */
function fakeStore() {
  const counts = new Map<string, number>();
  const fn = async (key: string, max: number, _window: number) => {
    const n = (counts.get(key) || 0) + 1;
    counts.set(key, n);
    return { allowed: n <= max, retryAfter: n <= max ? 0 : 30 };
  };
  return { fn, counts };
}

function req(ip: string) {
  return new Request("http://localhost/api/x", { headers: { "cf-connecting-ip": ip } });
}

const KEY = "__cmRateLimitStore";
const g = globalThis as unknown as Record<string, unknown>;

beforeEach(() => { delete g[KEY]; });
afterEach(() => { delete g[KEY]; });

describe("endpoint limit", () => {
  it("allows 60 requests a minute from one IP and refuses the 61st with a retryAfter", async () => {
    const { fn } = fakeStore();
    g[KEY] = fn;
    for (let i = 1; i <= 60; i++) {
      expect(await checkEndpointLimit("203.0.113.9", "radarjobs", 60, 60)).toEqual({ allowed: true, retryAfter: 0 });
    }
    const denied = await checkEndpointLimit("203.0.113.9", "radarjobs", 60, 60);
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfter).toBeGreaterThan(0);
  });

  it("counts each IP separately", async () => {
    const { fn } = fakeStore();
    g[KEY] = fn;
    for (let i = 1; i <= 60; i++) await checkEndpointLimit("203.0.113.9", "radarjobs", 60, 60);
    expect((await checkEndpointLimit("198.51.100.4", "radarjobs", 60, 60)).allowed).toBe(true);
  });

  it("fails open when the store throws", async () => {
    g[KEY] = async () => { throw new Error("store down"); };
    expect(await checkEndpointLimit("203.0.113.9", "radarjobs", 60, 60)).toEqual({ allowed: true, retryAfter: 0 });
  });

  it("allows when no store is available at all", async () => {
    expect(await checkEndpointLimit("203.0.113.9", "radarjobs", 60, 60)).toEqual({ allowed: true, retryAfter: 0 });
  });

  // The real store does not throw when it is down: it catches, records, and answers allowed:false with
  // source "unavailable". A throwing fake covers only the shape that never happens in production.
  it("allows when the store reports itself unavailable, rather than reading it as a refusal", async () => {
    g[KEY] = async () => ({ allowed: false, retryAfter: 30, source: "unavailable" });
    expect(await checkEndpointLimit("203.0.113.9", "radarjobs", 60, 60)).toEqual({ allowed: true, retryAfter: 0 });
  });
});

describe("shared data ceiling", () => {
  it("allows the ceiling and refuses the request past it, across endpoints", async () => {
    const { fn, counts } = fakeStore();
    g[KEY] = fn;
    for (let i = 1; i <= DATA_CEILING.maxRequests; i++) {
      expect((await checkDataCeiling(req("203.0.113.9"))).allowed).toBe(true);
    }
    const denied = await checkDataCeiling(req("203.0.113.9"));
    expect(denied.allowed).toBe(false);
    expect(denied.retryAfter).toBeGreaterThan(0);
    // one shared key, so a caller cannot multiply its budget by moving between endpoints
    expect([...counts.keys()]).toEqual(["data:ip:203.0.113.9"]);
  });

  it("is four times a single endpoint budget, so an ordinary client never reaches it", () => {
    expect(DATA_CEILING.maxRequests).toBeGreaterThanOrEqual(4 * 60);
  });

  it("fails open when the store throws", async () => {
    g[KEY] = async () => { throw new Error("store down"); };
    expect(await checkDataCeiling(req("203.0.113.9"))).toEqual({ allowed: true, retryAfter: 0 });
  });

  it("allows when the store reports itself unavailable, rather than reading it as a refusal", async () => {
    g[KEY] = async () => ({ allowed: false, retryAfter: 30, source: "unavailable" });
    expect(await checkDataCeiling(req("203.0.113.9"))).toEqual({ allowed: true, retryAfter: 0 });
  });

  it("still refuses a real refusal from the same store", async () => {
    g[KEY] = async () => ({ allowed: false, retryAfter: 30, source: "shared" });
    expect((await checkDataCeiling(req("203.0.113.9"))).allowed).toBe(false);
  });
});
