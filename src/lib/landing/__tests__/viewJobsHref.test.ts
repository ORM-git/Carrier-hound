import { afterEach, describe, expect, it, vi } from "vitest";
import { VIEW_JOBS_AUTH_HREF, VIEW_JOBS_SIGNUP_HREF, viewJobsHrefFor } from "../viewJobsHref";
import { demoFunnelEnabledFrom } from "@/lib/demo/demoFunnelFlag";
import { readFileSync } from "node:fs";
import { join } from "node:path";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("View Jobs CTA", () => {
  // Owner, 15 Dec, verbatim: "View jobs ke baad sign up ke baad onboarding and resume upload then demo then pricing
  // page". The CTA is a sign-up again, whatever the retired funnel flag says.
  it("always sends the reader to sign up, with or without the funnel flag", () => {
    expect(viewJobsHrefFor(true)).toBe(VIEW_JOBS_SIGNUP_HREF);
    expect(viewJobsHrefFor(false)).toBe(VIEW_JOBS_SIGNUP_HREF);
    expect(VIEW_JOBS_AUTH_HREF).toBe(VIEW_JOBS_SIGNUP_HREF);
    expect(VIEW_JOBS_SIGNUP_HREF).toBe("/signup?next=%2Fjobs");
    expect(viewJobsHrefFor(true)).not.toBe("/demo");
  });

  it("stays on the sign-up path even when the flag resolves on, which is its default", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_GUEST_DEMO_ENABLED", "1");
    const on = await import("../viewJobsHref");
    expect(on.VIEW_JOBS_AUTH_HREF).toBe(on.VIEW_JOBS_SIGNUP_HREF);
    expect(demoFunnelEnabledFrom(undefined)).toBe(true);
  });

  it("is used by the landing View Jobs CTAs and no bare /jobs View Jobs link remains", () => {
    const page = readFileSync(join(process.cwd(), "src/app/page.tsx"), "utf8");
    const globe = readFileSync(join(process.cwd(), "src/components/LandingGlobeFeatureSection.tsx"), "utf8");
    expect(page.match(/VIEW_JOBS_AUTH_HREF/g)?.length).toBeGreaterThanOrEqual(5);
    expect(globe).toContain("VIEW_JOBS_AUTH_HREF");
    expect(page).not.toMatch(/href="\/jobs"[^>]*>\s*View Jobs/);
  });
});
