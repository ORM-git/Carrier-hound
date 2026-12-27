// 18 Dec: the page-3 503 was not the scan. When the windowed scan came back short the relaxation ladder ran, cleared the
// reader's location filter, and issued the SAME deep anchor unfiltered - the one read at that position that costs seconds
// - with no abort signal, no withDbTiming and no bound but a between-rungs check a single query never returns to. These
// tests pin the two halves: a rung that cannot answer in the time left is dropped and the page keeps what the strict scan
// found, and a rung that does answer still fills the page.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { SEARCH_DEADLINE_ENV } from "@/lib/api/responseDeadline";

const state = vi.hoisted(() => ({ strictRows: [] as any[], rungRows: [] as any[], rungMode: "fill" as "fill" | "hang", strictReads: 0 }));

vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@supabase/supabase-js", () => {
  function from(table: string) {
    const chain: any[] = [];
    const b: any = new Proxy({}, {
      get(_t, prop) {
        if (prop === "then") return (res: any) => {
          if (!table.startsWith("jobs")) return Promise.resolve({ data: [], count: null, error: null }).then(res);
          // The rung and the tail are the only queries with the location filter cleared: that is the discriminator, not
          // the call order, because pre-work and hydration also read this table.
          const hasLocation = chain.some((c) => c[0] === "ilike" && c[1] === "location");
          if (hasLocation) state.strictReads += 1;
          if (!hasLocation) {
            if (state.rungMode === "hang") return new Promise(() => {});
            return Promise.resolve({ data: state.rungRows.map((r) => ({ ...r })), count: null, error: null }).then(res);
          }
          return Promise.resolve({ data: state.strictRows.map((r) => ({ ...r })), count: null, error: null }).then(res);
        };
        if (prop === "maybeSingle" || prop === "single") return async () => ({ data: null, error: null });
        return (...args: any[]) => { chain.push([String(prop), ...args]); return b; };
      },
    });
    return b;
  }
  const client = {
    auth: { getUser: async () => ({ data: { user: null }, error: { message: "invalid" } }) },
    from,
    rpc: async () => ({ data: { allowed: true, retry_after: 0, current_count: 1 }, error: null }),
  };
  return { createClient: () => client };
});

let GET: (r: Request) => Promise<Response>;
const prevBudget = process.env.SEARCH_QUERY_BUDGET_MS;
const prevDeadline = process.env[SEARCH_DEADLINE_ENV];

const row = (id: string, location: string) => ({
  id, title: "Mechanical Engineer", company: "Verified Employer", location,
  posted_at: "2026-12-16T10:00:00+00:00", created_at: "2026-12-16T10:00:00+00:00", first_seen_at: "2026-12-16T10:00:00+00:00",
  is_active: true, status: "active", source: "greenhouse", source_type: "ats", country_code: "IN",
  category: "engineering", job_type: "full-time", remote: false, verified: true, description: "",
});

beforeAll(async () => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
    NEXT_PUBLIC_BILLING_ENABLED: "true",
    __CAREERMONKE_LEGACY_RATE_LIMIT: "true",
    TIER_CONTINUATION_ENABLED: "true",
    SEARCH_QUERY_BUDGET_MS: "600",
    [SEARCH_DEADLINE_ENV]: "6000",
  });
  GET = (await import("@/app/api/jobs/search/route")).GET;
}, 30000);

beforeEach(() => {
  // A full window with two rows that survive the location match, so the scan comes back short and the ladder runs.
  state.strictRows = [
    row("j1", "Nashik, Maharashtra, India"),
    row("j2", "Nashik, Maharashtra, India"),
    ...Array.from({ length: 99 }, (_, i) => row(`m${i}`, "Mansfield, Massachusetts")),
  ];
  state.rungRows = Array.from({ length: 40 }, (_, i) => row(`r${i}`, "Mansfield, Massachusetts"));
  state.rungMode = "fill";
  state.strictReads = 0;
});

