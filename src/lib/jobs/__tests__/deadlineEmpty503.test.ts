// @vitest-environment jsdom
/**
 * A 503 is not one failure, and the route names the one it is.
 *
 * The deadline fallback answers 503 with `degraded: "deadline-empty"` in the body and on `x-cm-degraded`
 * (deadlineFallback.ts:587, :770). The client read only the body's `error` string, so the name was thrown away and the
 * page painted the generic "temporary issue querying the jobs directory" for a read that had run out of time. Measured
 * live 24 Dec 2026 on a Pro session: 503 + 0 rows at 10,067ms, the identical request 25 seconds later 200 + 25 rows at
 * 3,539ms.
 */
import { beforeEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";

const answer = (status: number, body: any, headers: Record<string, string> = {}) => () =>
  Promise.resolve(new Response(JSON.stringify(body), { status, headers: { "content-type": "application/json", ...headers } }));

const call = () =>
  getLiveJobs({
    baseUrl: "http://localhost",
    sortBy: "match",
    page: 1,
    pageSize: 25,
    candidate: null,
    preferences: { roles: ["Frontend Developer"], country: "IN" } as any,
    countryCode: "IN",
    category: "software-internet-ai",
    jobType: "full-time",
  } as any);

describe("a 503 that names its own degradation", () => {
  beforeEach(() => vi.restoreAllMocks());

  it("keeps the deadline-empty name the route published in the body", async () => {
    let calls = 0;
    (globalThis as any).fetch = vi.fn(async () => {
      calls++;
      return answer(503, { error: "Jobs are taking too long right now. Please try again.", jobs: [], totalCount: null, degraded: "deadline-empty" })();
    });
    const res = await call();
    expect(calls).toBe(2);
    expect(res.isDegraded).toBe(true);
    expect(res.degradedReason).toBe("deadline-empty");
    expect(res.jobs).toHaveLength(0);
  }, 30000);

  it("keeps the name when only the x-cm-degraded header carries it", async () => {
    (globalThis as any).fetch = vi.fn(answer(503, { error: "Jobs are taking too long right now. Please try again.", jobs: [] }, { "x-cm-degraded": "deadline-empty" }));
    const res = await call();
    expect(res.degradedReason).toBe("deadline-empty");
  }, 30000);

  it("still leaves an unnamed 503 unnamed rather than inventing a reason", async () => {
    (globalThis as any).fetch = vi.fn(answer(503, { error: "upstream exploded", jobs: [] }));
    const res = await call();
    expect(res.isDegraded).toBe(true);
    expect(res.degradedReason ?? null).toBeNull();
  }, 30000);
});
