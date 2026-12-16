import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";

/**
 * The feed's browser pool reads `jobs_public`, the masked public view. It selects no company column at all (the view
 * returns the literal "Verified Employer"), no description, no skills and no salary, so every row it yields is masked
 * by construction, and the only thing that unmasks a page is a second request (the batch Pro unlock).
 *
 * Owner report, 16 Dec: a signed-in Pro reader's feed rendered a whole page of masked cards, every one of them on the
 * same fallback score, twice in ten minutes, while the same session's API answered real company names. The masked
 * block was exactly one pool page (25 cards). The shape that reached the pool was the ordinary For You reader: a
 * resume and no filters (candidate + relevance terms + no filters was the one combination that left shouldUseServer
 * false).
 *
 * These tests pin the rule that came out of it: a reader with a session gets their feed from the server, which
 * resolves the entitlement itself and answers in one request; a guest keeps the pool and the masked set.
 */

const getSession = vi.fn();
const fromSpy = vi.fn();

vi.mock("@/lib/supabase/client", () => {
  const chain: any = {
    select: () => chain,
    or: () => chain,
    eq: () => chain,
    neq: () => chain,
    in: () => chain,
    not: () => chain,
    ilike: () => chain,
    gte: () => chain,
    lte: () => chain,
    is: () => chain,
    order: () => chain,
    limit: () => chain,
    range: () => chain,
    maybeSingle: () => Promise.resolve({ data: null, error: null }),
    then: (resolve: any) => Promise.resolve({ data: [], count: 0, error: null }).then(resolve),
  };
  return {
    createClient: () => ({
      auth: { getSession },
      from: (table: string) => {
        fromSpy(table);
        return chain;
      },
    }),
  };
});

const candidate = { jobTitles: ["Frontend Developer"], skills: ["React", "TypeScript"], yearsOfExperience: 4 } as any;
const preferences = {
  roles: ["Frontend Developer"],
  categories: [],
  employmentTypes: [],
  locations: [],
  remotePreference: "any",
  onboardingCompleted: true,
  updatedAt: "2026-11-25T00:00:00Z",
} as any;

/** The ordinary For You request: a resume, no filters. This is the exact shape that used to choose the pool. */
const forYouCall = {
  page: 1,
  pageSize: 25,
  sortBy: "match" as const,
  candidate,
  preferences,
};

const realRow = {
  id: "11111111-1111-1111-1111-111111111111",
  title: "Senior Frontend Developer",
  company: "Acme",
  location: "Berlin",
  category: "engineering",
  country_code: "DE",
  matchScore: 91,
  logoUrl: "https://cdn.example.com/acme.png",
};

describe("a signed-in reader's feed is never built from the public pool", () => {
  const urls: string[] = [];
  const auths: Array<string | null> = [];

  beforeEach(() => {
    urls.length = 0;
    auths.length = 0;
    fromSpy.mockClear();
    // `typeof window` decides whether this module is running in a browser at all; the pool is a browser-only path.
    vi.stubGlobal("window", { location: { pathname: "/jobs", search: "" } });
    vi.stubGlobal(
      "fetch",
      vi.fn(async (u: string, init?: any) => {
        urls.push(String(u));
        const h = (init?.headers || {}) as Record<string, string>;
        auths.push(h.Authorization ?? h.authorization ?? null);
        return new Response(JSON.stringify({ jobs: [realRow], totalCount: 1, isPro: true }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }),
    );
  });

  afterEach(() => {
    vi.unstubAllGlobals();
    delete process.env.NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS;
  });

  it("a session sends the For You feed to /api/jobs/recommended, and never reads jobs_public", async () => {
    getSession.mockResolvedValue({ data: { session: { access_token: "tok-signed-in" } } });
    const { getLiveJobs } = await import("@/lib/jobs/service");

    const res = await getLiveJobs(forYouCall as any);

    expect(urls).toHaveLength(1);
    expect(new URL(urls[0], "http://x").pathname).toBe("/api/jobs/recommended");
    // The token travels: without it the route answers as a guest, which is the masked set again.
    expect(auths[0]).toBe("Bearer tok-signed-in");
    // The pool would have read the masked view; it must not run at all for this reader.
    expect(fromSpy.mock.calls.map((c) => c[0])).not.toContain("jobs_public");
    // And the rows on screen are the server's rows, not a masked placeholder.
    expect(res.jobs.map((j) => j.company)).toEqual(["Acme"]);
    expect(res.jobs.some((j) => j.company === "Verified Employer")).toBe(false);
  });

  it("a session is enough on its own: no filters, no candidate, nothing else needed to stay off the pool", async () => {
    getSession.mockResolvedValue({ data: { session: { access_token: "tok-signed-in" } } });
    const { getLiveJobs } = await import("@/lib/jobs/service");

    await getLiveJobs({ page: 1, pageSize: 25, sortBy: "newest" } as any);

    expect(new URL(urls[0], "http://x").pathname).toBe("/api/jobs/search");
    expect(fromSpy.mock.calls.map((c) => c[0])).not.toContain("jobs_public");
  });

  it("a guest keeps the pool, and with it the masked set a guest is supposed to see", async () => {
    getSession.mockResolvedValue({ data: { session: null } });
    const { getLiveJobs } = await import("@/lib/jobs/service");

    const res = await getLiveJobs(forYouCall as any);

    // No server request for a guest: the pool is the answer.
    expect(urls).toHaveLength(0);
    expect(fromSpy.mock.calls.map((c) => c[0])).toContain("jobs_public");
    expect(res.jobs).toEqual([]);
  });
});
