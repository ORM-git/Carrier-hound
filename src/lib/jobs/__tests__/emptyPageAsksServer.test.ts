import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Owner report 11 Dec, signed in as Pro: /jobs?level=mid painted 0 cards after 18 s with no error state and
// no request of any kind in the network panel. The composed slice on the browser path was empty, so the page
// skipped every server call and showed a silent zero.
//
// The defect is the skipped request, so these tests pin the request: page one must ask the server search route
// before an empty page is allowed to stand. A page that has rows makes no such request, and a later page keeps
// its cursor walk.

const candidate = { headline: "Backend Engineer", skills: ["Node.js"], experience: [] } as any;
const preferences = { roles: ["Backend Engineer"], experienceLevel: "mid" } as any;

function uuid(n: number) {
  return `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
}

/** A PostgREST stand-in that answers every shape with the same rows, so a test only chooses "rows" or "none". */
function fakeClient(rows: any[]) {
  return {
    from(_table: string) {
      const b: any = {
        select() { return b; },
        eq() { return b; },
        neq() { return b; },
        in() { return b; },
        or() { return b; },
        is() { return b; },
        lt() { return b; },
        gt() { return b; },
        not() { return b; },
        gte() { return b; },
        lte() { return b; },
        order() { return b; },
        range() { return b; },
        limit() { return b; },
        then(res: any, rej: any) {
          return Promise.resolve({ data: rows, error: null, count: rows.length }).then(res, rej);
        },
      };
      return b;
    },
    rpc: async () => ({ data: null, error: null }),
    auth: {
      getUser: async () => ({ data: { user: null }, error: { message: "no session" } }),
      getSession: async () => ({ data: { session: { access_token: "tok" } }, error: null }),
    },
  };
}

const corpusRow = (n: number, title = "Warehouse Associate") => {
  const d = new Date(Date.UTC(2026, 10, 1) - n * 3600 * 1000).toISOString();
  return {
    id: uuid(n), title, company: `Company ${n}`, location: "Remote", category: "engineering",
    posted_at: d, created_at: d, is_active: true, status: "active", remote: true, verified: true,
  };
};

async function run(rows: any[], page: number) {
  (globalThis as any).__mockSupabaseClient = fakeClient(rows);
  const { getLiveJobs } = await import("@/lib/jobs/service");
  return getLiveJobs({ sortBy: "match", candidate, preferences, level: "mid", page, pageSize: 25 });
}

beforeEach(() => { vi.restoreAllMocks(); });
afterEach(() => { delete (globalThis as any).__mockSupabaseClient; vi.unstubAllGlobals(); });

describe("an empty page one asks the server instead of skipping the request", () => {
  it("asks /api/jobs/search with the same filters when the composed slice is empty", async () => {
    const fetchMock = vi.fn(async () =>
      new Response(JSON.stringify({ jobs: [{ id: uuid(900), title: "Data Engineer", company: "Acme", location: "Remote", category: "data", posted_at: new Date().toISOString() }], totalCount: 1 }), { status: 200 })
    );
    vi.stubGlobal("fetch", fetchMock);

    const res: any = await run([], 1);

    // The request is the point: without it the page renders a silent zero.
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const url = String((fetchMock.mock.calls as unknown as Array<[string]>)[0][0]);
    expect(url).toContain("/api/jobs/search");
    const params = new URL(url, "http://t").searchParams;
    expect(params.get("level")).toBe("mid");
    expect(params.get("sortBy")).toBe("match");
    expect(params.get("page")).toBe("1");
    // The server's rows are the answer, not the browser's empty slice.
    expect(res.jobs).toHaveLength(1);
    expect(res.jobs[0].id).toBe(uuid(900));
  });

  it("keeps the server's honest zero when the server has nothing either", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ jobs: [], totalCount: 0 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const res: any = await run([], 1);

    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(res.jobs).toHaveLength(0);
    expect(res.isDegraded).toBeFalsy();
  });

  it("makes no server request when the page already has rows", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ jobs: [], totalCount: 0 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    const res: any = await run([corpusRow(1, "Backend Engineer"), corpusRow(2, "Backend Engineer")], 1);

    expect(res.jobs.length).toBeGreaterThan(0);
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("leaves a later page to its cursor walk: an empty window there is not a skipped request", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ jobs: [], totalCount: 0 }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    await run([], 41);

    expect(fetchMock).not.toHaveBeenCalled();
  });
});
