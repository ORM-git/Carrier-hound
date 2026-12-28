import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readLiveJobById } from "@/lib/jobs/service";

/**
 * 28 Dec 2026. A Pro reader's detail read that fails used to fall through to the search read, which answers `masked`
 * for a row the tier cannot see - so a 500, a 503 and a 403 all arrived at the page as the same "withheld" state, and
 * the page drew "Details are locked" over a paying reader's own detail. `masked` means the server answered that this
 * row is withheld; a failed read answered nothing, and the two must not share a state.
 */
const session = { data: { session: { access_token: "tok" } } };
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    auth: { getSession: async () => session },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
  }),
}));

const json = (body: any) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });

beforeEach(() => { vi.unstubAllGlobals(); });
afterEach(() => { vi.unstubAllGlobals(); });

describe("a detail read that did not answer is not a lock", () => {
  it.each([500, 503])("a Pro viewer's %i answers unverified, never masked", async (status) => {
    const fetchMock = vi.fn(async (url: any) => {
      const u = String(url);
      if (u.includes("/api/jobs/pro")) return new Response(JSON.stringify({ error: "boom" }), { status });
      // The search fallback would answer masked for this row; it must not be what the page receives.
      return new Response(JSON.stringify({ error: "forbidden" }), { status: 403 });
    });
    vi.stubGlobal("fetch", fetchMock);

    const result = await readLiveJobById("job-1", true);

    expect(result.status, "a failed paid read arrived at the page as a withheld row").toBe("unverified");
    expect(fetchMock.mock.calls.map((c: any) => String(c[0])).some((u: string) => u.includes("/api/jobs/search")),
      "the failed read still fell through to the masking fallback").toBe(false);
  });

  it("a Pro viewer's 403 answers unverified too: the server's verdict disagrees with the client's own plan", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: "Pro subscription required" }), { status: 403 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await readLiveJobById("job-1", true);
    expect(result.status).toBe("unverified");
  });

  it("and a non-Pro viewer's refused read is still masked, which is the honest state there", async () => {
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ error: "forbidden" }), { status: 403 }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await readLiveJobById("job-1", false);
    expect(result.status).toBe("masked");
  });

  it("a successful paid read is still found", async () => {
    const fetchMock = vi.fn(async () => json({ job: { id: "job-1", title: "Architect", description: "Body text" } }));
    vi.stubGlobal("fetch", fetchMock);
    const result = await readLiveJobById("job-1", true);
    expect(result.status).toBe("found");
  });
});
