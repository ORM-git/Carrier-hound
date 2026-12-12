/**
 * Snapshot tests for serialized SEO outputs (vitest built-in snapshots).
 * Catches accidental drift in sitemap/robots/JSON-LD shapes; intentional
 * changes update snapshots with `vitest run -u`.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { getRootStructuredData, getBreadcrumbJsonLd } from "@/lib/seo/structuredData";
import { CATEGORY_LANDINGS } from "@/data/guides/categories";
import sitemap from "@/app/sitemap";
import robots from "@/app/robots";

/**
 * Routes a guest is redirected away from, read from the middleware that enforces it rather than kept by hand
 * here. The old hand-kept list went stale: it still named /jobs after /jobs became a public page, which is how
 * the feed and every category landing got dropped from the sitemap in Dec 2026.
 */
function gatedRoutes(): string[] {
  const source = readFileSync(join(process.cwd(), "src", "middleware.ts"), "utf8");
  const block = source.split("PROTECTED_ROUTES")[1]?.split("];")[0] ?? "";
  return Array.from(block.matchAll(/"([a-z0-9\-/]+)"/gi)).map((m) => m[1]);
}

const sitemapPaths = () => sitemap().map((entry) => new URL(entry.url).pathname);

const SITE = "https://careermonke.com";

describe("SEO serialized output snapshots", () => {
  it("root JSON-LD graph is stable", () => {
    expect(getRootStructuredData(SITE)).toMatchSnapshot();
  });

  it("breadcrumb JSON-LD shape is stable", () => {
    const trail = [
      { name: "Home", path: "/" },
      { name: "Remote Jobs", path: "/remote" },
      { name: "Pricing", path: "/pricing" },
    ];
    expect(getBreadcrumbJsonLd(trail, SITE)).toMatchSnapshot();
  });

  it("sitemap route list is stable (volatile lastModified excluded)", () => {
    const normalized = sitemap().map(({ url, changeFrequency, priority }) => ({
      url,
      changeFrequency,
      priority,
    }));
    expect(normalized).toMatchSnapshot();
  });

  it("sitemap never lists a route a guest is redirected away from", () => {
    const gated = gatedRoutes();
    // The parse has to have found the real list, or this test would pass on an empty array.
    expect(gated.length).toBeGreaterThan(3);
    for (const path of sitemapPaths()) {
      for (const route of gated) {
        expect(path === route || path.startsWith(`${route}/`), `${path} is gated by ${route}`).toBe(false);
      }
    }
  });

  it("sitemap never lists a legacy redirect or a route that no longer exists", () => {
    const paths = sitemapPaths();
    // /dashboard and /job-detail are client redirects to /jobs (middleware and public/_redirects send the first);
    // /job-search has no page at all. A crawler following any of them indexes a redirect, not content.
    for (const legacy of ["/dashboard", "/job-detail", "/job-search"]) {
      expect(paths).not.toContain(legacy);
    }
  });

  it("sitemap carries the public feed and every category landing", () => {
    const paths = sitemapPaths();
    expect(paths).toContain("/jobs");
    for (const category of Object.keys(CATEGORY_LANDINGS)) {
      expect(paths).toContain(`/remote/jobs/${category}`);
    }
  });

  it("robots output is stable", () => {
    expect(robots()).toMatchSnapshot();
  });
});
