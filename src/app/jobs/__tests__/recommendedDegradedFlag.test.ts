import { afterEach, describe, expect, it, vi } from "vitest";
import { getLiveJobs } from "@/lib/jobs/service";

vi.mock("@/lib/supabase/client", () => ({ createClient: () => { throw new Error("no client in test"); } }));

const run = async (body: unknown, headers: Record<string, string> = {}) => {
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(body), { status: 200, headers })));
  return getLiveJobs({ baseUrl: "http://t", sortBy: "match" });
};

describe("recommended path: degraded 200", () => {
  afterEach(() => { vi.unstubAllGlobals(); });
  it("degraded + empty list is the degraded state, named, and not an error (owner, 15 Dec, via main)", async () => {
    // A slow pool is not an outage: the page shows the state, keeps the rows it has and the cursor it holds. It used to
    // be handed a bare "degraded" error, which the page painted as "couldn't load more".
    const r = await run({ jobs: [], totalCount: 0, degraded: "pool-timeout" });
    expect(r.isDegraded).toBe(true);
    expect(r.degradedReason).toBe("pool-timeout");
    expect(r.error).toBeUndefined();
    expect(r.jobs).toHaveLength(0);
  });
  // Reversed on the owner's word, 11 Dec (QA live): a 200 that carries rows renders its rows, degraded or not.
  // The block is for zero rows. Previously a short degraded page counted as the retry state and painted the
  // failure UI over real rows, which is what QA screenshotted.
  it("degraded + a short partial list renders its rows, marked degraded, never the block", async () => {
    for (const n of [1, 13]) {
      const r = await run({ jobs: Array.from({ length: n }, (_, i) => ({ id: `j${i}`, title: "Marketing Manager", company: "Acme" })), totalCount: n, degraded: "pool-timeout" });
      expect(r.jobs).toHaveLength(n);
      // Owner, 14 Dec: isDegraded is set whenever the server answered degraded, rows or not. A degraded page that
      // carried 25 rows used to look like a normal list to the client, so nothing downstream could mark it.
      expect(r.isDegraded).toBe(true);
      expect(r.error).toBeUndefined();
    }
  });
  it("degraded + a full page still renders, and still says it was degraded", async () => {
    const jobs = Array.from({ length: 25 }, (_, i) => ({ id: `j${i}`, title: "Marketing Manager", company: "Acme" }));
    const r = await run({ jobs, totalCount: 1000, degraded: "pool-timeout" });
    // A full page is not a clean page: the answer still came from the degraded pool (owner, 14 Dec).
    expect(r.isDegraded).toBe(true);
    expect(r.error).toBeUndefined();
    expect(r.jobs).toHaveLength(25);
  });
  // Owner, 16 Dec: a degraded answer that carries rows has to name its cause, or the event it produces cannot be acted
  // on. Two things travel with it now: the reason, taken from the server's own header when the body did not name one,
  // and the route's own phase durations.
  it("carries the route's phase durations with a degraded answer, and only with one", async () => {
    const jobs = Array.from({ length: 25 }, (_, i) => ({ id: `j${i}`, title: "Marketing Manager", company: "Acme" }));
    const timing = "prepool;dur=81, pool;dur=8001, strict;dur=8020, total;dur=8100";
    const degraded = await run({ jobs, totalCount: 400, degraded: "pool-timeout" }, { "server-timing": timing });
    expect(degraded.serverTiming).toBe(timing);
    expect(degraded.degradedReason).toBe("pool-timeout");

    // A healthy answer carries no marks: the field exists to explain a degraded one, not to ride every response.
    const healthy = await run({ jobs, totalCount: 400 }, { "server-timing": timing });
    expect(healthy.serverTiming).toBeUndefined();
    expect(healthy.isDegraded).toBe(false);
  });

  it("names the reason from the server header when the body does not carry a name", async () => {
    const jobs = Array.from({ length: 25 }, (_, i) => ({ id: `j${i}`, title: "Marketing Manager", company: "Acme" }));
    // The shape that produced "degraded answer carried 25 rows: unnamed": degraded, but not by a string in the body.
    const r = await run({ jobs, totalCount: 400, degraded: true }, { "x-cm-degraded": "pool-timeout" });
    expect(r.isDegraded).toBe(true);
    expect(r.degradedReason).toBe("pool-timeout");
  });

  // Restated 20 Dec on a live read (build 2475223960ae). Owner, 14 Dec gave the notice to the deadline fallback and
  // left a pool fallback to mark its own rows; owner, 15 Dec then removed every marking from the card ("nothing is
  // written on a card to say a filter gave way - no pill, no label, no tooltip"). Since then a pool-timeout answer has
  // carried no signal at all: the response said x-cm-degraded, the page rendered as a normal list. Measured live: a
  // pool-timeout answer, 25 rows, five open, no notice. So the contract is now the one the reader can see: every
  // fallback that serves rows raises the notice, and the sentence stays the fallback's own.
  it("every fallback that serves rows raises the notice, the deadline one and the pool ones", async () => {
    const jobs = Array.from({ length: 25 }, (_, i) => ({ id: `j${i}`, title: "Marketing Manager", company: "Acme" }));
    const pool = await run({ jobs, totalCount: 400, degraded: "pool-timeout" });
    // Main, 15 Dec: the reason is NAMED here, not absent. The absence was not neutral: a degraded answer with rows
    // and no reason is what produced "degraded answer carried 25 rows: unnamed" on a real reader's page (Sentry
    // CAREERMONKE-9, 20:37, build 8e69cf9f), because the page reports that answer through
    // reportNonDeadlineDegradedAnswer, whose fallback name is "unnamed".
    expect(pool.widerSet, "a pool fallback with rows is silent on the page without this").toBe(true);
    expect(pool.degradedReason).toBe("pool-timeout");
    expect(pool.isDegraded).toBe(true);
    const cheap = await run({ jobs, totalCount: 400, degraded: "pool-timeout-fallback" });
    expect(cheap.widerSet).toBe(true);
    expect(cheap.degradedReason).toBe("pool-timeout-fallback");
    const deadline = await run({ jobs, totalCount: 400, degraded: "deadline-fallback" });
    expect(deadline.widerSet).toBe(true);
    expect(deadline.degradedReason).toBe("deadline-fallback");
    expect(deadline.isDegraded).toBe(true);
  });

  it("raises the notice for pool-timeout-empty, the shape that renders the couldn't-load panel (23 Dec)", async () => {
    // The empty shape is the one a reader actually sees as a failure: the pool expired and the cheap fallback found
    // nothing either. It was absent from NOTICE_DEGRADED_REASONS while its sibling `pool-timeout-fallback` was in it,
    // so this answer rendered as a blank feed with no explanation at all.
    const jobs = Array.from({ length: 25 }, (_, i) => ({ id: `j${i}`, title: "Marketing Manager", company: "Acme" }));
    const r = await run({ jobs, totalCount: 25, degraded: "pool-timeout-empty" });
    expect(r.isDegraded).toBe(true);
    expect(r.degradedReason).toBe("pool-timeout-empty");
    // The set is consulted only when a degraded answer CARRIES rows, and the real empty answer carries none - so today
    // this reason reaches the set and the notice gate never runs for it. That is why the cell proves the set entry with
    // a rows-carrying answer rather than pretending the empty shape can raise the notice: whether an empty page should
    // raise it too is a UI decision, not a set entry.
    expect(r.widerSet, "pool-timeout-empty must be a known notice reason").toBe(true);
    expect(r.error).toBeUndefined();
  });

  it("raises the notice when the reason arrives only on the header, and never on a healthy answer", async () => {
    const jobs = Array.from({ length: 25 }, (_, i) => ({ id: `j${i}`, title: "Marketing Manager", company: "Acme" }));
    // The shape Sentry caught: degraded, but the body names no reason. The header carries it, and the gate has to read
    // the same name the page reads, or the notice stays dark on exactly those answers.
    const headerOnly = await run({ jobs, totalCount: 400, degraded: true }, { "x-cm-degraded": "pool-timeout" });
    expect(headerOnly.degradedReason).toBe("pool-timeout");
    expect(headerOnly.widerSet).toBe(true);

    const healthy = await run({ jobs, totalCount: 400 }, { "x-cm-degraded": "pool-timeout" });
    expect(healthy.isDegraded).toBe(false);
    expect(healthy.widerSet).toBeUndefined();
  });
  it("healthy response is unchanged", async () => {
    const r = await run({ jobs: [{ id: "j1", title: "Marketing Manager", company: "Acme" }], totalCount: 1 });
    expect(r.isDegraded).toBe(false);
    expect(r.error).toBeUndefined();
    expect(r.jobs).toHaveLength(1);
  });
});

