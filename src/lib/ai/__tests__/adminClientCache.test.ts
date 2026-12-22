import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// 22 Dec 2026: the admin client was rebuilt on every call (and twice per search request). This cache is one client per
// (url, key) per isolate. It is NOT the latency fix - the page-1 statement runs in 0.406ms and the route's db mark reads
// ~750ms, so the cost is the hop - but the setup work belongs once per isolate, not once per request.
//
// What must not happen: a client built with an `onNet` callback being handed to the next caller (one request's
// instrument reporting another request's network time), or a client built for one env being reused for another.
const created = vi.hoisted(() => ({ count: 0, opts: [] as any[] }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: (_url: string, _key: string, opts: any) => {
    created.count += 1;
    created.opts.push(opts);
    return { id: created.count, from: () => ({}), auth: {} } as any;
  },
}));

import { getSupabaseAdminClient, _resetSupabaseAdminClientCache } from "@/lib/ai/serviceHandler";

beforeEach(() => {
  created.count = 0;
  created.opts = [];
  _resetSupabaseAdminClientCache();
  process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
});
afterEach(() => {
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
});

describe("the admin client is built once per isolate", () => {
  it("returns the same client for repeated calls with the same env", () => {
    const a = getSupabaseAdminClient(undefined, true);
    const b = getSupabaseAdminClient(undefined, true);
    expect(created.count, "one construction for two calls").toBe(1);
    expect(b).toBe(a);
  });

  it("builds a separate client per env, never borrowing another deployment's", () => {
    const a = getSupabaseAdminClient(undefined, true);
    const b = getSupabaseAdminClient({ SUPABASE_SERVICE_ROLE_KEY: "other-key" }, true);
    expect(created.count).toBe(2);
    expect(b).not.toBe(a);
    // And the first one is still the one served for its own env.
    expect(getSupabaseAdminClient(undefined, true)).toBe(a);
  });

  it("never caches a timed client: the callback belongs to the caller that passed it", () => {
    const seen: number[] = [];
    const timed = getSupabaseAdminClient(undefined, true, { onNet: (ms) => seen.push(ms) });
    // The timed client carries the wrapped fetch...
    expect(created.opts[0]?.global?.fetch).toBeTypeOf("function");
    // ...and a later plain call must NOT get it back, or that caller's traffic would report into `seen`.
    const plain = getSupabaseAdminClient(undefined, true);
    expect(plain).not.toBe(timed);
    expect(created.count).toBe(2);
    expect(created.opts[1]?.global?.fetch, "the plain client carries no instrument").toBeUndefined();
    // The plain one is the cached one from then on.
    expect(getSupabaseAdminClient(undefined, true)).toBe(plain);
    expect(created.count).toBe(2);
  });
});
