// SEC-TASK 4: admin access matrix with mocked auth. Copy of PR #1103 tests/security/adminAccess.test.ts at a path the
// root vitest config (and so CI) collects. Assertions unchanged; only API_ROOT is re-pointed. Keep this file once both
// land and drop tests/security/ (or keep #1103 and delete this one): never both.
// Two layers, both must hold on their own:
//  1. middleware gate for /admin pages and /api/admin/** (403 unless verified admin)
//  2. every /api/admin route handler's own verifyAdminSession check (defence in depth)
// Includes #1046 (/admin/users/detail page + /api/admin/users/detail) and pins #1052 (bearer -> cookie fallback).
import { readdirSync, statSync } from "node:fs";
import path from "node:path";
import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const m = vi.hoisted(() => ({ getUser: vi.fn() }));

// Any chained Supabase query resolves to an empty result, so an admin request runs past the guard without a DB.
vi.mock("@supabase/supabase-js", () => {
  const chain = (): any =>
    new Proxy(function () {}, {
      get: (_t, p) => (p === "then" ? (ok: (v: unknown) => void) => ok({ data: [], error: null, count: 0 }) : chain()),
      apply: () => chain(),
    });
  const auth = new Proxy({}, { get: (_t, p) => (p === "getUser" ? (t: string) => m.getUser(t) : chain()) });
  return { createClient: () => new Proxy({}, { get: (_t, p) => (p === "auth" ? auth : chain()) }) };
});
// No network: the audit log is mocked and any other fetch fails loudly (the prod Supabase URL is the code default).
vi.mock("@/lib/admin/auditLog", () => ({ logAdminAction: async () => {} }));
vi.stubGlobal("fetch", async (u: unknown) => {
  throw new Error("network disabled in tests/security: " + String(u).slice(0, 40));
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@/lib/security/authMonitor", () => ({ noteAdminAuthFailure: async () => {}, getRequestIp: () => "203.0.113.9" }));
vi.mock("@/lib/security/progressiveLockout", () => ({
  isLockedOut: async () => ({ locked: false }),
  recordFailureAndMaybeLock: async () => ({ locked: false }),
}));

import { ADMIN_EMAIL } from "@/lib/admin/allowList.server";

const ADMIN = {
  id: "00000000-0000-4000-8000-000000000001",
  email: ADMIN_EMAIL,
  email_confirmed_at: "2026-01-01T00:00:00Z",
  app_metadata: { provider: "google", providers: ["google"] },
};
const NON_ADMIN = { ...ADMIN, id: "00000000-0000-4000-8000-000000000002", email: "someone@example.com" };
const UNVERIFIED_ADMIN = { ...ADMIN, email_confirmed_at: null, confirmed_at: null };
const EMAIL_ONLY_ADMIN = { ...ADMIN, app_metadata: { provider: "email", providers: ["email"] } };
const TOKENS: Record<string, unknown> = { "tok-admin": ADMIN, "tok-user": NON_ADMIN, "tok-unverified": UNVERIFIED_ADMIN, "tok-email": EMAIL_ONLY_ADMIN };

const sessionCookie = (token: string) => `sb-proj-auth-token=${encodeURIComponent(JSON.stringify({ access_token: token }))}`;

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "svc-test";
  m.getUser.mockReset();
  m.getUser.mockImplementation(async (t: string) =>
    TOKENS[t] ? { data: { user: TOKENS[t] }, error: null } : { data: { user: null }, error: new Error("invalid token") },
  );
  // middleware's NODE_ENV=test hook (src/middleware.ts verifyAuthenticatedRequest)
  (globalThis as any).__mockSupabaseClient = { auth: { getUser: (t: string) => m.getUser(t), signOut: async () => {} } };
});
afterEach(() => {
  delete (globalThis as any).__mockSupabaseClient;
});

