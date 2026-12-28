import { afterEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";

/**
 * A malformed filter param is the caller's error, and the search route says so with a 400. The service used to log it
 * and fall through to the public-preview query, which answers with a different, unranked list and no notice: the reader
 * gets rows they did not ask for and nothing on screen says the request was rejected. That is the silently-substituted
 * list, the same class as a failure painted as an empty market.
 *
 * The preview read is counted, not assumed: `createClient` is a fixture that records the attempt and throws, so a test
 * that only asserted "no rows" could pass while the fallback still ran.
 */
// The service reads a session token through createClient on every server call, so counting createClient would count
// that harmless read too. What must not happen is a data read: `from(...)` is the preview query.
const preview = vi.hoisted(() => ({ froms: [] as string[] }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getSession: async () => ({ data: { session: null } }) },
    from: (table: string) => {
      preview.froms.push(table);
      throw new Error("FIXTURE: the public-preview read must not run for a caller error");
    },
  }),
}));

afterEach(() => {
  vi.unstubAllGlobals();
  preview.froms.length = 0;
});

const callerError = (error: string) =>
  new Response(JSON.stringify({ error, jobs: [], totalCount: 0 }), { status: 400 });

describe("a 400 from the search route", () => {
  it("answers the caller error, never the public-preview list", async () => {
    const fetchMock = vi.fn(async () => callerError("Invalid industries"));
    vi.stubGlobal("fetch", fetchMock);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "newest" });

    // The preview read never ran: the reader is not shown a list they did not ask for. Asserted first, because a
    // later assertion could pass while the fallback still ran.
    expect(preview.froms).toEqual([]);
    // The caller error is the answer, not a fallback's rows and not a degraded market.
    expect(res.error).toBe("bad-request");
    expect(res.jobs).toEqual([]);
    expect(res.totalCount).toBeNull();
    // One attempt: a malformed request cannot succeed on a second one.
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("still routes an unknown category to its own surface", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ code: "UNKNOWN_CATEGORY", category: "quantum-chef" }), { status: 400 })
    );
    vi.stubGlobal("fetch", fetchMock);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "newest", category: "quantum-chef" });

    expect(res.error).toBe("unknown-category");
    expect(res.invalidCategory).toBe("quantum-chef");
    expect(preview.froms).toEqual([]);
  });

  it("keeps the empty card for a link with an unknown job-function category (row 463)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ code: "UNKNOWN_JOB_FUNCTION_CATEGORY", category: "Engineering" }), { status: 400 })
    ));

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "newest", jobFunctionCategory: "Engineering" });

    // An error here would render the failure block, which tells the reader to try again.
    expect(res.error).toBeUndefined();
    expect(res.isDegraded).toBeFalsy();
    expect(res.jobs).toEqual([]);
    expect(preview.froms).toEqual([]);
  });
});
