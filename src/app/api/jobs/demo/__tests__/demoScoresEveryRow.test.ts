// @vitest-environment node
/**
 * Owner report, 20 Dec, on his own Free account: one card carried 86% and the four below it said "Not scored yet".
 * The demo's read returned a number only for rows inside the open window, so a signed-in tour showed one example
 * score and four blanks.
 *
 * The rule these pin: every row the demo serves carries its example number, open or masked, because the score is not
 * an identity field. What stays behind the window is identity - company, logo, place, pay. Fails against the read that
 * gated the score on `open`.
 */
import { describe, expect, it, vi } from "vitest";

const ROWS = Array.from({ length: 10 }, (_, i) => ({
  id: `job-${i + 1}`,
  title: `Role ${i + 1}`,
  company: `Company ${i + 1}`,
  company_name: `Company ${i + 1}`,
  category: "engineering",
  location: "Bengaluru, India",
  salary_text: "₹10-20L",
  description: "Build backend services in TypeScript and PostgreSQL.",
  skills: ["TypeScript", "PostgreSQL"],
  apply_url: `https://example.test/${i + 1}`,
  created_at: "2026-12-20T00:00:00.000Z",
}));

const SECRET = "demo-test-secret";

vi.mock("@cloudflare/next-on-pages", () => ({
  getRequestContext: () => ({ env: {} }),
}));

vi.mock("@/lib/demo/demoFlag", () => ({
  demoFunnelEnabled: () => true,
  demoSigningSecret: () => SECRET,
}));

vi.mock("@/lib/ai/serviceHandler", () => ({
  getSupabaseAdminClient: () => ({
    from: () => ({
      select: () => ({
        in: async () => ({ data: ROWS, error: null }),
      }),
    }),
  }),
  checkRateLimit: async () => ({ allowed: true }),
  getClientIpFromRequest: () => "127.0.0.1",
}));

vi.mock("@/lib/api/sharedRateLimit", () => ({
  checkSharedRateLimit: async () => ({ allowed: true, retryAfter: 0, currentCount: 1, source: "shared" }),
  searchRateLimitStore: {},
}));

import { GET } from "@/app/api/jobs/demo/route";
import { mintDemoSession } from "@/lib/demo/demoSession";

async function readDemo(openCards: number) {
  const token = await mintDemoSession({
    ids: ROWS.map((row) => row.id),
    category: "engineering",
    secret: SECRET,
    openCards,
    scoreMode: "dummy",
  });
  const res = await GET(new Request(`https://careermonke.com/api/jobs/demo?token=${encodeURIComponent(token)}`));
  return { status: res.status, body: (await res.json()) as any };
}

describe("the demo scores every open card and none of the masked ones", () => {
  it("carries a number on the five open rows", async () => {
    const { status, body } = await readDemo(5);
    expect(status).toBe(200);
    expect(body.jobs).toHaveLength(10);
    for (const job of body.jobs.slice(0, 5)) {
      expect(typeof job.score, JSON.stringify(job)).toBe("number");
      expect(Number.isFinite(job.score)).toBe(true);
      expect(job.comp_masked).toBeFalsy();
    }
  });

  it("leaves the rows beyond the window masked and unscored", async () => {
    const { body } = await readDemo(5);
    for (const job of body.jobs.slice(5)) {
      expect(job.comp_masked, JSON.stringify(job)).toBe(true);
      expect(job.score, JSON.stringify(job)).toBeNull();
    }
  });

  /* The read still honours a narrower token: the widening is in the window the session mints, not in the score rule.
     A one-card token keeps one scored row and nine blanks, which is the behaviour that cell in demoRoutes.test.ts
     asserts and the reason this patch does not touch the read's gate. */
  it("scores only the open rows of a one-card token", async () => {
    const { body } = await readDemo(1);
    expect(typeof body.jobs[0].score).toBe("number");
    for (const job of body.jobs.slice(1)) expect(job.score).toBeNull();
  });
});
