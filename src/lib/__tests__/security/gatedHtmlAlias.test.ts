// @vitest-environment node
//
// A static-export host serves "/admin.html" as a plain asset, so the request never reaches the
// middleware and the admin/protected gate is skipped. Two things must hold:
//   1. public/_redirects sends every gated route's .html alias to the canonical path (so the host
//      redirects before serving the asset), and
//   2. if an alias ever does reach the middleware, it is gated exactly like its canonical route.
// These tests pin both, and pin that an authorised admin and public routes are unaffected.
import { readFileSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ getUser: vi.fn() }));

vi.mock("@supabase/supabase-js", () => {
  const chain = (): any =>
    new Proxy(function () {}, {
      get: (_t, p) => (p === "then" ? (ok: (v: unknown) => void) => ok({ data: [], error: null, count: 0 }) : chain()),
      apply: () => chain(),
    });
  const auth = new Proxy({}, { get: (_t, p) => (p === "getUser" ? (t: string) => m.getUser(t) : chain()) });
  return { createClient: () => new Proxy({}, { get: (_t, p) => (p === "auth" ? auth : chain()) }) };
});
vi.mock("@/lib/admin/auditLog", () => ({ logAdminAction: async () => {} }));
vi.stubGlobal("fetch", async (u: unknown) => {
  throw new Error("network disabled in tests: " + String(u).slice(0, 40));
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@/lib/security/authMonitor", () => ({ noteAdminAuthFailure: async () => {}, getRequestIp: () => "203.0.113.9" }));
vi.mock("@/lib/security/progressiveLockout", () => ({
  isLockedOut: async () => ({ locked: false }),
  recordFailureAndMaybeLock: async () => ({ locked: false }),
}));

import { ADMIN_EMAIL } from "@/lib/admin/allowList.server";
import { PROTECTED_ROUTES, canonicalRoutePath, isGatedHtmlAlias, isKnownJobsSubroute, retiredJobsPathRedirect } from "@/middleware";

const ADMIN = {
  id: "00000000-0000-4000-8000-000000000001",
  email: ADMIN_EMAIL,
  email_confirmed_at: "2026-01-01T00:00:00Z",
  app_metadata: { provider: "google", providers: ["google"] },
};

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "svc-test";
  m.getUser.mockReset();
  m.getUser.mockImplementation(async (t: string) =>
    t === "tok-admin" ? { data: { user: ADMIN }, error: null } : { data: { user: null }, error: new Error("invalid token") },
  );
  (globalThis as any).__mockSupabaseClient = { auth: { getUser: (t: string) => m.getUser(t), signOut: async () => {} } };
});

const mw = async (p: string, headers: Record<string, string> = {}) => {
  const { middleware } = await import("@/middleware");
  return middleware(new NextRequest("http://localhost:3000" + p, { headers }));
};

describe("canonicalRoutePath", () => {
  it("maps the .html alias onto its route and leaves everything else alone", () => {
    expect(canonicalRoutePath("/admin.html")).toBe("/admin");
    expect(canonicalRoutePath("/admin/users.html")).toBe("/admin/users");
    expect(canonicalRoutePath("/index.html")).toBe("/");
    expect(canonicalRoutePath("/jobs/index.html")).toBe("/jobs");
    expect(canonicalRoutePath("/admin")).toBe("/admin");
    expect(canonicalRoutePath("/pricing")).toBe("/pricing");
  });

  it("knows which aliases belong to a gated route", () => {
    expect(isGatedHtmlAlias("/admin.html")).toBe(true);
    expect(isGatedHtmlAlias("/admin/users.html")).toBe(true);
    for (const route of PROTECTED_ROUTES) expect(isGatedHtmlAlias(`${route}.html`), route).toBe(true);
    // /pricing is public, and its alias is gated as the route all the same: a signed-in Free reader who has not
    // finished setup must reach the setup gate, not the paywall, when the host hands them the prerendered file
    // (owner, 27 Dec 2026: "Matches setup pehele").
    expect(isGatedHtmlAlias("/pricing.html")).toBe(true);
    expect(isGatedHtmlAlias("/jobs.html")).toBe(true);
    expect(isGatedHtmlAlias("/admin")).toBe(false);
  });
});

