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
  // Owner, 14 Dec: the demo ships on, so with nothing set the CTA opens it.
  it("opens the demo when the funnel resolves enabled, which is the default", () => {
    expect(demoFunnelEnabledFrom(undefined)).toBe(true);
    expect(VIEW_JOBS_AUTH_HREF).toBe("/demo");
    expect(viewJobsHrefFor(true)).toBe("/demo");
    expect(new URL(viewJobsHrefFor(true), "https://example.test").pathname).toBe("/demo");
  });

  it("goes back to the sign-up path when the funnel resolves disabled", () => {
    expect(demoFunnelEnabledFrom("0")).toBe(false);
    expect(demoFunnelEnabledFrom("false")).toBe(false);
    expect(viewJobsHrefFor(false)).toBe(VIEW_JOBS_SIGNUP_HREF);
    expect(VIEW_JOBS_SIGNUP_HREF).toBe("/signup?next=%2Fjobs");
  });

  // The kill switch, exercised through the build-time read the landing actually uses: the variable is set before the
  // module graph is re-imported, so a computed key or a different spelling would fail here rather than on the landing.
  it("honours the override at build time, in both directions", async () => {
    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_GUEST_DEMO_ENABLED", "0");
    const off = await import("../viewJobsHref");
    expect(off.VIEW_JOBS_AUTH_HREF).toBe(VIEW_JOBS_SIGNUP_HREF);

    vi.resetModules();
    vi.stubEnv("NEXT_PUBLIC_GUEST_DEMO_ENABLED", "1");
    const on = await import("../viewJobsHref");
    expect(on.VIEW_JOBS_AUTH_HREF).toBe("/demo");
  });

  it("is used by the landing View Jobs CTAs and no bare /jobs View Jobs link remains", () => {
    const page = readFileSync(join(process.cwd(), "src/app/page.tsx"), "utf8");
    const globe = readFileSync(join(process.cwd(), "src/components/LandingGlobeFeatureSection.tsx"), "utf8");
    expect(page.match(/VIEW_JOBS_AUTH_HREF/g)?.length).toBeGreaterThanOrEqual(5);
    expect(globe).toContain("VIEW_JOBS_AUTH_HREF");
    expect(page).not.toMatch(/href="\/jobs"[^>]*>\s*View Jobs/);
  });
});
