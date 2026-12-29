// @vitest-environment node
//
// Matches setup before payment (owner, 27 Dec 2026, app chat: "Matches setup pehele"), which reverses the 16 Dec order
// these cases were first written for ("signup karana signup ke baad payment karna uske baad hi onboarding and resume").
// The setup screen and the plans page both still exist, unchanged; what moved is which of them a reader reaches first.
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
  const POINTER = "reader/onboarding/cv.pdf";
  const answer = () => {
    if (db.mode === "completed" && table === "profiles") {
      return { data: { user_id: READER.id, onboarding_completed_at: "2026-01-01T00:00:00Z" }, error: null };
    }
    // A finished account holds a readable resume too (22 Dec: the feed gate now asks). Without these two rows the
    // fixture would be an account that completed onboarding with nothing to score, which the gate sends back to the
    // resume step - and this cell would then be measuring the resume gate instead of the paid one.
    // ...and the preferences the feed is built from. A finished account in production always has roles here; without
    // this row the fixture is a resume-only account, which since 26 Dec 2026 is not a finished account at all.
    if (db.mode === "completed" && table === "user_preferences") {
      return { data: { user_id: READER.id, onboarding_completed: true, roles: ["Engineer"], deleted_at: null }, error: null };
    }
    if (db.mode === "completed" && table === "onboarding_resume_uploads") {
      return { data: { storage_path: POINTER }, error: null };
    }
    if (db.mode === "completed" && table === "onboarding_resume_profiles") {
      return { data: { parse_status: "parsed", source_storage_path: POINTER }, error: null };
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
const session = vi.hoisted(() => ({ signedIn: true }));
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async () =>
        session.signedIn
          ? { data: { user: READER }, error: null }
          : { data: { user: null }, error: new Error("no session") },
    },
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
  session.signedIn = true;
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

const signedInRequest = (path: string, opts: { category?: boolean } = {}) => {
  const request = new NextRequest("http://localhost:3000" + path, { headers: {} });
  request.cookies.set("sb-testref-auth-token", "session");
  request.cookies.set("sb-access-token", "tok-reader");
  // A category is only present when a cell asks for one (29 Dec 2026). It is not a default: on the unpaid branch the
  // cookie is the difference between the category step and a served feed, so a default would have rewritten those
  // cells rather than holding a neighbour still. The category gate's own cells live in jobsCategoryGate.test.ts.
  if (opts.category) request.cookies.set("cm_demo_category", "engineering");
  return request;
};

const run = async (path: string, opts: { category?: boolean } = {}) => {
  const { middleware } = await import("@/middleware");
  return middleware(signedInRequest(path, opts));
};

const location = (res: Response) => res.headers.get("location") || "";

/**
 * No cookies and no session: the visitor the auth gate sends to /login.
 *
 * The middleware decides "no session" at hasSupabaseAuthCookie before it builds any client, so the cookie is the seam
 * this case depends on - a request that arrives with one, from another file in the shard or from a shared jar, is
 * treated as signed in and never reaches /login. The session seam and the admin-client global are both set explicitly
 * here too, so the result cannot depend on which file ran first in the shard. Each case asserts the premise.
 */
const anonymousRequest = (path: string) =>
  new NextRequest("http://localhost:3000" + path, { headers: { cookie: "" } });
const asAnonymous = () => {
  session.signedIn = false;
  delete (globalThis as any).__mockSupabaseClient;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://test.supabase.co";
};

const returnToOf = (res: Response) => new URL(location(res)).searchParams.get("returnTo") || "";

describe("payment before onboarding", () => {
  // Owner, 16 Dec 2026: the choice came first - Sign up or View demo - because the demo runs before payment.
  // Owner, 19 Dec 2026: that is no longer the first stop for a gated /jobs reader. After sign-in the reader picks a
  // category - the default is already set - and then lands on the feed, so the destination of an unpaid /jobs request
  // is the demo's category step, carrying /jobs as its own next=. The choice page still comes before payment on the
  // other arrivals, and the /start cases below still assert it. What these two assert is the half that has not
  // changed: the reader's own destination travels with them. A test that passes with the carrying removed is not a
  // test.
  it("sends an unpaid, unfinished account to the category step, carrying the feed as its destination", async () => {
    const res = await run("/jobs");
    const target = new URL(location(res));
    // The category step, named by its phase rather than by a path prefix: this is the demo page in its "category"
    // state, and a path-only assertion would pass for the tour, the pricing step or the demo's own landing.
    expect(target.pathname).toBe("/demo");
    expect(target.searchParams.get("phase")).toBe("category");
    expect(target.searchParams.get("next")).toBe("/jobs");
  });

  it("carries the reader's own query into the category step, not just the path", async () => {
    // A gated reader who was looking at one job must come back to that job, not to the bare feed.
    const res = await run("/jobs?id=job-123");
    const target = new URL(location(res));
    expect(target.pathname).toBe("/demo");
    expect(target.searchParams.get("phase")).toBe("category");
    expect(target.searchParams.get("next")).toBe("/jobs?id=job-123");
  });

  it("lets an unpaid reader into setup, with payment queued behind it", async () => {
    // Owner, 27 Dec 2026: "Matches setup pehele". This arrival used to be answered with the paywall (/start); setup is
    // the step that comes first now, and the plans page is what Finish hands the reader to.
    const res = await run("/onboarding?next=%2Fjobs");
    const target = new URL(location(res));
    expect(target.pathname).toBe("/onboarding");
    expect(location(res)).not.toContain("/start");
    expect(target.searchParams.get("next")).toBe("/pricing?next=%2Fjobs");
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

  it("a paid reader who signs in on the way to onboarding is sent there once, not to onboarding inside onboarding", async () => {
    // Finish lands on `next`. Wrapped twice, `next` is /onboarding again, and the reader who finished sees step 1.
    plan.state = "paid";
    const res = await run("/login?returnTo=%2Fonboarding%3Fnext%3D%252Fjobs");
    const target = new URL(location(res));
    expect(target.pathname).toBe("/onboarding");
    expect(target.searchParams.get("next")).toBe("/jobs");
  });

  it("fails open: a plan read that failed is not evidence the reader has not paid", async () => {
    plan.state = "unknown";
    const res = await run("/jobs");
    expect(location(res)).toContain("/onboarding");
    expect(location(res)).not.toContain("/pricing");
  });

  it("never asks a finished account to pay: onboarding completion is what grandfathers it", async () => {
    db.mode = "completed";
    // A finished reader who has picked a category: the card this changes is the category step, not this one.
    const feed = await run("/jobs", { category: true });
    expect(feed.headers.get("location")).toBeNull();
    const onboarding = await run("/onboarding?next=%2Fjobs");
    expect(location(onboarding)).toContain("/jobs");
  });

  it("cannot loop: the page it redirects to is served, not redirected again", async () => {
    const first = await run("/jobs");
    const target = new URL(location(first));
    expect(target.pathname).toBe("/demo");
    const second = await run(target.pathname + target.search);
    expect(second.headers.get("location")).toBeNull();
    expect(second.status).toBe(200);
  });

  it("keeps the demo's resume requirement across the sign-in hop", async () => {
    // Owner, 18 Dec: the demo's onboarding arrival carries its resume requirement in this route's own query. The login
    // redirect rebuilt the returnTo from `next` alone and dropped it, so a demo sign-up who signed in mid-funnel arrived
    // at onboarding with no requirement - the funnel said a resume was required and then forgot. This fails if the
    // requirement is dropped again, which is the only thing it is for.
    asAnonymous();
    const request = anonymousRequest("/onboarding?requireResume=1&next=%2Fpricing%3Fdemo%3D1");
    expect(request.cookies.getAll(), "this case is only meaningful for a visitor with no cookies").toHaveLength(0);
    const { middleware } = await import("@/middleware");
    const res = await middleware(request);
    expect(location(res)).toContain("/login");
    const returnTo = returnToOf(res);
    expect(returnTo, returnTo).toContain("requireResume=1");
    expect(returnTo).toContain("/onboarding");
    // The destination still travels, still validated.
    expect(decodeURIComponent(returnTo)).toContain("next=/pricing?demo=1");
  });

  it("does not invent a resume requirement for an ordinary onboarding arrival", async () => {
    asAnonymous();
    const request = anonymousRequest("/onboarding?next=%2Fjobs");
    expect(request.cookies.getAll(), "this case is only meaningful for a visitor with no cookies").toHaveLength(0);
    const { middleware } = await import("@/middleware");
    const res = await middleware(request);
    const returnTo = returnToOf(res);
    expect(returnTo).toContain("/onboarding");
    expect(returnTo).not.toContain("requireResume");
  });

  it("serves the demo funnel's own setup arrival instead of bouncing it, and keeps its resume requirement", async () => {
    // This arrival already names the plans page, so there is nothing to queue behind setup: it is the setup step, and
    // the page is served. Redirecting it to itself is the loop this case exists to rule out.
    const res = await run("/onboarding?requireResume=1&next=%2Fpricing%3Fdemo%3D1");
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBe(200);
  });
});

// Owner, 27 Dec 2026: "Matches setup pehele" put setup before payment, and these four cells asserted the diversion from
// the plans page into it. Owner, 28 Dec 2026: "onboarding shouldn't be before payment" reverses that, so the diversion
// is gone and the plans page is served to this reader again. The four states are the same ones; they are asserted in
// the other direction, positively: the page is served, with its status, and with no redirect - a cell that only said
// "no longer redirects" would pass on a page that answers 500.
describe("payment before matches setup (owner, 28 Dec 2026)", () => {
  it("serves the plans page to a signed-in reader who has neither finished setup nor paid", async () => {
    // The state the removed gate was about: signed in, unpaid, unfinished, and no positive-answer cookie. Asserted on
    // the request rather than assumed, because the gate keyed on that cookie being unset.
    const { ONBOARDING_DONE_COOKIE, middleware } = await import("@/middleware");
    const request = signedInRequest("/pricing");
    expect(request.cookies.get(ONBOARDING_DONE_COOKIE), "the diversion this replaces keyed on this cookie being unset").toBeUndefined();
    const res = await middleware(request);
    expect(location(res)).toBe("");
    expect(res.status).toBe(200);
  });

  it("serves the plans page with the reader's own query, instead of carrying it through a detour", async () => {
    // A demo exit carries demo=1, a locked job carries the job. Nothing carries them now: the reader pays on the page
    // that has the plans, and the page keeps its own query. A rewrite would move the reader with no Location header,
    // so the absence of one is part of the assertion.
    const res = await run("/pricing?next=%2Fjobs%3Fid%3Djob-7");
    expect(location(res)).toBe("");
    expect(res.status).toBe(200);
    expect(res.headers.get("x-middleware-rewrite")).toBeNull();
  });

  it("serves the plans page's .html alias, because it is the plans page", async () => {
    const res = await run("/pricing.html");
    expect(location(res)).toBe("");
    expect(res.status).toBe(200);
  });

  it("keeps the plans page for a guest", async () => {
    // The case a reader in production actually takes, and the reason removing the diversion is safe: no session and no
    // cookies, and the plans page belongs to the public-route branch. Asserted behaviourally here rather than left to
    // the source contract, which proves only that the diversion is not wired back - not that the page is served.
    const { middleware } = await import("@/middleware");
    const res = await middleware(anonymousRequest("/pricing"));
    expect(location(res)).toBe("");
    expect(res.status).toBe(200);
  });

  it("leaves a reader already mid-flow on the setup screen instead of throwing them back to the plans page", async () => {
    // Someone who is on setup today finishes in the order setup-then-payment. The arrival already names the plans page,
    // so there is nothing to queue behind it and the screen is served: no redirect, in either direction.
    const res = await run("/onboarding?next=%2Fpricing");
    expect(location(res)).toBe("");
    expect(res.status).toBe(200);
  });
});
