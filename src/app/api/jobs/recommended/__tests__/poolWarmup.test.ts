/**
 * SPEC 19 - the pool warm-up, and the three properties that make it worth having.
 *
 * The seam is the one the route's other tests already use: `getSupabaseAdminClient` returns
 * `globalThis.__mockSupabaseClient` in test, so the warm call and the handler's pool read land on the same fake and the
 * fake can record their order. Nothing here sleeps: the claim is that the warm is ISSUED before the pool read starts,
 * and a fake that records call order is the only thing that can show it.
 *
 * (a) a fresh isolate issues the warm at module load, before any pool read exists to be cut by the strict cap;
 * (b) exactly one warm per isolate, and a following request adds none - which is what fails if the warm is moved inside
 *     the handler, the placement change that would turn a cold start into a serial cost;
 * (c) a warm-up that rejects or throws does not fail the request path.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// The same two stubs the route's other tests carry: the Cloudflare request context does not exist in a node test, and
// `server-only` is a Next.js build-time guard with nothing to load here.
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("server-only", () => ({}));

type Step = "warm" | "read";

/** A client that records which kind of call was made, in order, and answers the smallest thing that keeps going. */
function recordingClient(steps: Step[], opts: { throwsOnWarm?: boolean; rejectsOnWarm?: boolean } = {}) {
  const proxy: any = new Proxy(
    {},
    {
      get(_target, prop) {
        if (prop === "then") return (resolve: (v: unknown) => void) => resolve({ data: [], error: null, count: 0 });
        if (prop === "select") {
          return (_cols?: unknown, selectOpts?: { head?: boolean }) => {
            if (selectOpts && selectOpts.head) {
              steps.push("warm");
              if (opts.throwsOnWarm) throw new Error("warm threw");
              if (opts.rejectsOnWarm) return { limit: () => Promise.reject(new Error("warm rejected")) };
              return proxy;
            }
            steps.push("read");
            return proxy;
          };
        }
        return () => proxy;
      },
    }
  );
  return {
    from: () => proxy,
    rpc: () => proxy,
    channel: () => proxy,
    auth: { getUser: async () => ({ data: { user: null }, error: null }) },
  };
}

const warmCount = (steps: Step[]) => steps.filter((s) => s === "warm").length;

beforeEach(() => {
  vi.resetModules();
});

afterEach(() => {
  delete (globalThis as any).__mockSupabaseClient;
  vi.resetModules();
});

describe("SPEC 19: the pool warm-up is issued at isolate start, not per request", () => {
  it("(a) a fresh isolate issues the warm at module load, before any pool read", async () => {
    const steps: Step[] = [];
    (globalThis as any).__mockSupabaseClient = recordingClient(steps);

    await import("../route");

    // The warm is the only thing that has happened: the module is loaded and no request has run, so the pool read
    // cannot have started yet. If the warm were issued inside the handler instead, this would be empty.
    expect(steps).toEqual(["warm"]);
  });

  it("(b) exactly one warm per isolate, and a following request adds none", async () => {
    const steps: Step[] = [];
    (globalThis as any).__mockSupabaseClient = recordingClient(steps);
    const route = await import("../route");
    expect(warmCount(steps)).toBe(1);

    // The response itself is not asserted here: the fake is the smallest client that lets the handler run, and the
    // page's own cells are elsewhere. What this pins is placement - a warm moved into the handler would make this 2.
    try {
      await route.GET(new Request("http://localhost/api/jobs/recommended?pageSize=25"));
    } catch {
      // A handler that cannot finish against a fake this thin still must not have warmed twice.
    }
    expect(warmCount(steps)).toBe(1);
  });

  it("(c) a warm-up that throws does not fail the caller, and one that rejects does not reject the request", async () => {
    const { warmSupabaseConnection } = await import("@/lib/ai/serviceHandler");

    (globalThis as any).__mockSupabaseClient = recordingClient([], { throwsOnWarm: true });
    expect(() => warmSupabaseConnection()).not.toThrow();
    expect(warmSupabaseConnection()).toBeNull();

    (globalThis as any).__mockSupabaseClient = recordingClient([], { rejectsOnWarm: true });
    await expect(warmSupabaseConnection()).resolves.toBeUndefined();

    // And with no client to warm there is nothing to do at all - the case every other route test is in.
    delete (globalThis as any).__mockSupabaseClient;
    expect(warmSupabaseConnection()).toBeNull();
  });
});
