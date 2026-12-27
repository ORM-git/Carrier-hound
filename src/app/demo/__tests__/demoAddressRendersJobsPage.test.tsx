import { describe, expect, it } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/**
 * The /demo address has to BE the jobs page.
 *
 * Owner, 16 Dec 2026: view job, category, demo, then signup, so a guest reaches the demo without an account. The jobs
 * page already runs the demo from its own path (src/app/jobs/page.tsx reads `window.location.pathname` against
 * DEMO_ROUTE), so the only thing the /demo route has to do is render that page.
 *
 * This test exists because the gap that shipped was exactly here: the route still held the retired-demo redirect
 * ("Taking you to your jobs…" plus router.replace("/jobs")), so every guest went from /demo to /login?returnTo=/jobs
 * while every demo test drove the jobs page directly and stayed green. A test that renders the jobs page is not
 * evidence about the /demo address; this one is.
 */
describe("/demo is the jobs page", () => {
  it("resolves to the jobs page's own default export, not a page of its own", async () => {
    const demo = await import("@/app/demo/page");
    const jobs = await import("@/app/jobs/page");
    expect(demo.default).toBe(jobs.default);
  });

  it("carries no redirect and no second copy of the page", () => {
    const source = readFileSync(join(process.cwd(), "src/app/demo/page.tsx"), "utf8");
    expect(source).toContain('export { default } from "@/app/jobs/page"');
    // The retired-demo redirect: the thing that sent guests to the login door from the address the CTA points at.
    expect(source).not.toContain("router.replace");
    expect(source).not.toContain("Taking you to your jobs");
  });
});