// ---------------------------------------------------------------- 1. middleware gate
describe("middleware admin gate", () => {
  const PAGES = ["/admin", "/admin/users", "/admin/users/detail?userId=" + NON_ADMIN.id, "/admin/errors"];
  const APIS = ["/api/admin/users", "/api/admin/users/detail?userId=" + NON_ADMIN.id, "/api/admin/stats"];
  const mw = async (p: string, headers: Record<string, string> = {}) => {
    const { middleware } = await import("@/middleware");
    return middleware(new NextRequest("http://localhost:3000" + p, { headers }));
  };

  it.each([...PAGES, ...APIS])("anon -> 403 on %s", async (p) => {
    expect((await mw(p)).status).toBe(403);
  });
  it.each([...PAGES, ...APIS])("signed-in non-admin -> 403 on %s", async (p) => {
    expect((await mw(p, { authorization: "Bearer tok-user" })).status).toBe(403);
  });
  it.each(["tok-unverified", "tok-email", "tok-bogus"])("admin email without verified Google session (%s) -> 403", async (t) => {
    expect((await mw("/admin/users", { authorization: `Bearer ${t}` })).status).toBe(403);
  });
  it.each([...PAGES, ...APIS])("verified admin passes on %s", async (p) => {
    const res = await mw(p, { authorization: "Bearer tok-admin" });
    expect(res.status).not.toBe(403);
    expect(res.headers.get("x-middleware-next")).toBe("1");
  });
});

// ---------------------------------------------------------------- 2. route handlers
const API_ROOT = path.resolve(__dirname, "../../../app/api/admin");
const ROUTES = (function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((f) => {
    const p = path.join(dir, f);
    if (statSync(p).isDirectory()) return f === "__tests__" ? [] : walk(p);
    return f === "route.ts" ? ["/api/admin" + path.relative(API_ROOT, dir).replace(/\\/g, "/").replace(/^(?=.)/, "/")] : [];
  });
})(API_ROOT).sort();
const METHODS = ["GET", "POST", "PUT", "PATCH", "DELETE"] as const;

async function handlers(route: string) {
  const mod = await import(/* @vite-ignore */ path.join(API_ROOT, route.replace("/api/admin", ""), "route.ts"));
  return METHODS.filter((k) => typeof mod[k] === "function").map((k) => [k, mod[k]] as const);
}
const call = (fn: (r: Request) => Promise<Response>, method: string, route: string, headers: Record<string, string> = {}) =>
  fn(
    new NextRequest(`http://localhost:3000${route}?userId=${NON_ADMIN.id}`, {
      method,
      headers: { "content-type": "application/json", ...headers },
      body: method === "GET" ? undefined : JSON.stringify({ userId: NON_ADMIN.id, email: "x@example.com", id: "1" }),
    }),
  );

describe("admin route handlers (own guard, without middleware)", () => {
  it("covers every /api/admin route, including #1046 users/detail", () => {
    expect(ROUTES).toContain("/api/admin/users/detail");
    expect(ROUTES.length).toBeGreaterThanOrEqual(10);
  });

  it.each(ROUTES)("%s: anon and non-admin are rejected, admin passes", async (route) => {
    const hs = await handlers(route);
    expect(hs.length).toBeGreaterThan(0);
    for (const [method, fn] of hs) {
      expect([401, 403], `${method} ${route} anon`).toContain((await call(fn, method, route)).status);
      expect([401, 403], `${method} ${route} non-admin bearer`).toContain(
        (await call(fn, method, route, { authorization: "Bearer tok-user" })).status,
      );
      expect([401, 403], `${method} ${route} non-admin cookie`).toContain(
        (await call(fn, method, route, { cookie: sessionCookie("tok-user") })).status,
      );
      const admin = await call(fn, method, route, { authorization: "Bearer tok-admin" });
      expect([401, 403], `${method} ${route} admin`).not.toContain(admin.status);
    }
  });
});

// ---------------------------------------------------------------- #1052 cookie fallback pin
describe("#1052 bearer -> cookie fallback on an admin route", () => {
  const route = "/api/admin/users/detail";
  it("stale bearer + valid admin cookie passes", async () => {
    const [[method, fn]] = await handlers(route);
    const res = await call(fn, method, route, { authorization: "Bearer stale", cookie: sessionCookie("tok-admin") });
    expect([401, 403]).not.toContain(res.status);
  });
  it("cookie-only admin session passes", async () => {
    const [[method, fn]] = await handlers(route);
    expect([401, 403]).not.toContain((await call(fn, method, route, { cookie: sessionCookie("tok-admin") })).status);
  });
  it("stale bearer and missing cookie is denied", async () => {
    const [[method, fn]] = await handlers(route);
    expect((await call(fn, method, route, { authorization: "Bearer stale" })).status).toBe(403);
  });
  it("stale bearer + non-admin cookie is denied", async () => {
    const [[method, fn]] = await handlers(route);
    expect((await call(fn, method, route, { authorization: "Bearer stale", cookie: sessionCookie("tok-user") })).status).toBe(403);
  });
});
