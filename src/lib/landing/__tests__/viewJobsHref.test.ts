import { afterEach, describe, expect, it, vi } from "vitest";
import { VIEW_JOBS_AUTH_HREF, VIEW_JOBS_SIGNUP_HREF, viewJobsHrefFor } from "../viewJobsHref";
import { readFileSync } from "node:fs";
import { join } from "node:path";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

describe("View Jobs CTA", () => {
  // Owner, 14 Dec: the guest sees the demo before the sign-up form, but only once the funnel is switched on.
  it("opens the demo when the funnel flag is on", () => {
    expect(viewJobsHrefFor(true)).toBe("/demo");
    expect(new URL(viewJobsHrefFor(true), "https://example.test").pathname).toBe("/demo");
  });

  it("goes exactly where it went before while the funnel is dark", () => {
    expect(viewJobsHrefFor(false)).toBe(VIEW_JOBS_SIGNUP_HREF);
    expect(VIEW_JOBS_SIGNUP_HREF).toBe("/signup?next=%2Fjobs");
  });

  it("defaults to the pre-demo destination when the flag is not set", () => {
    // The test environment sets no NEXT_PUBLIC_GUEST_DEMO_ENABLED, which is also the production default.
    expect(VIEW_JOBS_AUTH_HREF).toBe(VIEW_JOBS_SIGNUP_HREF);
  });

  // The inlining itself, not only the pure function: the variable is set before the module is imported, so a computed
  // key or a "true" comparison would fail here rather than on the landing page.
  it("takes the demo branch when the build-time variable is set to the registry's value", async () => {
    vi.stubEnv("NEXT_PUBLIC_GUEST_DEMO_ENABLED", "1");
    vi.resetModules();
    const fresh = await import("../viewJobsHref");
    expect(fresh.VIEW_JOBS_AUTH_HREF).toBe("/demo");
  });

  it("stays on sign-up for any other value, because the registry is strict_one", async () => {
    vi.stubEnv("NEXT_PUBLIC_GUEST_DEMO_ENABLED", "true");
    vi.resetModules();
    const fresh = await import("../viewJobsHref");
    expect(fresh.VIEW_JOBS_AUTH_HREF).toBe(VIEW_JOBS_SIGNUP_HREF);
  });

  it("is used by the landing View Jobs CTAs and no bare /jobs View Jobs link remains", () => {
    const page = readFileSync(join(process.cwd(), "src/app/page.tsx"), "utf8");
    const globe = readFileSync(join(process.cwd(), "src/components/LandingGlobeFeatureSection.tsx"), "utf8");
    expect(page.match(/VIEW_JOBS_AUTH_HREF/g)?.length).toBeGreaterThanOrEqual(5);
    expect(globe).toContain("VIEW_JOBS_AUTH_HREF");
    expect(page).not.toMatch(/href="\/jobs"[^>]*>\s*View Jobs/);
  });
});
