import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Owner, 19 Dec (via main), measured on build df70d4d23b2a: the page's own feed request went out with cookies only and
// no Authorization header, so the route resolved a signed-in Free reader as a guest - personalized false, comp_masked
// false on ZERO rows - while the identical request carrying the session's bearer came back personalized true with five
// open rows. A null from getSession() is not evidence of a guest (cold navigation, token refresh in flight), and the
// feed request now answers it the way the page's own bootstrap already does: read once, refresh once, then send.

const getSession = vi.fn();
const refreshSession = vi.fn();
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession, refreshSession } }),
}));

const { getLiveJobs } = await import("@/lib/jobs/service");

const feedBody = { jobs: [{ id: "a", title: "Engineer", comp_masked: false, company: "Acme" }], totalCount: 1 };

let calls: Array<{ url: string; headers: Record<string, string> }> = [];

beforeEach(() => {
  calls = [];
  getSession.mockReset();
  refreshSession.mockReset();
  vi.stubGlobal("fetch", vi.fn(async (url: any, init: any) => {
    calls.push({ url: String(url), headers: { ...((init?.headers as Record<string, string>) || {}) } });
    return new Response(JSON.stringify(feedBody), { status: 200, headers: { "content-type": "application/json" } });
  }));
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const feed = () => getLiveJobs({ page: 1, pageSize: 25, baseUrl: "http://x", sortBy: "match" } as any);

describe("the feed request carries the reader's session", () => {
  it("attaches the bearer when getSession answers, so the route can personalize", async () => {
    getSession.mockResolvedValue({ data: { session: { access_token: "tok-direct" } } });
    await feed();
    const api = calls.find((c) => c.url.includes("/api/jobs/"));
    expect(api, "the feed went to the API").toBeTruthy();
    expect(api!.headers.Authorization).toBe("Bearer tok-direct");
  });

  it("refreshes once and still attaches the bearer when getSession answers null", async () => {
    // The measured shape: cookies hold a valid session, getSession returns null, and the request used to go out bare.
    getSession.mockResolvedValue({ data: { session: null } });
    refreshSession.mockResolvedValue({ data: { session: { access_token: "tok-refreshed" } } });
    await feed();
    const api = calls.find((c) => c.url.includes("/api/jobs/"));
    expect(api!.headers.Authorization, "a null session is not a guest").toBe("Bearer tok-refreshed");
    expect(refreshSession).toHaveBeenCalledTimes(1);
  });

  it("sends no Authorization header at all for a real guest", async () => {
    // A guest carries no session cookie, so the guard returns before any auth read: no getSession, no refresh.
    vi.stubGlobal("document", { cookie: "theme=dark" });
    getSession.mockResolvedValue({ data: { session: null } });
    refreshSession.mockResolvedValue({ data: { session: null } });
    await feed();
    const api = calls.find((c) => c.url.includes("/api/jobs/"));
    expect(api!.headers.Authorization).toBeUndefined();
    expect(getSession, "a guest pays no auth read").not.toHaveBeenCalled();
    expect(refreshSession, "a guest pays no refresh").not.toHaveBeenCalled();
  });

  it("still reads and refreshes when a session cookie is present but the read finds nothing", async () => {
    vi.stubGlobal("document", { cookie: "sb-project-auth-token.0=chunk; theme=dark" });
    getSession.mockResolvedValue({ data: { session: null } });
    refreshSession.mockResolvedValue({ data: { session: { access_token: "tok-refreshed" } } });
    await feed();
    const api = calls.find((c) => c.url.includes("/api/jobs/"));
    expect(api!.headers.Authorization).toBe("Bearer tok-refreshed");
  });

  it("still sends the request when the refresh throws", async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    refreshSession.mockRejectedValue(new Error("refresh failed"));
    await feed();
    const api = calls.find((c) => c.url.includes("/api/jobs/"));
    expect(api, "a failed refresh does not stop the feed").toBeTruthy();
    expect(api!.headers.Authorization).toBeUndefined();
  });
});
