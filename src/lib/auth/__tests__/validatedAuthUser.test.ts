import { afterEach, describe, expect, it, vi } from "vitest";

// The /login auto-redirect must never trust a stale local session (security-tester repro,
// 6 Dec: an expired sb cookie bounced /login straight to /jobs so the form was unreachable).
// getValidatedAuthUser skips the local getSession() fast path and trusts only the
// server-validated getUser() answer.

const auth = {
  getSession: vi.fn(),
  getUser: vi.fn(),
  signOut: vi.fn(async () => ({ error: null })),
};
vi.mock("@/lib/supabase/client", () => ({ createClient: () => ({ auth }) }));

import { getValidatedAuthUser } from "../session";

describe("getValidatedAuthUser", () => {
  afterEach(() => {
    vi.clearAllMocks();
  });

  it("ignores a stale local session when the server rejects it", async () => {
    auth.getSession.mockResolvedValue({
      data: { session: { access_token: "stale", user: { id: "u-stale", email: "stale@example.test" } } },
      error: null,
    });
    auth.getUser.mockResolvedValue({ data: { user: null }, error: new Error("invalid JWT") });
    const user = await getValidatedAuthUser();
    expect(user).toBeNull();
    expect(auth.getSession).not.toHaveBeenCalled();
    expect(auth.getUser).toHaveBeenCalledTimes(1);
  });

  it("returns the server-validated user (refresh path) without reading the local session", async () => {
    auth.getSession.mockResolvedValue({ data: { session: null }, error: null });
    auth.getUser.mockResolvedValue({
      data: { user: { id: "u-ok", email: "ok@example.test", user_metadata: {} } },
      error: null,
    });
    const user = await getValidatedAuthUser();
    expect(user?.id).toBe("u-ok");
    expect(auth.getSession).not.toHaveBeenCalled();
  });

  it("returns null when the server check errors", async () => {
    auth.getUser.mockRejectedValue(new Error("network down"));
    const user = await getValidatedAuthUser();
    expect(user).toBeNull();
  });

  it("signs out a banned user returned by the server", async () => {
    auth.getUser.mockResolvedValue({
      data: {
        user: {
          id: "u-ban",
          email: "ban@example.test",
          banned_until: new Date(Date.now() + 3600_000).toISOString(),
          user_metadata: {},
        },
      },
      error: null,
    });
    const user = await getValidatedAuthUser();
    expect(user).toBeNull();
    expect(auth.signOut).toHaveBeenCalledTimes(1);
  });
});
