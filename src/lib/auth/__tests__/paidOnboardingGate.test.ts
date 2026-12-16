// @vitest-environment node
//
// Payment before onboarding (owner, 16 Dec 2026, app chat): "signup karana signup ke baad payment karna
// uske baad hi onboarding and resume".
//
// These are behavioural tests: a real request goes through the middleware and the response is read.
// The entitlement module is mocked so the three answers it can give - paid, unpaid, and a read that
// failed - are each exercised, because the whole point of the tri-state is that the third one must not
// behave like the second.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const READER = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "reader@example.com",
  email_confirmed_at: "2026-01-01T00:00:00Z",
  app_metadata: { provider: "email", providers: ["email"] },
};

/** "empty": an account that has done no onboarding work. "completed": one that has. */
const db = vi.hoisted(() => ({ mode: "empty" as "empty" | "completed" }));
/** What the plan read answers. "unknown" is the failed read. */
const plan = vi.hoisted(() => ({ state: "unpaid" as "paid" | "unpaid" | "unknown" }));

/**
 * A Supabase-shaped client that answers per table, because the two reads in this gate disagree on
 * purpose: a finished account must have a profiles row and must NOT have a deletion tombstone.
 */
function chainFor(table: string) {
  const answer = () => {
    if (db.mode === "completed" && table === "profiles") {
      return { data: { user_id: READER.id, onboarding_completed_at: "2026-01-01T00:00:00Z" }, error: null };
    }
    return { data: null, error: null };
  };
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

function client() {
  return chainFor("");
}

vi.mock("@supabase/supabase-js", () => ({ createClient: () => client() }));
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: { getUser: async () => ({ data: { user: READER }, error: null }) },
    from: (table: string) => chainFor(table),
  }),
}));
vi.mock("@/lib/admin/auditLog", () => ({ logAdminAction: async () => {} }));
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
vi.mock("@/lib/security/authMonitor", () => ({ noteAdminAuthFailure: async () => {}, getRequestIp: () => "203.0.113.9" }));
vi.mock("@/lib/security/progressiveLockout", () => ({
  isLockedOut: async () => ({ locked: false }),
  recordFailureAndMaybeLock: async () => ({ locked: false }),
}));
// The one read this file is about. "unknown" is null, the same value the real module returns when its
// read fails - which is the case that must fall through instead of blocking.
vi.mock("@/lib/billing/serverEntitlement", () => ({
  getServerEntitlementOrNull: async () => {
    if (plan.state === "unknown") return null;
    return {
      isPro: plan.state === "paid",
      status: plan.state === "paid" ? "active" : "none",
      planName: plan.state === "paid" ? "Monthly" : "Free Tier",
      inGracePeriod: false,
    };
  },
  getServerEntitlement: async () => ({
    isPro: plan.state === "paid",
    status: plan.state === "paid" ? "active" : "none",
    planName: plan.state === "paid" ? "Monthly" : "Free Tier",
    inGracePeriod: false,
  }),
}));
vi.stubGlobal("fetch", async (u: unknown) => {
  throw new Error("network disabled in tests: " + String(u).slice(0, 40));
});

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "svc-test";
  db.mode = "empty";
  plan.state = "unpaid";
  (globalThis as any).__mockSupabaseClient = {
    auth: {
      getUser: async (token: string) =>
        token === "tok-reader"
          ? { data: { user: READER }, error: null }
          : { data: { user: null }, error: new Error("invalid token") },
      signOut: async () => {},
    },
    from: (table: string) => chainFor(table),
  };
});

const signedInRequest = (path: string) => {
  const request = new NextRequest("http://localhost:3000" + path, { headers: {} });
  request.cookies.set("sb-testref-auth-token", "session");
  request.cookies.set("sb-access-token", "tok-reader");
  return request;
};

const run = async (path: string) => {
  const { middleware } = await import("@/middleware");
  return middleware(signedInRequest(path));
};

const location = (res: Response) => res.headers.get("location") || "";

describe("payment before onboarding", () => {
  it("sends an unpaid, unfinished account to pricing and carries the feed as its destination", async () => {
    const res = await run("/jobs");
    expect(location(res)).toContain("/pricing?next=");
    expect(decodeURIComponent(location(res))).toContain("/jobs");
  });

  it("sends an unpaid reader away from onboarding too, carrying the onboarding arrival", async () => {
    const res = await run("/onboarding?next=%2Fjobs");
    expect(location(res)).toContain("/pricing?next=");
    // The onboarding arrival is carried through as the pricing page's own `next`, so payment can hand
    // the reader straight back to it. It is encoded twice by then, hence the double decode.
    expect(decodeURIComponent(decodeURIComponent(location(res)))).toContain("/onboarding?next=/jobs");
  });

  it("lets a paid, unfinished account reach onboarding instead of pricing", async () => {
    plan.state = "paid";
    const res = await run("/jobs");
    expect(location(res)).toContain("/onboarding");
    expect(location(res)).not.toContain("/pricing");
  });

  it("serves onboarding to a paid account", async () => {
    plan.state = "paid";
    const res = await run("/onboarding?next=%2Fjobs");
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });

  it("fails open: a plan read that failed is not evidence the reader has not paid", async () => {
    plan.state = "unknown";
    const res = await run("/jobs");
    expect(location(res)).toContain("/onboarding");
    expect(location(res)).not.toContain("/pricing");
  });

  it("never asks a finished account to pay: onboarding completion is what grandfathers it", async () => {
    db.mode = "completed";
    const feed = await run("/jobs");
    expect(feed.headers.get("location")).toBeNull();
    const onboarding = await run("/onboarding?next=%2Fjobs");
    expect(location(onboarding)).toContain("/jobs");
  });

  it("cannot loop: the page it redirects to is served, not redirected again", async () => {
    const first = await run("/jobs");
    const target = new URL(location(first));
    expect(target.pathname).toBe("/pricing");
    const second = await run(target.pathname + target.search);
    expect(second.headers.get("location")).toBeNull();
    expect(second.status).toBe(200);
  });

  it("leaves the demo funnel's own onboarding arrival alone while that surface keeps the 14 Dec order", async () => {
    const res = await run("/onboarding?requireResume=1&next=%2Fpricing%3Fdemo%3D1");
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });
});
