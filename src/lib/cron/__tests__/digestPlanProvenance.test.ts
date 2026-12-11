// Sibling 9 of issue row 39, server side. getTodayDigest() took isPro straight from
// getProAccessStatus() without carrying isDefinitive, so a failed or non-definitive read redacted a
// paying user's own digest: "Confidential Employer", no salary, no apply link.
import { afterEach, describe, expect, it, vi } from "vitest";

const billing = vi.hoisted(() => ({ getProAccessStatus: vi.fn() }));
vi.mock("@/lib/billing/subscription", () => billing);
vi.mock("@/lib/resume/storage", () => ({ getCandidateProfile: async () => null }));
vi.mock("@/lib/jobs/service", () => ({ getLiveJobs: vi.fn(async () => ({ jobs: [], totalCount: 0, hasNextPage: false, nextCursor: null })) }));

const storedDigest = {
  digest_date: new Date().toISOString().split("T")[0],
  created_at: new Date(Date.now() - 60_000).toISOString(),
  matched_jobs: [
    {
      jobId: "fx-1",
      title: "Fixture Analyst",
      company: "Fixturecorp",
      location: "Bengaluru",
      salaryText: "₹12L - ₹18L",
      applyUrl: "https://careers.fixture.invalid/apply",
      score: 82,
    },
  ],
};

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => {
    const chain: any = {
      select: () => chain,
      eq: () => chain,
      limit: () => chain,
      maybeSingle: async () => ({ data: storedDigest, error: null }),
    };
    return {
      from: () => chain,
      auth: {
        getSession: async () => ({ data: { session: { user: { id: "u-1" } } } }),
        getUser: async () => ({ data: { user: { id: "u-1" } } }),
      },
    };
  },
}));

import { getTodayDigest } from "@/lib/cron/digestStorage";

afterEach(() => billing.getProAccessStatus.mockReset());

describe("the digest states no plan it does not know", () => {
  it("a non-definitive answer keeps the stored Pro fields", async () => {
    billing.getProAccessStatus.mockResolvedValue({ isPro: false, isDefinitive: false, status: "unknown" });
    const digest = await getTodayDigest("u-1");
    expect(digest.matches[0].company).toBe("Fixturecorp");
    expect(digest.matches[0].salaryText).toBe("₹12L - ₹18L");
    expect(digest.matches[0].applyUrl).toBe("https://careers.fixture.invalid/apply");
  });

  it("a definitive Free answer still redacts them", async () => {
    billing.getProAccessStatus.mockResolvedValue({ isPro: false, isDefinitive: true, status: "none" });
    const digest = await getTodayDigest("u-1");
    expect(digest.matches[0].company).toBe("Confidential Employer");
    expect(digest.matches[0].salaryText).toBe("");
    expect(digest.matches[0].applyUrl).toBe("");
  });

  it("a definitive Pro answer keeps them", async () => {
    billing.getProAccessStatus.mockResolvedValue({ isPro: true, isDefinitive: true, status: "active" });
    const digest = await getTodayDigest("u-1");
    expect(digest.matches[0].company).toBe("Fixturecorp");
  });
});