describe("a window that adds nothing new hands the page to the ladder", () => {
  // Found by instrumenting this route on this fixture (main, 20 Dec 2026): the page held ten cards made of two ids,
  // because the scan appended whatever a window returned. The fixture's cause is a mock answering the same rows for
  // every anchored read; the live shape of it is an anchor that does not advance, which is the duplicate-rows family.

  it("never puts the same job on the page twice", async () => {
    // The rung is dropped here so the page is the strict scan's own answer: before the guard this was ten rows made of
    // j1 and j2 five times over.
    state.rungMode = "hang";
    const body = await (await GET(new Request("http://localhost/api/jobs/search?page=1&pageSize=25&location=Nashik"))).json();
    const ids = (body.jobs as any[]).map((j) => String(j.id));
    expect(ids.length).toBe(2);
    expect(new Set(ids).size).toBe(ids.length);
  }, 20000);

  it("stops the scan after one read that adds nothing, instead of reading the same rows again", async () => {
    state.rungMode = "hang";
    await GET(new Request("http://localhost/api/jobs/search?page=1&pageSize=25&location=Nashik"));
    // One window brought the two rows; the next added nothing, and the scan stopped rather than trying the remaining
    // three of its five windows.
    expect(state.strictReads).toBe(2);
  }, 20000);

  it("hands the short page to the first rung rather than ending the list", async () => {
    // The stop is a handover: the page is short, so the ladder runs and fills it. A stop that ended the list here would
    // be the end-of-list state the owner rejected outright.
    const res = await GET(new Request("http://localhost/api/jobs/search?page=1&pageSize=25&location=Nashik"));
    const body = await res.json();
    expect(body.jobs.length).toBe(25);
    expect(body.hasNextPage).toBe(true);
    expect((body.relaxed?.rungs ?? []).length).toBeGreaterThan(0);
    // And the page it filled is still one card per job.
    const ids = (body.jobs as any[]).map((j) => String(j.id));
    expect(new Set(ids).size).toBe(ids.length);
  }, 20000);

  it("when the rungs are exhausted too, the short page keeps its relaxed labelling", async () => {
    // The merged behaviour, pinned here so a stop condition cannot quietly turn it into a plain short list.
    state.rungMode = "hang";
    const body = await (await GET(new Request("http://localhost/api/jobs/search?page=1&pageSize=25&location=Nashik"))).json();
    expect(body.jobs.length).toBeLessThan(25);
    expect(body.hasNextPage).toBe(true);
    expect(body.degraded).toBeUndefined();
  }, 20000);
});

