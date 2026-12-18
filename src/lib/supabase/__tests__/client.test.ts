// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Owner report 13 Dec (Irfan Khan): a second tab lost a refresh-token race, @supabase/auth-js destroyed the stored
// session on the rejected refresh, and the tab that won was logged out with it. The browser client is created with a
// cross-tab lock so two tabs serialise their refreshes instead of racing.

const seen: { options?: any } = {};

vi.mock("@supabase/ssr", () => ({
  createBrowserClient: (_url: string, _key: string, options?: any) => {
    seen.options = options;
    return { auth: {} } as any;
  },
}));

beforeEach(() => {
  seen.options = undefined;
  delete (globalThis as any).__mockSupabaseClient;
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    NEXT_PUBLIC_SUPABASE_ANON_KEY: "anon-fake",
  });
  vi.resetModules();
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("browser Supabase client", () => {
  it("is created with a cross-tab refresh lock", async () => {
    const { createClient } = await import("@/lib/supabase/client");
    createClient();
    expect(typeof seen.options?.auth?.lock).toBe("function");
  });

  it("the lock runs the work under the Web Locks API when the browser has it", async () => {
    // The lock passes an options object now (it aborts its queued request when it stops waiting), so the fake takes
    // both call shapes: (name, cb) and (name, options, cb).
    const request = vi.fn(async (_name: string, a: unknown, b?: unknown) => {
      const cb = (typeof a === "function" ? a : b) as () => Promise<unknown>;
      return cb();
    });
    vi.stubGlobal("navigator", { ...globalThis.navigator, locks: { request } });
    const { createClient } = await import("@/lib/supabase/client");
    createClient();
    const lock = seen.options.auth.lock;
    await expect(lock("lock:sb-auth-token", 1000, async () => "refreshed")).resolves.toBe("refreshed");
    expect(request).toHaveBeenCalledTimes(1);
    expect(request.mock.calls[0][0]).toBe("lock:sb-auth-token");
  });

  it("runs the work unlocked when another tab holds the lock past the timeout", async () => {
    // A lock that rejected on timeout would turn a rare logout into a common one; the work runs anyway.
    const request = vi.fn(() => new Promise(() => {})); // never settles: another tab holds it (options ignored)
    vi.stubGlobal("navigator", { ...globalThis.navigator, locks: { request } });
    const { createClient } = await import("@/lib/supabase/client");
    createClient();
    const lock = seen.options.auth.lock;
    const work = vi.fn(async () => "refreshed-unlocked");
    await expect(lock("lock:sb-auth-token", 5, work)).resolves.toBe("refreshed-unlocked");
    expect(work).toHaveBeenCalledTimes(1);
  });

  it("the lock still runs the work in a browser without the Web Locks API", async () => {
    vi.stubGlobal("navigator", { ...globalThis.navigator, locks: undefined });
    const { createClient } = await import("@/lib/supabase/client");
    createClient();
    const lock = seen.options.auth.lock;
    await expect(lock("lock:sb-auth-token", 1000, async () => "refreshed")).resolves.toBe("refreshed");
  });
});