describe("middleware gates the .html alias exactly like the route", () => {
  it("anon /admin.html is 403, same as /admin", async () => {
    const canonical = await mw("/admin");
    const alias = await mw("/admin.html");
    expect(canonical.status).toBe(403);
    expect(alias.status).toBe(canonical.status);
    expect(await alias.text()).toContain("Admin access only");
  });

  it("anon /admin/users.html is 403, same as /admin/users", async () => {
    expect((await mw("/admin/users")).status).toBe(403);
    expect((await mw("/admin/users.html")).status).toBe(403);
  });

  it.each([...PROTECTED_ROUTES])("anon %s.html redirects to login, same as %s", async (route) => {
    const canonical = await mw(route);
    const alias = await mw(`${route}.html`);
    expect(canonical.status).toBe(307);
    expect(alias.status).toBe(canonical.status);
    expect(alias.headers.get("location") || "").toContain("/login");
  });

  describe("nested .html aliases of protected routes are gated too", () => {
    it.each([...PROTECTED_ROUTES])("anon %s/<page>.html redirects to login, same as the route", async (route) => {
      const res = await mw(`${route}/some-page.html`);
      expect(res.status).toBe(307);
      expect(res.headers.get("location") || "").toContain("/login");
    });
  });

  it("a verified admin still gets through /admin.html - the fix is invisible to him", async () => {
    const res = await mw("/admin.html", { authorization: "Bearer tok-admin" });
    expect(res.status).not.toBe(403);
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });

  it("public routes are untouched in both forms", async () => {
    // Re-cut 29 Dec 2026: /worldwide is no longer public - the page was removed on the owner's call and the path
    // redirects to the feed, so it belongs with the retired routes below, not in this list.
    for (const p of ["/pricing", "/pricing.html"]) {
      const res = await mw(p);
      expect(res.status, p).not.toBe(403);
      expect(res.headers.get("x-middleware-next"), p).toBe("1");
    }
  });
});

describe("the retired worldwide directory redirects in middleware", () => {
  // Owner, 29 Dec 2026 (verbatim): "Ye wala page hatao." The page is gone, so an old link, share or search result
  // has to land on the feed instead of a 404 - the same treatment the /remote section got on 21 Dec. These cells are
  // the whole protection: the route file is deleted, so nothing else would notice the redirect rule going away.
  it("sends the page and anything under it to the feed", async () => {
    for (const p of ["/worldwide", "/worldwide/", "/worldwide/openai", "/worldwide?page=2"]) {
      const res = await mw(p);
      expect(res.status, p).toBe(301);
      expect(res.headers.get("location"), p).toContain("/jobs");
    }
  });

  it("leaves a path that only starts with the word alone", async () => {
    const res = await mw("/worldwides");
    expect(res.status).not.toBe(301);
  });
});

describe("the retired job detail route redirects in middleware", () => {
  // 12 Dec, production: /jobs/detail answered 308 to itself. The rules in public/_redirects do not apply on
  // this deployment (the build script replaces that file, and the host ignores it), and the 308 carried
  // x-matched-path: /jobs/detail with Vary: RSC, Next-Router-State-Tree, so it was the app's own URL handling.
  // Middleware is the layer that is proven to redirect here, so the redirect lives there.
  it("sends /jobs/detail to the feed and keeps the query string", async () => {
    const res = await mw("/jobs/detail?id=abc123");
    expect(res.status).toBe(301);
    const location = res.headers.get("location") || "";
    expect(location).toContain("/jobs?");
    expect(location).toContain("id=abc123");
    expect(location).not.toContain("/jobs/detail");
  });

  it("does the same for a trailing-slash form, which is what the host normalises to", async () => {
    const res = await mw("/jobs/detail/?id=abc123");
    expect(res.status).toBe(301);
    expect(res.headers.get("location") || "").toContain("id=abc123");
  });

  it("leaves the feed itself alone", async () => {
    const res = await mw("/jobs?id=abc123");
    expect(res.status).not.toBe(301);
  });
});

