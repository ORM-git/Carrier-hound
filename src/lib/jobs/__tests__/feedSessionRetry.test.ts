import { afterEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";

// The session read that stamps the feed request's Authorization header can fail transiently. When it did, the
// request went out with no header, the route answered as a guest (it resolves identity from that header alone),
// and a signed-in reader got a page of rows with no scores. One retry on that path, and a guest answer when both
// attempts fail - a guest page is recoverable, a failed page is not.

let sessionCalls = 0;

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: async () => {
        sessionCalls += 1;
        // First call throws (the transient failure), every later call answers with a session.
        if (sessionCalls === 1) throw new Error("storage lock");
        return { data: { session: { access_token: "tok-session" } } };
      },
    },
  }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  sessionCalls = 0;
});

describe("the feed's session read", () => {
  it("retries a throwing session read and sends the token it gets", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ jobs: [], totalCount: 0 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await getLiveJobs({ baseUrl: "http://t", sortBy: "match" });

    expect(sessionCalls).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>).Authorization).toBe("Bearer tok-session");
  });
});

describe("the feed's session read, when it keeps failing", () => {
  it("sends without a token rather than failing the page, after exactly two attempts", async () => {
    sessionCalls = 0;
    vi.resetModules();
    vi.doMock("@/lib/supabase/client", () => ({
      createClient: () => ({
        auth: {
          getSession: async () => {
            sessionCalls += 1;
            throw new Error("storage lock");
          },
        },
      }),
    }));
    const { getLiveJobs: freshGetLiveJobs } = await import("@/lib/jobs/service");
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ jobs: [], totalCount: 0 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const result = await freshGetLiveJobs({ baseUrl: "http://t", sortBy: "match" });

    expect(sessionCalls).toBe(2);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const init = (fetchMock.mock.calls[0] as unknown as [string, RequestInit])[1];
    expect((init.headers as Record<string, string>).Authorization).toBeUndefined();
    expect(result.jobs).toEqual([]);
  });
});
