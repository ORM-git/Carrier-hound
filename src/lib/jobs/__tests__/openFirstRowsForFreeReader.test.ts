import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Owner, 19 Dec (via main): the pool path - the one a reader with a resume takes - builds its list in the browser and
// had no open rows, so a signed-in Free reader saw every card masked (measured on 1618c5854024, cmwalk1610: 75 of 75,
// then 250 of 250). This holds the helper that fixes it: it asks with the reader's own query (never with ids), it
// never runs for Pro or a guest, it merges only the fields an open card renders, and it fails soft.

const getSession = vi.fn();
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession } }),
}));

const { openFirstRowsForFreeReader } = await import("@/lib/jobs/service");

const row = (id: string) => ({
  id,
  title: `Job ${id}`,
  company: "Verified Employer",
  location: "",
  salary: "",
  description: "",
  applyUrl: "",
  comp_masked: true,
}) as any;

const params = () => new URLSearchParams({ q: "backend", page: "1", pageSize: "5" });

beforeEach(() => {
  getSession.mockReset();
  getSession.mockResolvedValue({ data: { session: { access_token: "tok" } } });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("openFirstRowsForFreeReader", () => {
  it("a Pro reader makes no request at all", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const jobs = [row("a")];
    await openFirstRowsForFreeReader(jobs, params(), { isPro: true, signedIn: true });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(jobs[0].comp_masked).toBe(true);
  });

  it("a guest makes no request at all", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    const jobs = [row("a")];
    await openFirstRowsForFreeReader(jobs, params(), { isPro: false, signedIn: false });
    expect(fetchMock).not.toHaveBeenCalled();
    expect(jobs[0].comp_masked).toBe(true);
  });

  it("asks with the reader's own query, never with ids", async () => {
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ jobs: [] }) });
    vi.stubGlobal("fetch", fetchMock);
    await openFirstRowsForFreeReader([row("a")], params(), { isPro: false, signedIn: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toContain("/api/jobs/search?");
    expect(String(url)).toContain("q=backend");
    expect(String(url)).not.toContain("ids=");
    expect((init as any).headers.Authorization).toBe("Bearer tok");
  });

  it("opens a server-open row wherever it sits on the page, not only in the first five", async () => {
    // The server ranks the query its own way; the browser ranks it another. Matching only the first five of this page
    // against the server's five opened nothing when the two disagreed (keeper, 19 Dec), so the merge is whole-page.
    const page = Array.from({ length: 12 }, (_, i) => row(`r${i + 1}`));
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        jobs: [
          { id: "r7", company: "Seventh Corp", location: "Pune, India", salary: "INR 9L", comp_masked: false },
          { id: "r11", company: "Eleventh Corp", location: "Delhi, India", salary: "INR 7L", comp_masked: false },
        ],
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    await openFirstRowsForFreeReader(page, params(), { isPro: false, signedIn: true });
    // Main, 19 Dec: the server's five lead the page. The opened rows are the head of the list, in the server's order,
    // and every other row follows in exactly the order it had.
    expect(page.slice(0, 2).map((j) => j.id)).toEqual(["r7", "r11"]);
    expect(page.slice(2).map((j) => j.id)).toEqual(["r1", "r2", "r3", "r4", "r5", "r6", "r8", "r9", "r10", "r12"]);
    expect(page[0].company).toBe("Seventh Corp");
    expect(page[1].location).toBe("Delhi, India");
    expect(page.filter((j) => j.comp_masked === false)).toHaveLength(2);
    expect(page.filter((j) => j.comp_masked === true)).toHaveLength(10);
    expect(new Set(page.map((j) => j.id)).size).toBe(page.length);
  });

  it("merges only the employer, the place and the pay, and gives a row the page does not hold its own card", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        jobs: [
          { id: "a", company: "Acme Corp", location: "Bengaluru, India", salary: "INR 12L", salary_display: "INR 12L", salary_original: "INR 12L", description: "SECRET BODY", applyUrl: "https://acme.example/apply", comp_masked: false },
          { id: "zzz", company: "Not On This Page", location: "Somewhere", salary: "USD 1", comp_masked: false },
        ],
      }),
    });
    vi.stubGlobal("fetch", fetchMock);
    const jobs = [row("a"), row("b")];
    await openFirstRowsForFreeReader(jobs, params(), { isPro: false, signedIn: true });
    expect(jobs[0].company).toBe("Acme Corp");
    expect(jobs[0].location).toBe("Bengaluru, India");
    expect(jobs[0].salary).toBe("INR 12L");
    expect(jobs[0].comp_masked).toBe(false);
    // The description and the apply link never travel for a Free reader's open card, even if a server sent them.
    expect(jobs[0].description).toBe("");
    expect(jobs[0].applyUrl).toBe("");
    // A row the page does not hold still opens, as its own card at the head (main, 19 Dec: the answer used to be
    // matched against the page and dropped when it did not match, which opened nothing at all). It carries the three
    // fields an open card renders and never the description or the apply link.
    expect(jobs).toHaveLength(3);
    expect(jobs[1].id).toBe("zzz");
    expect(jobs[1].company).toBe("Not On This Page");
    expect(jobs[1].comp_masked).toBe(false);
    expect(jobs[1].applyUrl).toBe("");
    expect(jobs[1].description).toBe("");
    // The row that stayed masked is untouched, and it keeps its place behind the opened ones.
    expect(jobs[2].id).toBe("b");
    expect(jobs[2].comp_masked).toBe(true);
    expect(jobs[2].company).toBe("Verified Employer");
  });

  it("fails soft: a failed request leaves every row masked", async () => {
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));
    const jobs = [row("a")];
    await openFirstRowsForFreeReader(jobs, params(), { isPro: false, signedIn: true });
    expect(jobs[0].comp_masked).toBe(true);
    expect(jobs[0].company).toBe("Verified Employer");
  });

  it("fails soft: a non-ok answer leaves every row masked", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: false, json: async () => ({}) }));
    const jobs = [row("a")];
    await openFirstRowsForFreeReader(jobs, params(), { isPro: false, signedIn: true });
    expect(jobs[0].comp_masked).toBe(true);
  });
});