describe("recommended path: one retry for a degraded answer that cannot fill a page (owner report 9 Dec)", () => {
  afterEach(() => { vi.unstubAllGlobals(); });

  const queue = (bodies: unknown[]) => {
    const fn = vi.fn(async () => new Response(JSON.stringify(bodies.shift()), { status: 200 }));
    vi.stubGlobal("fetch", fn);
    return fn;
  };

  it("a pool-timeout 200 with no rows is not retried: it is a state, and one request is enough", async () => {
    // Reversed on the owner's word, 15 Dec, via main: the press must not be spent on a second request that a slow pool
    // cannot make succeed either. The reader keeps their rows, the cursor and the way forward; the answer names the state.
    const fetchMock = queue([
      { jobs: [], totalCount: 0, degraded: "pool-timeout" },
      { jobs: Array.from({ length: 25 }, (_, i) => ({ id: `j${i}`, title: "Marketing Manager", company: "Acme" })), totalCount: 400 },
    ]);
    const r = await getLiveJobs({ baseUrl: "http://t", sortBy: "match" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(r.jobs).toHaveLength(0);
    expect(r.isDegraded).toBe(true);
    expect(r.degradedReason).toBe("pool-timeout");
    expect(r.error).toBeUndefined();
  });

  it("a degraded empty answer costs exactly one request, and never becomes the anonymous error", async () => {
    const fetchMock = queue([
      { jobs: [], totalCount: 0, degraded: "pool-timeout" },
      { jobs: [], totalCount: 0, degraded: "pool-timeout" },
    ]);
    const r = await getLiveJobs({ baseUrl: "http://t", sortBy: "match" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(r.isDegraded).toBe(true);
    expect(r.degradedReason).toBe("pool-timeout");
    expect(r.error).toBeUndefined();
    expect(r.jobs).toHaveLength(0);
  });

  it("a degraded answer that carries rows renders them and is not retried", async () => {
    const fetchMock = queue([
      { jobs: Array.from({ length: 13 }, (_, i) => ({ id: `j${i}`, title: "Marketing Manager", company: "Acme" })), totalCount: 13, degraded: "pool-timeout" },
    ]);
    const r = await getLiveJobs({ baseUrl: "http://t", sortBy: "match" });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(r.jobs).toHaveLength(13);
    // Rows in hand means no block, but the answer was still degraded, so the flag is set (owner, 14 Dec).
    expect(r.isDegraded).toBe(true);
    expect(r.error).toBeUndefined();
  });

  it("403 is final: no retry", async () => {
    const fn = vi.fn(async () => new Response(JSON.stringify({ error: "forbidden" }), { status: 403 }));
    vi.stubGlobal("fetch", fn);
    const r = await getLiveJobs({ baseUrl: "http://t", sortBy: "match" });
    expect(fn).toHaveBeenCalledTimes(1);
    expect(r.error).toBe("forbidden");
  });
});
