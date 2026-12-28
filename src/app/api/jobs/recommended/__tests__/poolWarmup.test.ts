/**
 * SPEC 19 - the pool warm-up, re-cut after #4090.
 *
 * The first version warmed against the injected fake client, and because the route calls the warm from its module body
 * that landed inside every suite importing the route: `sourcePolicyRoutes` saw four jobs reads where its cell pins
 * three, and a `jobs` read where only `jobs_public` should be. A module-scope side effect cannot be both real and
 * invisible to the suites that import the module, so it now does nothing in a test run at all.
 *
 * What that costs in testability is bought back by splitting the property in two, which is what this file does:
 *  - the CALL SITE is tested here by mocking the helper module and asserting the route invoked it once at import, and
 *    that a request afterwards adds none - the placement property, which is what fails if the warm moves into the
 *    handler;
 *  - the BEHAVIOUR (a HEAD issued, a rejection swallowed, a throwing client swallowed) is tested against
 *    `warmClientConnection` with a fake client, so no test run ever issues a real one.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const warmCalls = vi.hoisted(() => [] as number[]);

vi.mock("@/lib/ai/serviceHandler", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/ai/serviceHandler")>();
  return {
    ...actual,
    warmSupabaseConnection: () => {
      warmCalls.push(Date.now());
      return Promise.resolve();
    },
  };
});

// The same two stubs the route's other tests carry: the Cloudflare request context does not exist in a node test, and
// `server-only` is a Next.js build-time guard with nothing to load here.
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("server-only", () => ({}));

type Step = "warm" | "read";

/** A client that records which kind of call was made, in order, and answers the smallest thing that keeps going. */
function recordingClient(steps: Step[], opts: { throwsOnWarm?: boolean; rejectsOnWarm?: boolean; tables?: string[] } = {}) {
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
    from: (table: string) => {
      opts.tables?.push(table);
      return proxy;
    },
    rpc: () => proxy,
    channel: () => proxy,
    auth: { getUser: async () => ({ data: { user: null }, error: null }) },
  };
}

beforeEach(() => {
  warmCalls.length = 0;
  vi.resetModules();
});

afterEach(() => {
  delete (globalThis as any).__mockSupabaseClient;
  vi.resetModules();
});

describe("SPEC 19: the call site - one warm per isolate, at module load, never per request", () => {
  it("(a) importing the route invokes the warm exactly once", async () => {
    (globalThis as any).__mockSupabaseClient = recordingClient([]);
    await import("../route");
    expect(warmCalls).toHaveLength(1);
  });

  it("(b) a following request adds none", async () => {
    (globalThis as any).__mockSupabaseClient = recordingClient([]);
    const route = await import("../route");
    expect(warmCalls).toHaveLength(1);

    // The response is not asserted here: the fake is the smallest client that lets the handler run, and the page's own
    // cells are elsewhere. What this pins is placement - a warm moved into the handler would make this 2.
    try {
      await route.GET(new Request("http://localhost/api/jobs/recommended?pageSize=25"));
    } catch {
      // A handler that cannot finish against a fake this thin still must not have warmed twice.
    }
    expect(warmCalls).toHaveLength(1);
  });
});

describe("SPEC 19: the behaviour, exercised without a real client", () => {
  it("(c) the warm is a HEAD against the pool's table, and its failure never reaches the caller", async () => {
    // The real module, not this file's mock: the behaviour under test is the helper's own, and the mock above exists
    // only to observe the route's call site.
    const { warmClientConnection, warmSupabaseConnection } = await vi.importActual<
      typeof import("@/lib/ai/serviceHandler")
    >("@/lib/ai/serviceHandler");

    const steps: Step[] = [];
    const tables: string[] = [];
    await expect(warmClientConnection(recordingClient(steps, { tables }))).resolves.toBeUndefined();
    expect(steps).toEqual(["warm"]); // head: true - a connection, not a read of any row
    // And it warms the table the pool reads, not whichever table happened to be first in the client.
    expect(tables).toEqual(["jobs"]);

    const rejecting: Step[] = [];
    await expect(warmClientConnection(recordingClient(rejecting, { rejectsOnWarm: true }))).resolves.toBeUndefined();

    const throwing: Step[] = [];
    expect(warmClientConnection(recordingClient(throwing, { throwsOnWarm: true }))).toBeNull();

    // And the module-level entry point does nothing at all in a test run - the guard that keeps every importing
    // suite's read count honest, including the ones that inject a fake.
    (globalThis as any).__mockSupabaseClient = recordingClient([]);
    expect(warmSupabaseConnection()).toBeNull();
  });
});
