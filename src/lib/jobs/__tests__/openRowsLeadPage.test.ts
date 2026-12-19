import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

// Main, 19 Dec: the server's five lead the page.
//
// The pool path used to match the open-rows answer against the browser's own page by id and drop whatever did not
// match. The server ranks full rows with the reader's resume; the browser ranks a masked jobs_public pool by title, so
// the two orderings can share no row at all - measured live: the response carried five open rows and the page drew
// zero of seventy-five. Now the opened rows are the head of the list, in the server's order, and the browser's rows
// follow in exactly the order they had, with same-id rows moved rather than duplicated.

const getSession = vi.fn();
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession, refreshSession: async () => ({ data: { session: null } }) } }),
}));

const { openFirstRowsForFreeReader } = await import("@/lib/jobs/service");

const row = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  title: `Job ${id}`,
  company: "Verified Employer",
  location: "",
  salary: "",
  description: "",
  applyUrl: "",
  comp_masked: true,
  ...extra,
}) as any;

const params = () => new URLSearchParams({ q: "", page: "1", pageSize: "5", sortBy: "match" });
const ids = (jobs: any[]) => jobs.map((j) => j.id);

beforeEach(() => {
  getSession.mockReset();
  getSession.mockResolvedValue({ data: { session: { access_token: "tok" } } });
});
afterEach(() => {
  vi.unstubAllGlobals();
});

describe("the server's five lead the page", () => {
  it("opens the server's five even when the browser's page shares only one of them", async () => {
    const jobs = ["p1", "p2", "p3", "p4", "p5"].map((id) => row(id));
    const serverRows = [
      { id: "s1", title: "Role One", company: "Acme Ltd", location: "Berlin", salary: "EUR 60,000", comp_masked: false },
      { id: "p3", title: "Job p3", company: "Beta GmbH", location: "Halle", salary: "EUR 55,000", comp_masked: false },
      { id: "s3", title: "Role Three", company: "Gamma AG", location: "Osnabrueck", salary: "", comp_masked: false },
    ];
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ jobs: serverRows }) });
    vi.stubGlobal("fetch", fetchMock);

    await openFirstRowsForFreeReader(jobs, params(), { isPro: false, signedIn: true });

    expect(ids(jobs)).toEqual(["s1", "p3", "s3", "p1", "p2", "p4", "p5"]);
    expect(jobs.slice(0, 3).every((j) => j.comp_masked === false)).toBe(true);
    expect(jobs.slice(0, 3).map((j) => j.company)).toEqual(["Acme Ltd", "Beta GmbH", "Gamma AG"]);
    expect(ids(jobs.slice(3))).toEqual(["p1", "p2", "p4", "p5"]);
    expect(new Set(ids(jobs)).size).toBe(jobs.length);
    expect(jobs.slice(3).every((j) => j.comp_masked === true)).toBe(true);
  });

  it("leaves the page exactly as it was when the server opens nothing", async () => {
    const jobs = ["p1", "p2"].map((id) => row(id));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({ ok: true, json: async () => ({ jobs: [{ id: "x", comp_masked: true }] }) }));

    await openFirstRowsForFreeReader(jobs, params(), { isPro: false, signedIn: true });

    expect(ids(jobs)).toEqual(["p1", "p2"]);
    expect(jobs.every((j) => j.comp_masked === true)).toBe(true);
  });

  it("moves a row the page already held without duplicating it", async () => {
    const jobs = ["p1", "p2", "p3"].map((id) => row(id));
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({ jobs: [{ id: "p3", title: "Job p3", company: "Delta Inc", location: "Kiel", comp_masked: false }] }),
    }));

    await openFirstRowsForFreeReader(jobs, params(), { isPro: false, signedIn: true });

    expect(ids(jobs)).toEqual(["p3", "p1", "p2"]);
    expect(jobs[0].company).toBe("Delta Inc");
    expect(jobs[0].location).toBe("Kiel");
    expect(jobs[0].comp_masked).toBe(false);
  });
});
