import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resolveSessionIdentity } from "@/lib/auth/sessionIdentity";

// The jobs page boots three loaders that each needed the signed-in user's id. They now share one
// resolution, so a cold load costs one auth lookup instead of one per loader. The shared promise is
// dropped as soon as it settles, so a later call can never return a stale identity.

const calls: string[] = [];

function clientWith(session: any, user: any = null) {
  return {
    auth: {
      getSession: async () => {
        calls.push("getSession");
        return { data: { session } };
      },
      getUser: async () => {
        calls.push("getUser");
        return { data: { user } };
      },
    },
  };
}

let mocked: any;
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => mocked,
}));

beforeEach(() => {
  // The sharing only exists in the browser: on the server the module is shared by every request.
  (globalThis as any).window = {};
});

afterEach(() => {
  calls.length = 0;
  delete (globalThis as any).window;
});

describe("resolveSessionIdentity", () => {
  it("concurrent callers share one resolution", async () => {
    mocked = clientWith({ user: { id: "u-1", email: "a@example.com" } });
    const [a, b, c] = await Promise.all([
      resolveSessionIdentity(),
      resolveSessionIdentity(),
      resolveSessionIdentity(),
    ]);
    expect(calls).toEqual(["getSession"]);
    expect(a).toEqual({ userId: "u-1", email: "a@example.com" });
    expect(b).toEqual(a);
    expect(c).toEqual(a);
  });

  it("falls back to getUser once when the session is not in memory", async () => {
    mocked = clientWith(null, { id: "u-2", email: "b@example.com" });
    const [a, b] = await Promise.all([resolveSessionIdentity(), resolveSessionIdentity()]);
    expect(calls).toEqual(["getSession", "getUser"]);
    expect(a.userId).toBe("u-2");
    expect(b.email).toBe("b@example.com");
  });

  it("resolves fresh on the next call, never a cached identity", async () => {
    mocked = clientWith({ user: { id: "u-1", email: "a@example.com" } });
    expect((await resolveSessionIdentity()).userId).toBe("u-1");

    mocked = clientWith({ user: { id: "u-3", email: "c@example.com" } });
    expect((await resolveSessionIdentity()).userId).toBe("u-3");
  });

  it("an explicit client is never shared", async () => {
    mocked = clientWith({ user: { id: "u-1", email: "a@example.com" } });
    const other = clientWith({ user: { id: "u-9", email: "z@example.com" } });
    const [a, b] = await Promise.all([resolveSessionIdentity(), resolveSessionIdentity(other)]);
    expect(a.userId).toBe("u-1");
    expect(b.userId).toBe("u-9");
  });

  it("on the server every call resolves for itself, never through module state", async () => {
    delete (globalThis as any).window;
    mocked = clientWith({ user: { id: "u-1", email: "a@example.com" } });

    const [a, b] = await Promise.all([resolveSessionIdentity(), resolveSessionIdentity()]);

    expect(calls).toEqual(["getSession", "getSession"]);
    expect(a.userId).toBe("u-1");
    expect(b.userId).toBe("u-1");
  });

  it("a failed resolution is null, not a throw", async () => {
    mocked = {
      auth: {
        getSession: async () => { throw new Error("network"); },
        getUser: async () => { throw new Error("network"); },
      },
    };
    expect(await resolveSessionIdentity()).toEqual({ userId: null, email: null });
  });
});
