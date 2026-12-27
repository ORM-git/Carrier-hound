import { afterEach, describe, expect, it, vi } from "vitest";

/**
 * Owner report 9 Dec: a genuine Pro account got isPro:false from /api/jobs/recommended.
 * getServerEntitlement read the service key from process.env only; on the edge runtime the key
 * lives in the request context. These tests pin the lookup order and, above all, that the
 * entitlement answer for the same subscription row does not depend on where the key was found.
 */
const state = vi.hoisted(() => ({ ctxEnv: null as Record<string, any> | null, subscription: null as any }));

const createClient = vi.hoisted(() =>
  vi.fn(() => ({
    from: () => ({
      select: () => ({
        eq: () => ({
          order: () => ({
            limit: () => ({
              maybeSingle: async () => ({ data: state.subscription, error: null }),
            }),
          }),
        }),
      }),
    }),
  }))
);

vi.mock("@supabase/supabase-js", () => ({ createClient }));
// The request context reaches the module the way it does in production: through the symbol Cloudflare's runtime
// binds. A mock of @cloudflare/next-on-pages would also work, but importing that package here pulls in "server-only".
Object.defineProperty(globalThis, Symbol.for("__cloudflare-request-context__"), {
  configurable: true,
  get: () => (state.ctxEnv ? { env: state.ctxEnv } : undefined),
});

import { getServerEntitlement } from "../serverEntitlement";

const activePro = {
  status: "active",
  plan_id: "monthly",
  current_period_end: new Date(Date.now() + 7 * 86_400_000).toISOString(),
  grace_period_end: null,
};

const clearEnv = () => {
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.SUPABASE_SERVICE_KEY;
};

afterEach(() => {
  clearEnv();
  state.ctxEnv = null;
  state.subscription = null;
  createClient.mockClear();
});

describe("getServerEntitlement: where the service key is read from", () => {
  it("key in process.env: same answer as before (Pro)", async () => {
    state.subscription = activePro;
    process.env.SUPABASE_SERVICE_ROLE_KEY = "env-key";
    const res = await getServerEntitlement("user-1");
    expect(res.isPro).toBe(true);
    expect(res.status).toBe("active");
    expect(createClient).toHaveBeenCalledTimes(1);
  });

  it("key only in the request context: the same subscription still answers Pro", async () => {
    state.subscription = activePro;
    state.ctxEnv = { SUPABASE_SERVICE_ROLE_KEY: "ctx-key" };
    const res = await getServerEntitlement("user-1");
    expect(res.isPro).toBe(true);
    expect(res.status).toBe("active");
    expect(createClient).toHaveBeenCalledTimes(1);
  });

  it("process.env wins when both have a key", async () => {
    state.subscription = activePro;
    process.env.SUPABASE_SERVICE_ROLE_KEY = "env-key";
    state.ctxEnv = { SUPABASE_SERVICE_ROLE_KEY: "ctx-key" };
    await getServerEntitlement("user-1");
    expect(createClient).toHaveBeenCalledWith(expect.any(String), "env-key", expect.anything());
  });

  it("key in neither source: the same safe default as today, and no admin client is built", async () => {
    state.subscription = activePro;
    const res = await getServerEntitlement("user-1");
    expect(res.isPro).toBe(false);
    expect(res.status).toBe("none");
    expect(createClient).not.toHaveBeenCalled();
  });

  it("a genuinely free user is still free wherever the key came from", async () => {
    state.subscription = { status: "canceled", plan_id: "monthly", current_period_end: new Date(Date.now() - 86_400_000).toISOString(), grace_period_end: null };
    state.ctxEnv = { SUPABASE_SERVICE_ROLE_KEY: "ctx-key" };
    const res = await getServerEntitlement("user-1");
    expect(res.isPro).toBe(false);
  });

  it("no user id: the free default, no key needed", async () => {
    const res = await getServerEntitlement("");
    expect(res.isPro).toBe(false);
    expect(createClient).not.toHaveBeenCalled();
  });
});
