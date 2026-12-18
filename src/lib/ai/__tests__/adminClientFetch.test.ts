import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// The seam this pins: a caller that wants to time the network round trip passes a CALLBACK, and the client that is
// built carries a fetch that reports to it. The callback rather than a fetch is the point - the recommended route has a
// standing negative control asserting it does no network I/O of its own, so the timed fetch has to be built where the
// client is built, not handed in by a route.
//
// Without this, a mark around "the network" could be wired to a client that ignores it: the mark would render, read
// zero, and look like a fast connection.
const captured = vi.hoisted(() => ({ opts: null as any }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: (_url: string, _key: string, opts: any) => {
    captured.opts = opts;
    return { from: () => ({}), auth: {} } as any;
  },
}));

import { getSupabaseAdminClient } from "@/lib/ai/serviceHandler";

describe("getSupabaseAdminClient", () => {
  beforeEach(() => {
    captured.opts = null;
    process.env.SUPABASE_SERVICE_ROLE_KEY = "service-key";
    process.env.NEXT_PUBLIC_SUPABASE_URL = "https://example.supabase.co";
  });
  afterEach(() => { delete process.env.SUPABASE_SERVICE_ROLE_KEY; });

  it("wraps global.fetch and reports its duration when given an onNet", async () => {
    const seen: number[] = [];
    getSupabaseAdminClient(undefined, true, { onNet: (ms) => seen.push(ms) });
    const carried = captured.opts?.global?.fetch;
    expect(carried, "the client must carry a wrapped fetch").toBeTypeOf("function");

    const realFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      await new Promise((r) => setTimeout(r, 40));
      return new Response("[]", { status: 200 });
    }) as unknown as typeof fetch;
    try {
      await carried("https://example.supabase.co/rest/v1/jobs");
    } finally {
      globalThis.fetch = realFetch;
    }
    expect(seen).toHaveLength(1);
    expect(seen[0], "the round trip must be reported").toBeGreaterThanOrEqual(30);
  });

  it("leaves the client exactly as it was when no onNet is passed", () => {
    getSupabaseAdminClient(undefined, true);
    expect(captured.opts?.global).toBeUndefined();
    expect(captured.opts?.auth).toEqual({ persistSession: false });
  });
});