describe("a relaxation rung runs under the scan's budget", () => {
  it("drops a rung that never answers and keeps the rows the strict scan found", async () => {
    state.rungMode = "hang";
    const started = Date.now();
    const res = await GET(new Request("http://localhost/api/jobs/search?page=1&pageSize=25&location=Nashik"));
    const elapsed = Date.now() - started;
    const body = await res.json();
    // The page is short and it carries rows: not an error page, not an empty page, and not a silent wait.
    expect(res.status).toBe(200);
    expect(body.jobs.length).toBeGreaterThan(0);
    expect(body.jobs.length).toBeLessThan(25);
    expect(body.degraded).toBeUndefined();
    // Dropped for budget, not out of rows: the walk is not over.
    expect(body.hasNextPage).toBe(true);
    // Answered by the scan's budget, not by the handler deadline.
    expect(elapsed).toBeLessThan(4000);
    // And the cut is named, in the body and in the header the monitors read (20 Dec). Live on 7ee39c80 this same shape
    // answered 200 with 22 rows and said nothing: no `partial`, no `partialReason`, no `x-cm-partial`. A reader got a
    // short page that looked like the end of the list, and the next identical read returned 25 rows.
    expect(body.partial).toBe(true);
    expect(body.partialReason).toBe("ladder");
    expect(res.headers.get("x-cm-partial")).toBe(body.partialReason);
  }, 20000);

  it("still fills the page from a rung that does answer", async () => {
    const res = await GET(new Request("http://localhost/api/jobs/search?page=1&pageSize=25&location=Nashik"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.jobs.length).toBe(25);
    expect(body.degraded).toBeUndefined();
    // The negative half of the new flag: a page the rung filled is not a cut, and a partial claim on every read would be
    // worth nothing. This is what a `ladderCutPage` that ignored the page's length would fail.
    expect(body.partial).toBeUndefined();
    expect(res.headers.get("x-cm-partial")).toBeNull();
    expect(body.emptyCut).toBeUndefined();
    expect(res.headers.get("x-cm-empty")).toBeNull();
    // The relaxed labelling the reader already had is unchanged: the rung that filled the page still says which filter
    // gave way, in the body and in the header.
    expect(body.relaxed.rungs).toContain("place");
    expect(res.headers.get("x-cm-relaxed")).toContain("place");
  }, 20000);
  it("does not claim another page when the scan found no position to continue from", async () => {
    // The strict scan matched nothing and the rung was dropped for budget. There is no cursor to ask with, so "no more
    // rows we can reach" is the truth; hasNextPage true here sends the page back for the same request forever.
    state.strictRows = [];
    state.rungMode = "hang";
    const res = await GET(new Request("http://localhost/api/jobs/search?page=1&pageSize=25&location=Nashik"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.jobs).toEqual([]);
    expect(body.nextCursor).toBeNull();
    expect(body.hasNextPage).toBe(false);
    // And it still says why: the walk was cut, not finished. This is the live shape with the rows taken away - nothing
    // to continue from, so the flag is the only thing between the reader and a page that reads as "no jobs".
    expect(body.partial).toBe(true);
    expect(body.partialReason).toBe("ladder");
    expect(res.headers.get("x-cm-partial")).toBe("ladder");
    // And the page that says "no jobs" says which path produced it, in a header a monitor can sweep without reading
    // bodies (23 Dec). Live, twice tonight, a cursor hop answered 200 with no rows and no cursor; the reader had no way
    // to tell a cut from an empty corpus, and neither did I without the body.
    expect(body.emptyCut).toBe("ladder");
    expect(res.headers.get("x-cm-empty")).toBe("ladder");
  }, 20000);

  it("a genuinely empty page carries no cut marker", async () => {
    // Nothing matched and nothing was cut: this is the one empty page that must stay undecorated, or the marker stops
    // meaning anything.
    state.strictRows = [];
    state.rungRows = [];
    const res = await GET(new Request("http://localhost/api/jobs/search?page=1&pageSize=25&location=Nashik"));
    const body = await res.json();
    expect(body.jobs).toEqual([]);
    expect(body.partial).toBeUndefined();
    expect(body.emptyCut).toBeUndefined();
    expect(res.headers.get("x-cm-partial")).toBeNull();
    expect(res.headers.get("x-cm-empty")).toBeNull();
  }, 20000);

  it("keeps the walk moving past rows the filter rejected, with a real cursor", async () => {
    // One raw row, rejected by the location match, so the page has no rows - but the scan did reach a position, and the
    // cursor for it exists. Claiming more is honest here only because there is somewhere to continue from.
    state.strictRows = [row("m0", "Mansfield, Massachusetts")];
    state.rungMode = "hang";
    const res = await GET(new Request("http://localhost/api/jobs/search?page=1&pageSize=25&location=Nashik"));
    const body = await res.json();
    expect(res.status).toBe(200);
    expect(body.jobs).toEqual([]);
    expect(typeof body.nextCursor).toBe("string");
    expect(body.nextCursor.length).toBeGreaterThan(0);
    expect(body.hasNextPage).toBe(true);
    // A cursor does not make the cut disappear: the page is short because the rung was dropped, and it says so.
    expect(body.partialReason).toBe("ladder");
  }, 20000);
});

afterAll(() => {
  if (prevBudget === undefined) delete process.env.SEARCH_QUERY_BUDGET_MS;
  else process.env.SEARCH_QUERY_BUDGET_MS = prevBudget;
  if (prevDeadline === undefined) delete process.env[SEARCH_DEADLINE_ENV];
  else process.env[SEARCH_DEADLINE_ENV] = prevDeadline;
});
