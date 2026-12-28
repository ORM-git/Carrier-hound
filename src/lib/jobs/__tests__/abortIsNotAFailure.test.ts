import { afterEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";

vi.mock("@/lib/supabase/client", () => ({ createClient: () => { throw new Error("no client in test"); } }));

/**
 * A caller abort is the page changing its mind: a filter change or a re-render replaced the request it had in flight.
 * Read as a failure, it cost a second dead attempt and then painted "couldn't load jobs" over a list that was fine -
 * the reader's page was never broken, and the card they saw said it was.
 *
 * Both directions are asserted, because the fix must not silence the other one: an abort is only ours when OUR signal
 * fired. A rejection with the caller's signal still live came from somewhere else, and that failure keeps its path.
 */
const abortError = () => {
  const error = new Error("The operation was aborted.");
  error.name = "AbortError";
  return error;
};

afterEach(() => { vi.unstubAllGlobals(); });

describe("an abort is the caller changing its mind, not a failure of the feed", () => {
  it("records nothing and asks once when the caller's own signal fired", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(async () => {
      // The page aborts its own request (a filter change replaced it), and the fetch rejects the way a real one does.
      controller.abort("query changed");
      throw abortError();
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "match", isPro: true, signal: controller.signal });

    expect(res.aborted, "an aborted request was not marked as aborted").toBe(true);
    expect(res.isDegraded ?? false, "an aborted request was reported as a degraded feed").toBe(false);
    expect(res.error ?? null, "an aborted request was reported as a failure").toBeNull();
    expect(res.jobs).toEqual([]);
    expect(fetchMock, "an aborted request was retried").toHaveBeenCalledTimes(1);
  });

  it("an abort during the SECOND attempt is still not a failure", async () => {
    // The retry path: the first attempt answers a transient 503, so the route asks again - and the caller changes its
    // mind during that second request. This is the branch the catch guard exists for: the earlier aborted-signal check
    // has already passed by then, so without the guard the abort falls through to the degraded result.
    const controller = new AbortController();
    let attempts = 0;
    const fetchMock = vi.fn(async () => {
      attempts += 1;
      if (attempts === 1) return new Response(JSON.stringify({ error: "busy" }), { status: 503 });
      controller.abort("query changed");
      throw abortError();
    });
    vi.stubGlobal("fetch", fetchMock);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "match", isPro: true, signal: controller.signal });

    expect(res.aborted, "an abort during the retry was reported as a failure").toBe(true);
    expect(res.isDegraded ?? false, "an abort during the retry was reported as a degraded feed").toBe(false);
    expect(res.error ?? null, "an abort during the retry was reported as a failure").toBeNull();
    expect(fetchMock, "the retry did not happen, so this cell never reached the branch it tests").toHaveBeenCalledTimes(2);
  });

  it("still reports when the abort was not ours: the signal is live, so the failure stays loud", async () => {
    const controller = new AbortController();
    const fetchMock = vi.fn(async () => { throw abortError(); });
    vi.stubGlobal("fetch", fetchMock);

    const res = await getLiveJobs({ baseUrl: "http://t", sortBy: "match", isPro: true, signal: controller.signal });

    expect(res.aborted ?? false, "a foreign abort was swallowed as the caller's own").toBe(false);
    expect(res.error, "a rejection with a live signal was not reported").toBe("degraded");
    expect(fetchMock.mock.calls.length, "the failure path lost its retry").toBeGreaterThan(1);
  });
});
