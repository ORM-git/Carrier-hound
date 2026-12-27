// @vitest-environment node
//
// The /jobs onboarding gate must never turn a slow or broken profile read into a blocked feed.
// Owner's rule (10 Dec): the feed requires a finished profile, and the gate fails open - a database
// blip serves the page rather than bouncing a real reader to onboarding or answering 503.
//
// These are behavioural tests: a real request goes through the middleware and the response is read.
// The source-text assertion in jobsOnboardingGateWiring.test.ts guards the shape; this file guards
// the behaviour, so a refactor that keeps the shape but closes the gate fails here.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const READER = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "reader@example.com",
  email_confirmed_at: "2026-01-01T00:00:00Z",
  app_metadata: { provider: "email", providers: ["email"] },
};

/**
 * A Supabase-shaped client. `mode` decides what every read answers:
 *   "error" - every query fails, the case where the profile read is broken.
 *   "empty" - every query answers with no row, the case of an account that has done no onboarding.
 */
const db = vi.hoisted(() => ({ mode: "error" as "error" | "empty" }));

function client() {
  const answer = () =>
    db.mode === "error"
      ? { data: null, error: { code: "57P01", message: "terminating connection due to administrator command" } }
      : { data: null, error: null };
  const chain: any = new Proxy(function () {}, {
    get: (_t, p) => {
      if (p === "then") return (ok: (v: unknown) => void) => ok(answer());
      if (p === "maybeSingle" || p === "single") return async () => answer();
      return chain;
    },
    apply: () => chain,
  });
  return chain;
}

vi.mock("@supabase/supabase-js", () => ({ createClient: () => client() }));
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({ auth: { getUser: async () => ({ data: { user: READER }, error: null }) }, from: client }),
}));
vi.mock("@/lib/admin/auditLog", () => ({ logAdminAction: async () => {} }));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@/lib/security/authMonitor", () => ({ noteAdminAuthFailure: async () => {}, getRequestIp: () => "203.0.113.9" }));
vi.mock("@/lib/security/progressiveLockout", () => ({
  isLockedOut: async () => ({ locked: false }),
  recordFailureAndMaybeLock: async () => ({ locked: false }),
}));
vi.stubGlobal("fetch", async (u: unknown) => {
  throw new Error("network disabled in tests: " + String(u).slice(0, 40));
});

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "svc-test";
  db.mode = "error";
  (globalThis as any).__mockSupabaseClient = {
    auth: {
      getUser: async (token: string) =>
        token === "tok-reader"
          ? { data: { user: READER }, error: null }
          : { data: { user: null }, error: new Error("invalid token") },
      signOut: async () => {},
    },
    from: client,
  };
});

/** A signed-in request. The sb-*-auth-token cookie is what the gate looks for. */
const signedInRequest = (path = "/jobs") => {
  const request = new NextRequest("http://localhost:3000" + path, { headers: {} });
  request.cookies.set("sb-testref-auth-token", "session");
  request.cookies.set("sb-access-token", "tok-reader");
  return request;
};

const run = async (path = "/jobs") => {
  const { middleware } = await import("@/middleware");
  return middleware(signedInRequest(path));
};

describe("/jobs onboarding gate: a broken profile read serves the feed", () => {
  it("answers the page, not a redirect, when every onboarding read fails", async () => {
    db.mode = "error";
    const res = await run();
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBeLessThan(300);
  });

  it("does not cache a positive answer when the read failed", async () => {
    db.mode = "error";
    const res = await run();
    const set = res.headers.get("set-cookie") || "";
    expect(set).not.toContain("cm_onb_done=1");
  });

  // The positive control: without this, the two tests above would pass on a gate that never redirects
  // at all, which is the opposite defect. It is the reason this file exists.
  //
  // Owner, 19 Dec 2026: an unfinished, unpaid reader who asked for /jobs is no longer sent to /start. He is sent to the
  // category step, because the category - not onboarding - is what the five open cards need, and /start's own Jobs
  // branch sends a Jobs destination straight back to /jobs, which is the circle he sat in on his PC (measured 19 Dec:
  // /jobs -> 307 /start?next=%2Fjobs -> /jobs, no screen in between). The paid path still goes to onboarding; it is
  // covered in paidOnboardingGate.test.ts.
  it("sends a signed-in account with no onboarding work and no plan to the category step, not to /start", async () => {
    db.mode = "empty";
    const res = await run();
    const location = res.headers.get("location") || "";
    expect(location).not.toContain("/start");
    expect(location).toContain("/demo");
    expect(location).toContain("phase=category");
    expect(decodeURIComponent(location)).toContain("next=/jobs");
  });

  // The reader who has already picked a category: the page is served, and the arrival carries the marker the page reads
  // to open the demo's window. This is the half that ends the bounce for the reader who is in it.
  it("serves the page, and marks the arrival, when the category is already known", async () => {
    db.mode = "empty";
    const request = signedInRequest("/jobs");
    request.cookies.set("cm_demo_category", "engineering");
    const { middleware } = await import("@/middleware");
    const res = await middleware(request);
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBeLessThan(300);
    const set = res.headers.get("set-cookie") || "";
    expect(set).toContain("cm_demo_window=1");
  });

  // The failure mode worth losing sleep over: a gate that redirects a page into itself. The target of
  // the /jobs redirect must be a page the gate does not touch, so an unfinished reader always has
  // somewhere to land.
  it("cannot loop: the page it redirects to is not itself gated", async () => {
    db.mode = "empty";
    const first = await run("/jobs");
    const location = first.headers.get("location") || "";
    expect(location).toContain("/demo");
    const target = new URL(location);
    const second = await run(target.pathname + target.search);
    // The page is served, not redirected again: that is what makes the loop impossible.
    expect(second.headers.get("location")).toBeNull();
    expect(second.status).toBe(200);
  });
});
