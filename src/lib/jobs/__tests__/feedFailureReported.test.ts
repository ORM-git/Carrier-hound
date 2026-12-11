import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The feed path must fail blind in no direction.
 *
 * Two failures used to be indistinguishable from success or from a guest:
 * a session lookup that threw (the request then went out unauthenticated, so a
 * signed-in reader got the guest feed with no trace) and a personalized request
 * that threw (the reason was dropped into a null, with no line anywhere).
 *
 * These cases assert the DISTINCTION, not just that a report happened: a guest
 * whose session is simply absent must stay quiet, or the reporter would flood
 * with every anonymous page load and be worse than silence.
 */

const state = vi.hoisted(() => ({
  reports: [] as unknown[],
  sessionThrows: false,
  session: null as { access_token: string } | null,
}));

vi.mock("@/lib/monitoring/clientErrorReporter", () => ({
  reportClientError: (error: unknown) => { state.reports.push(error); },
}));

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: {
      getSession: async () => {
        if (state.sessionThrows) throw new Error("getSession exploded");
        return { data: { session: state.session } };
      },
    },
  }),
}));

import { getLiveJobs } from "@/lib/jobs/service";

const messages = () => state.reports.map((r) => (r instanceof Error ? r.message : String(r)));

beforeEach(() => {
  state.reports.length = 0;
  state.sessionThrows = false;
  state.session = null;
});

afterEach(() => {
  vi.unstubAllGlobals();
});

describe("a broken session lookup is reported as a lookup failure", () => {
  it("reports it instead of quietly serving the guest feed", async () => {
    state.sessionThrows = true;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ jobs: [], totalCount: 0 }), { status: 200 })));

    await getLiveJobs({ baseUrl: "http://t", sortBy: "match" });

    const reported = messages();
    expect(reported.some((m) => /session lookup failed/i.test(m))).toBe(true);
    expect(reported.some((m) => /getSession exploded/.test(m))).toBe(true);
  });

  it("stays quiet for a genuine guest, whose session is absent rather than thrown", async () => {
    state.sessionThrows = false;
    state.session = null;
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ jobs: [], totalCount: 0 }), { status: 200 })));

    await getLiveJobs({ baseUrl: "http://t", sortBy: "match" });

    expect(messages()).toEqual([]);
  });
});

describe("a personalized request that throws keeps its reason", () => {
  it("reports the stall guard's own message rather than a bare null", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("feed stall timeout"); }));

    await getLiveJobs({ baseUrl: "http://t", sortBy: "match" });

    expect(messages()).toContain("feed stall timeout");
  });

  it("does not report a caller abort as a failure", async () => {
    const controller = new AbortController();
    controller.abort(new Error("query changed"));
    vi.stubGlobal("fetch", vi.fn(async () => { throw new Error("aborted"); }));

    await getLiveJobs({ baseUrl: "http://t", sortBy: "match", signal: controller.signal });

    expect(messages().some((m) => /abort/i.test(m))).toBe(false);
  });
});
