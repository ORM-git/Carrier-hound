import { afterEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";

vi.mock("@/lib/supabase/client", () => ({ createClient: () => { throw new Error("no client in test"); } }));

/**
 * A malformed filter param is the page's own bug, not a transient failure. The route answers it 400, and a second
 * attempt sends the same malformed request - it cannot succeed, so the only things a retry buys are another request
 * and another tick of the reader's own rate-limit budget, spent on an answer we already have.
 *
 * The reader sees the same card either way. These two pin what the retry cost: exactly one request, and no tick of
 * the burst the reader would need for a request they actually made.
 */
const badRequest = (error: string) =>
  new Response(JSON.stringify({ error, jobs: [], totalCount: 0 }), { status: 400 });

const ok = (rows: number) =>
  new Response(JSON.stringify({ jobs: Array.from({ length: rows }, (_, i) => ({ id: `j${i}`, title: "Analyst", company: "Acme" })), totalCount: rows, hasNextPage: false }), { status: 200 });

const limited = (retryAfter: string) =>
  new Response(JSON.stringify({ error: "Rate limit exceeded. Please try again shortly." }), {
    status: 429,
    headers: { "Retry-After": retryAfter },
  });

afterEach(() => { vi.unstubAllGlobals(); });

describe("a 400 from the feed route costs one attempt", () => {
  it("sends exactly one request, and never a second", async () => {
    const fetchMock = vi.fn(async () => badRequest("Invalid industries"));
    vi.stubGlobal("fetch", fetchMock);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "match", isPro: true });

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.error).toBe("bad-request");
    expect(res.jobs).toEqual([]);
    // Not a rate limit and not a named read: nothing to promise and nothing to wait for.
    expect(res.retryAfterMs).toBeUndefined();
    expect(res.failureReason ?? null).toBeNull();
  });

  it("spends one tick of the reader's burst, not two", async () => {
    // The route's limiter counts one tick per request: three ticks for this reader. The first request is the
    // malformed one (400); two well-formed requests must then still be served, and only the fourth is refused.
    let budget = 3;
    const fetchMock = vi.fn(async () => {
      if (budget <= 0) return limited("30");
      budget -= 1;
      if (budget === 2) return badRequest("Invalid excluded skills");
      return ok(2);
    });
    vi.stubGlobal("fetch", fetchMock);

    const malformed = await getLiveJobs({ baseUrl: "http://t", sortBy: "match", isPro: true });
    expect(malformed.error).toBe("bad-request");
    // The reader is not told to wait for a request they did not make.
    expect(malformed.retryAfterMs).toBeUndefined();
    expect(malformed.error).not.toBe("rate-limited");
    expect(budget).toBe(2);

    const first = await getLiveJobs({ baseUrl: "http://t", sortBy: "match", isPro: true });
    const second = await getLiveJobs({ baseUrl: "http://t", sortBy: "match", isPro: true });
    expect(first.jobs).toHaveLength(2);
    expect(second.jobs).toHaveLength(2);

    // Only now, after three requests the reader actually made, is the burst spent.
    const third = await getLiveJobs({ baseUrl: "http://t", sortBy: "match", isPro: true });
    expect(third.error).toBe("rate-limited");
    expect(third.retryAfterMs).toBe(30_000);
  });
});
