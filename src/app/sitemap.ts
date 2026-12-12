import { MetadataRoute } from "next";
import { execFileSync } from "child_process";
import { GUIDE_ARTICLES } from "@/data/guides/articles";
import { CATEGORY_LANDINGS } from "@/data/guides/categories";
import { ROLE_GUIDES } from "@/data/guides/roles";

/**
 * lastmod is the date of the last git commit that touched the route's page
 * file (plus src/components for the landing page, whose content lives there).
 * That is the last time the page's content could actually have changed. When
 * git history is unavailable (e.g. a stripped deploy context) lastModified is
 * omitted rather than filled with a misleading uniform build timestamp.
 */
/**
 * Shallow checkouts (CI uses fetch-depth 1) have no per-path history: git log
 * returns the HEAD date for every path, which would emit a misleading uniform
 * date. Treat unknown history as shallow so lastModified is omitted instead.
 */
let shallowCache: boolean | undefined;
function isShallowRepo(): boolean {
  if (shallowCache !== undefined) return shallowCache;
  try {
    shallowCache =
      execFileSync("git", ["rev-parse", "--is-shallow-repository"], {
        stdio: ["ignore", "pipe", "ignore"],
      })
        .toString()
        .trim() === "true";
  } catch {
    shallowCache = true;
  }
  return shallowCache;
}

function lastContentChange(paths: string[]): Date | undefined {
  if (isShallowRepo()) return undefined;
  try {
    // argv array, no shell: a path can never be read as a flag or a command
    const out = execFileSync("git", ["log", "-1", "--format=%cI", "--", ...paths], {
      stdio: ["ignore", "pipe", "ignore"],
    })
      .toString()
      .trim();
    return out ? new Date(out) : undefined;
  } catch {
    return undefined;
  }
}

export default function sitemap(): MetadataRoute.Sitemap {
  const baseUrl = "https://careermonke.com";

  return [
    {
      url: `${baseUrl}`,
      lastModified: lastContentChange(["src/app/page.tsx", "src/components"]),
      changeFrequency: "daily",
      priority: 1.0,
    },
    {
      url: `${baseUrl}/remote`,
      lastModified: lastContentChange(["src/app/remote"]),
      changeFrequency: "daily",
      priority: 0.8,
    },
    {
      url: `${baseUrl}/worldwide`,
      lastModified: lastContentChange(["src/app/worldwide"]),
      changeFrequency: "daily",
      priority: 0.8,
    },
    {
      url: `${baseUrl}/pricing`,
      lastModified: lastContentChange(["src/app/pricing"]),
      changeFrequency: "weekly",
      priority: 0.7,
    },
    {
      url: `${baseUrl}/signup`,
      lastModified: lastContentChange(["src/app/signup"]),
      changeFrequency: "monthly",
      priority: 0.6,
    },
    {
      url: `${baseUrl}/privacy-policy`,
      lastModified: lastContentChange(["src/app/privacy-policy"]),
      changeFrequency: "monthly",
      priority: 0.7,
    },
    {
      url: `${baseUrl}/terms-and-conditions`,
      lastModified: lastContentChange(["src/app/terms-and-conditions"]),
      changeFrequency: "monthly",
      priority: 0.7,
    },
    {
      url: `${baseUrl}/refund-policy`,
      lastModified: lastContentChange(["src/app/refund-policy"]),
      changeFrequency: "monthly",
      priority: 0.7,
    },
    {
      url: `${baseUrl}/contact`,
      lastModified: lastContentChange(["src/app/contact"]),
      changeFrequency: "monthly",
      priority: 0.7,
    },
    // The feed is a public page (middleware's PUBLIC_ROUTES), so it belongs here. The guard in
    // src/lib/__tests__/seoSnapshots.test.ts keeps out only what a guest is redirected away from.
    {
      url: `${baseUrl}/jobs`,
      lastModified: lastContentChange(["src/app/jobs"]),
      changeFrequency: "hourly",
      priority: 0.9,
    },
    // Every category landing and guide the app actually serves, taken from the same data the routes
    // build their static params from, so the sitemap cannot drift from the routes.
    ...Object.keys(CATEGORY_LANDINGS).map((category) => ({
      url: `${baseUrl}/remote/jobs/${category}`,
      lastModified: lastContentChange(["src/app/remote/jobs/[category]", "src/data/guides/categories.ts"]),
      changeFrequency: "daily" as const,
      priority: 0.7,
    })),
    ...Object.keys(GUIDE_ARTICLES).map((slug) => ({
      url: `${baseUrl}/remote/${slug}`,
      lastModified: lastContentChange(["src/app/remote/[slug]", "src/data/guides/articles.ts"]),
      changeFrequency: "weekly" as const,
      priority: 0.6,
    })),
    ...Object.keys(ROLE_GUIDES).map((role) => ({
      url: `${baseUrl}/remote/${role}/titles`,
      lastModified: lastContentChange(["src/app/remote/[slug]/titles", "src/data/guides/roles.ts"]),
      changeFrequency: "weekly" as const,
      priority: 0.5,
    })),
  ];
}
