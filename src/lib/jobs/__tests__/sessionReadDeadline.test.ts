import { afterEach, describe, expect, it, vi } from "vitest";
import { _setSessionReadTimeoutForTests, getLiveJobs, readSessionToken, SESSION_READ_TIMEOUT_MS } from "@/lib/jobs/service";

// Owner report 10-11 Dec: `await supabase.auth.getSession()` sat unbounded at the top of the feed request,
// before any fetch and before the stall guard starts, so a session read that never answered left the feed on
// skeletons with nothing on the wire. The route resolves entitlement server-side, so going on without a token
// is the correct answer to a read that does not come back.

const hang = () => new Promise<never>(() => {});

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: hang,
    },
  }),
}));

afterEach(() => {
  _setSessionReadTimeoutForTests(SESSION_READ_TIMEOUT_MS);
  vi.unstubAllGlobals();
});

describe("the feed does not wait on a session read that never answers", () => {
  it("readSessionToken gives up at the bound instead of hanging", async () => {
    const started = Date.now();
    const token = await readSessionToken(40);
    expect(token).toBeUndefined();
    expect(Date.now() - started).toBeLessThan(2000);
  });

  it("the feed request still goes out, without a bearer token", async () => {
    _setSessionReadTimeoutForTests(40);
    const fetchSpy = vi.fn(async () => new Response(JSON.stringify({ jobs: [], totalCount: 0 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchSpy);
    const result = await getLiveJobs({ baseUrl: "http://t", sortBy: "match" });
    expect(fetchSpy).toHaveBeenCalled();
    const init = (fetchSpy.mock.calls[0] as any[])[1] as any;
    expect(init?.headers?.Authorization).toBeUndefined();
    expect(result.jobs).toEqual([]);
  });
});
