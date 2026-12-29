import { beforeEach, expect, it, vi } from "vitest";
import JobsLayout from "../layout";

const plan = vi.hoisted(() => vi.fn());
const resume = vi.hoisted(() => vi.fn());
const read = vi.hoisted(() => vi.fn());
vi.mock("@/lib/supabase/server", () => ({
  createClient: () => ({ auth: { getUser: () => ({ data: { user: { id: "reader" } } }) } }),
}));
vi.mock("@/lib/ai/serviceHandler", () => ({
  getSupabaseAdminClient: () => ({
    from: () => ({ select: () => ({ eq: () => ({ is: () => ({ maybeSingle: read }) }) }) }),
  }),
}));
vi.mock("@/lib/auth/paidOnboardingGate", () => ({ evaluatePaidGate: plan }));
vi.mock("@/lib/auth/resumeGate", () => ({ evaluateResumeGate: resume }));
vi.mock("next/navigation", () => ({ redirect: (url: string) => { throw new Error(url); } }));

const visit = () => JobsLayout({ children: "feed" });
beforeEach(() => {
  vi.clearAllMocks();
  plan.mockResolvedValue("paid");
  resume.mockResolvedValue("present");
  read.mockResolvedValue({ data: { onboarding_completed: true, roles: ["Engineer"] } });
});

it.each([null, { roles: [] }, { roles: ["  "], onboarding_completed: true },
  { roles: ["Engineer"], onboarding_completed: false }])("requires saved preferences despite a resume (%j)", async data => {
  read.mockResolvedValue({ data });
  await expect(visit()).rejects.toThrow("/onboarding?paidSetup=1&next=");
  expect(resume).not.toHaveBeenCalled();
});

it("requires a readable resume separately", async () => {
  resume.mockResolvedValue("missing");
  await expect(visit()).rejects.toThrow("/onboarding?paidSetup=1&step=2");
});

it("never releases the feed on an uncertain check", async () => {
  resume.mockResolvedValue("unknown");
  await expect(visit()).rejects.toThrow("verify your resume");
  plan.mockResolvedValue("unknown");
  await expect(visit()).rejects.toThrow("verify your plan");
});

it("leaves the unpaid demo alone", async () => {
  plan.mockResolvedValue("unpaid");
  await expect(visit()).resolves.toBe("feed");
  expect(read).not.toHaveBeenCalled();
  expect(resume).not.toHaveBeenCalled();
});

it("opens the paid feed with both inputs", async () => {
  await expect(visit()).resolves.toBe("feed");
});