describe("every retired /jobs/<slug> link redirects in middleware, not just /jobs/detail", () => {
  // #1833 closed /jobs/detail and left the rest of its class open: /jobs/:id and /jobs/* are redirect sources
  // in public/_redirects, which this host ignores, so a legacy /jobs/legacy-slug-123 dead-ended at a 404.
  it("sends a legacy slug to the feed", async () => {
    const res = await mw("/jobs/legacy-slug-123");
    expect(res.status).toBe(301);
    const location = res.headers.get("location") || "";
    expect(location).toContain("/jobs");
    expect(location).not.toContain("legacy-slug-123");
  });

  it("keeps the query string, the same way /jobs/detail does", async () => {
    const res = await mw("/jobs/legacy-slug-123?utm_source=chat&id=7");
    expect(res.status).toBe(301);
    const location = res.headers.get("location") || "";
    expect(location).toContain("utm_source=chat");
    expect(location).toContain("id=7");
  });

  it("catches a deeper path under /jobs too", async () => {
    const res = await mw("/jobs/some/deeper/slug");
    expect(res.status).toBe(301);
    expect(res.headers.get("location") || "").toContain("/jobs");
  });

  it("leaves the interview-pack rule in front of the catch-all", async () => {
    // Both rules currently land on /jobs, so the response cannot tell them apart; what matters is that the
    // interview-pack rule still claims the path first, so its destination can change without the catch-all
    // swallowing it. The rule sits above the catch-all in middlewareImpl for exactly that reason.
    const res = await mw("/jobs/legacy-slug-123/interview-pack");
    expect(res.status).toBe(301);
    expect(res.headers.get("location") || "").toContain("/jobs");
  });

  it("leaves the feed itself alone", async () => {
    const res = await mw("/jobs");
    expect(res.status).not.toBe(301);
  });

  it("would leave a real sub-route alone if one existed", () => {
    expect(isKnownJobsSubroute("/jobs/detail")).toBe(false);
    expect(isKnownJobsSubroute("/jobs/detail", ["detail"])).toBe(true);
    expect(isKnownJobsSubroute("/jobs/detail/deeper", ["detail"])).toBe(true);
    expect(isKnownJobsSubroute("/jobs/", ["detail"])).toBe(false);
    // The rule itself, not only the helper: a route the app serves must survive the catch-all.
    expect(retiredJobsPathRedirect("/jobs/detail", ["detail"])).toBeNull();
    expect(retiredJobsPathRedirect("/jobs/legacy-slug-123", ["detail"])).toBe("/jobs");
    expect(retiredJobsPathRedirect("/jobs", ["detail"])).toBeNull();
    expect(retiredJobsPathRedirect("/jobs.html", ["detail"])).toBeNull();
    // The feed with a trailing slash stays the feed: scripts/test-early-access.ts pins that it does not redirect.
    expect(retiredJobsPathRedirect("/jobs/")).toBeNull();
    expect(retiredJobsPathRedirect("/jobs//")).toBeNull();
  });
});

describe("public/_redirects covers every gated .html alias", () => {
  const redirects = readFileSync(path.resolve(__dirname, "../../../../public/_redirects"), "utf8");

  const forcedRuleFor = (route: string) =>
    new RegExp(`^${route}\\.html\\s+${route}\\s+301!\\s*$`, "m").test(redirects);

  it.each(["/admin", ...PROTECTED_ROUTES])("%s.html is redirected to %s with a forced rule", (route) => {
    expect(forcedRuleFor(route), `missing "${route}.html ${route} 301!" in public/_redirects`).toBe(true);
  });
});
