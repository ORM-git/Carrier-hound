import { afterEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";

// The session read that stamps the feed request's Authorization header can fail transiently. When it did, the
// request went out with no header, the route answered as a guest (it resolves identity from that header alone),
// and a signed-in reader got a page of rows with no scores.
//
// The attempt is one read plus one refresh, and either failure of the read - a null answer or a throw - is answered
// by that same single refresh (keeper, 19 Dec: a throwing read used to be retried by the loop this replaced, and
// dropping the retry turned one transient throw into a tokenless page). Both tests keep their intent: recover the
// token when the recovery works, and answer as a guest rather than fail the page when it does not.

let sessionCalls = 0;
let refreshCalls = 0;

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: async () => {
        sessionCalls += 1;
        // The read throws (the transient failure). The recovery is the refresh, not a second read.
        throw new Error("storage lock");
      },
      refreshSession: async () => {
        refreshCalls += 1;
        return { data: { session: { access_token: "tok-refreshed" } } };
      },
    },
  }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  sessionCalls = 0;
  refreshCalls = 0;
});

describe("the feed's session read", () => {
  it("recovers a throwing session read with one refresh and sends the token it gets", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ jobs: [], totalCount: 0 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await getLiveJobs({ baseUrl: "http://t", sortBy: "match" });

    expect(sessionCalls).toBe(1);
    expect(refreshCalls).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok-refreshed");
  });
});

describe("the feed's session read, when it keeps failing", () => {
  it("sends without a token rather than failing the page, after one read and one refresh", async () => {
    sessionCalls = 0;
    refreshCalls = 0;
    vi.resetModules();
    vi.doMock("@/lib/supabase/client", () => ({
      createClient: () => ({
        auth: {
          getSession: async () => {
            sessionCalls += 1;
            throw new Error("storage lock");
          },
          refreshSession: async () => {
            refreshCalls += 1;
            throw new Error("storage lock");
          },
        },
      }),
    }));
    const { getLiveJobs: freshGetLiveJobs } = await import("@/lib/jobs/service");
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ jobs: [], totalCount: 0 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await freshGetLiveJobs({ baseUrl: "http://t", sortBy: "match" });

    expect(sessionCalls).toBe(1);
    expect(refreshCalls).toBe(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
    expect(result.jobs).toEqual([]);
  });
});
