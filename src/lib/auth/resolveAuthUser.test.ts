/**
 * The rule these cells pin: a timeout is not a sign-out.
 *
 * `resolveAuthUser` answers three things - a user, `signed-out` when the auth server actually rejected the session, and
 * `unavailable` when the read ran out of time or failed at the transport. Every caller that redirects must redirect on
 * `signed-out` only. The last cells are the defect that motivated the module: before it, a slow network produced `null`,
 * and the profile page threw the reader at /login.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";

const authMock = {
  getSession: vi.fn(),
  refreshSession: vi.fn(),
  getUser: vi.fn(),
};

vi.mock("../supabase/client", () => ({
  createClient: () => ({ auth: authMock }),
}));

import { resolveAuthUser, AUTH_RESOLUTION_DEADLINE_MS } from "./session";

const user = { id: "u-1", email: "reader@example.com", user_metadata: {} } as any;

beforeEach(() => {
  vi.useFakeTimers();
  authMock.getSession.mockReset();
  authMock.refreshSession.mockReset();
  authMock.getUser.mockReset();
  authMock.refreshSession.mockResolvedValue({ data: { session: null } });
});

afterEach(() => {
  vi.useRealTimers();
});

describe("resolveAuthUser", () => {
  it("takes a local session without asking the auth server", async () => {
    authMock.getSession.mockResolvedValue({ data: { session: { user } } });
    const resolution = await resolveAuthUser();
    expect(resolution.status).toBe("user");
    expect(resolution.status === "user" && resolution.user.id).toBe("u-1");
    expect(authMock.getUser).not.toHaveBeenCalled();
  });

  it("falls through a refresh to getUser and answers with the user", async () => {
    authMock.getSession.mockResolvedValue({ data: { session: null } });
    authMock.getUser.mockResolvedValue({ data: { user }, error: null });
    const resolution = await resolveAuthUser();
    expect(resolution.status).toBe("user");
  });

  it("answers signed-out when the auth server rejects the session", async () => {
    authMock.getSession.mockResolvedValue({ data: { session: null } });
    authMock.getUser.mockResolvedValue({ data: { user: null }, error: new Error("Invalid Refresh Token") });
    const resolution = await resolveAuthUser();
    expect(resolution.status).toBe("signed-out");
  });

  it("answers unavailable, never signed-out, when the reads time out", async () => {
    authMock.getSession.mockResolvedValue({ data: { session: null } });
    // A refresh and a getUser that never answer: the shape of a cold load on a bad connection.
    authMock.refreshSession.mockReturnValue(new Promise(() => {}));
    authMock.getUser.mockReturnValue(new Promise(() => {}));
    const pending = resolveAuthUser();
    await vi.advanceTimersByTimeAsync(AUTH_RESOLUTION_DEADLINE_MS + 1);
    const resolution = await pending;
    expect(resolution.status).toBe("unavailable");
  });

  it("answers unavailable when the reads fail at the transport with no server answer", async () => {
    authMock.getSession.mockResolvedValue({ data: { session: null } });
    authMock.getUser.mockRejectedValue(new Error("fetch failed"));
    const pending = resolveAuthUser();
    // The retry gap between the two attempts is a real 600 ms sleep inside the deadline, so the clock has to move.
    await vi.advanceTimersByTimeAsync(AUTH_RESOLUTION_DEADLINE_MS + 1);
    const resolution = await pending;
    expect(resolution.status).toBe("unavailable");
  });
});
