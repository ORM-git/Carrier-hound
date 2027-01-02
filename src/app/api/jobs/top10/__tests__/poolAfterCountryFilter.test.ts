import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Rows 685 and 686, 2 Jan 2027.
 *
 * 686: the top10 cache key carried the reader's id, limit, headline, location, skills, currency and answers fingerprint,
 * but not the places the country filter uses. A reader with no resume has the constant fingerprint "none", so after
 * changing their places they kept the old list for the cache's five minutes.
 *
 * 685: the pool was the newest 120 postings and the eligibility filter ran after that cut, so when the newest rows were
 * closed to the reader the older good ones were never read at all.
 *
 * The reader here has no resume (loadDisplayScoreAnswers answers null), which is the case both rows are about.
 */
const { getUserMock, fromMock, placesMock, entitlementMock, banMock } = vi.hoisted(() => ({
  getUserMock: vi.fn(),
  fromMock: vi.fn(),
  placesMock: vi.fn(),
  entitlementMock: vi.fn(),
  banMock: vi.fn(),
}));

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ auth: { getUser: getUserMock }, from: fromMock }),
}));
vi.mock("@/lib/billing/serverEntitlement", () => ({
  getServerEntitlement: entitlementMock,
  getServerEntitlementOrNull: entitlementMock,
}));
vi.mock("@/lib/admin/auth", () => ({ verifyUserNotBanned: banMock }));
vi.mock("@/lib/jobs/displayScore", () => ({
  loadDisplayScoreAnswers: async () => null,
  sharedDisplayBreakdown: () => null,
}));
vi.mock("@/lib/jobs/descriptionRead", () => ({
  readStoredDescriptions: async () => new Map(),
  hydrateScoreInputRow: () => {},
}));
vi.mock("@/lib/jobs/activeJobsCount", () => ({ getActiveJobsCount: async () => ({ count: 0 }) }));
vi.mock("@/lib/monitoring/tracing", () => ({
  withRouteSpan: (_name: string, _req: unknown, run: any) => run(),
}));
vi.mock("@/lib/monitoring/sentryServerReporter", () => ({ reportRequestErrorToSentry: () => {} }));
// The country filter itself is not what these rows are about: a row survives when its location names one of the
// reader's places, and the rows below are built so that is the only thing that decides between them.
vi.mock("@/lib/jobs/eligibility", () => ({
  isJobEligible: (job: any, places: string[]) =>
    places.some((place) =>
      String(job.location || "")
        .toLowerCase()
        .includes(String(place).toLowerCase())
    ),
}));

import { POST } from "../route";

const CANDIDATE = {
  name: "",
  email: "",
  phone: "",
  location: "",
  headline: "",
  summary: "",
  skills: ["react"],
  experience: [],
  education: [],
  certifications: [],
  confirmedAt: "",
  updatedAt: "",
};

function job(id: string, location: string, postedAt: string) {
  return {
    id,
    title: `React Engineer ${id}`,
    company: `Company ${id}`,
    location,
    salary_text: null,
    salary_min: null,
    salary_max: null,
    currency: null,
    salary_period: null,
    description: "",
    skills: ["react"],
    apply_url: `https://example.test/${id}`,
    remote: false,
    remote_scope: null,
    remote_eligibility: null,
    job_type: "full_time",
    category: "engineering",
    country: location.split(", ").slice(-1)[0],
    country_code: null,
    posted_at: postedAt,
    first_seen_at: postedAt,
    experience_years_min: null,
    experience_years_max: null,
  };
}

function builder(result: any) {
  // `limit` is honoured, because row 685 is about the size of the cut: the first read asks for 120 and the deeper one
  // for 1000, and a mock that ignored the number would make the older job appear either way.
  let cap: number | null = null;
  const b: any = {
    select: () => b,
    or: () => b,
    eq: () => b,
    is: () => b,
    order: () => b,
    limit: (n: number) => {
      cap = n;
      return b;
    },
    maybeSingle: async () => ({ data: result ?? null, error: null }),
    then: (resolve: any) => {
      const rows = Array.isArray(result)
        ? cap === null
          ? result
          : result.slice(0, cap)
        : (result ?? []);
      return Promise.resolve({ data: rows, error: null }).then(resolve);
    },
  };
  return b;
}

function wireTables(jobs: any[]) {
  fromMock.mockImplementation((table: string) => {
    if (table === "user_preferences") {
      return builder({ locations: placesMock(), eligibility_filter: true, salary_currency: null });
    }
    if (table === "jobs") return builder(jobs);
    return builder(null);
  });
}

const call = () =>
  POST(
    new Request("https://careermonke.test/api/jobs/top10", {
      method: "POST",
      headers: { authorization: "Bearer test-session", "content-type": "application/json" },
      body: JSON.stringify({ candidate: CANDIDATE, limit: 5 }),
    })
  );

async function idsOf(res: Response): Promise<string[]> {
  const body = await res.json();
  return (body.jobs || []).map((entry: any) => entry.job.id);
}

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-only-service-key";
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://unit-test.supabase.co";
  getUserMock.mockReset();
  fromMock.mockReset();
  placesMock.mockReset();
  entitlementMock.mockReset();
  banMock.mockReset();
  getUserMock.mockResolvedValue({
    data: { user: { id: `no-resume-${Math.random()}` } },
    error: null,
  });
  banMock.mockResolvedValue({ isBlocked: false });
  entitlementMock.mockResolvedValue({
    isPro: true,
    status: "active",
    planName: "Pro",
    inGracePeriod: false,
  });
});

describe("a reader with no resume who changes their places (row 686)", () => {
  it("gets the new places, not the cached list", async () => {
    const jobs = [
      job("job-0", "Pune, India", "2027-01-01T00:00:00.000Z"),
      job("job-1", "Bengaluru, India", "2026-12-31T00:00:00.000Z"),
    ];
    wireTables(jobs);

    placesMock.mockReturnValue(["Pune"]);
    const first = await call();
    expect(await idsOf(first)).toEqual(["job-0"]);

    // Same reader, same request, different saved places.
    placesMock.mockReturnValue(["Bengaluru"]);
    const second = await call();
    expect(await idsOf(second)).toEqual(["job-1"]);
  });
});

describe("a reader whose newest postings are closed to them (row 685)", () => {
  it("gets the older job that is open to them, though 300 newer ones are not", async () => {
    const newest = Date.UTC(2027, 0, 1);
    const jobs = [];
    for (let i = 0; i < 300; i++) {
      jobs.push(
        job(`job-${i}`, "London, United Kingdom", new Date(newest - i * 3600_000).toISOString())
      );
    }
    // The one the reader could actually take, and the oldest row in the table.
    jobs.push(job("job-300", "Pune, India", "2026-01-01T00:00:00.000Z"));
    wireTables(jobs);

    placesMock.mockReturnValue(["Pune"]);
    const res = await call();
    expect(await idsOf(res)).toEqual(["job-300"]);
  });
});
