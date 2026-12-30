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
import { DEMO_CATEGORY_NO_PICK } from "@/lib/demo/demoCategoryCookie";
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
const db = vi.hoisted(() => ({
  mode: "error" as "error" | "throw" | "empty" | "completed",
  gateReports: [] as Array<{ request: Request; reason: string }>,
}));

vi.mock("@/lib/auth/onboardingGateConfig", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/onboardingGateConfig")>();
  return {
    ...actual,
    reportOnboardingGateOpen: (
      request: Request,
      reason: "read-failed" | "unconfigured",
      report?: (r: Request, e: unknown) => void
    ) => {
      db.gateReports.push({ request, reason });
      return actual.reportOnboardingGateOpen(request, reason, report);
    },
  };
});

function client(initialTable?: string) {
  let currentTable: string | undefined = initialTable;
  const answer = () => {
    if (db.mode === "error") {
      return { data: null, error: { code: "57P01", message: "terminating connection due to administrator command" } };
    }
    if (db.mode === "completed") {
      if (currentTable === "deleted_account_tombstones") return { data: null, error: null };
      if (currentTable === "user_preferences") {
        return {
          data: { user_id: READER.id, onboarding_completed: true, roles: ["Software Engineer"], deleted_at: null },
          error: null,
        };
      }
      if (currentTable === "onboarding_resume_uploads") {
        return { data: { storage_path: "resumes/r1.pdf" }, error: null };
      }
      if (currentTable === "onboarding_resume_profiles") {
        return { data: { parse_status: "parsed", source_storage_path: "resumes/r1.pdf" }, error: null };
      }
      return { data: { id: "resume-1", user_id: READER.id }, error: null };
    }
    return { data: null, error: null };
  };
  const resolveAnswer = () =>
    db.mode === "throw" ? Promise.reject(new Error("db connection dropped")) : Promise.resolve(answer());
  const chain: any = new Proxy(function () {}, {
    get: (_t, p) => {
      if (p === "from") return (table: string) => { currentTable = table; return chain; };
      if (p === "then") return (ok: (v: unknown) => void, fail?: (e: unknown) => void) => resolveAnswer().then(ok, fail);
      if (p === "maybeSingle" || p === "single") return () => resolveAnswer();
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
  db.gateReports = [];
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
const signedInRequest = (path = "/jobs", opts: { category?: boolean; done?: boolean } = {}) => {
  const request = new NextRequest("http://localhost:3000" + path, { headers: {} });
  request.cookies.set("sb-testref-auth-token", "session");
  request.cookies.set("sb-access-token", "tok-reader");
  // A category is present only when a cell asks for one (29 Dec 2026): the completed-account cells here are about the
  // onboarding read answering, not about the category step, so they hold the category still as picked.
  if (opts.category) request.cookies.set("cm_demo_category", "engineering");
  // A cookie the gate no longer writes or reads (30 Dec 2026). Cells set it to prove a stale one changes nothing.
  if (opts.done) request.cookies.set("cm_onb_done", "1");
  return request;
};

const run = async (path = "/jobs", opts: { category?: boolean; done?: boolean } = {}) => {
  const { middleware } = await import("@/middleware");
  return middleware(signedInRequest(path, opts));
};

describe("/jobs onboarding gate: a broken profile read serves the feed", () => {
  it("answers the page, not a redirect, when every onboarding read fails", async () => {
    db.mode = "error";
    const res = await run();
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBeLessThan(300);
  });

  // The claim this change makes is not "the gate now answers X". It is "the gate no longer reads cm_onb_done", and the
  // way to hold that is a differential: the same request twice, once carrying a stale cookie and once without, with the
  // two answers asserted identical - status, destination, and the demo-window marker. A cell that names one destination
  // has to be re-checked every time the gate's destination changes; this one cannot be wrong about it.
  //
  // The state is the one where the cookie used to change the answer: an account whose onboarding read says "unfinished",
  // with no category in the browser. On the base, the cookie short-circuited the read and served the page while the same
  // request without it went to the category step - which is what reds there and what this cell proves is gone.
  it("a stale cm_onb_done=1 changes nothing about the answer", async () => {
    db.mode = "empty";
    const withCookie = await run("/jobs", { done: true });
    const withoutCookie = await run("/jobs", { done: false });
    const answer = (res: Response) => ({
      status: res.status,
      location: res.headers.get("location"),
      demoWindow: (res.headers.get("set-cookie") || "").includes("cm_demo_window=1"),
    });
    expect(answer(withCookie)).toEqual(answer(withoutCookie));
  });

  it("a finished account still reaches the feed, cookie or no cookie", async () => {
    db.mode = "completed";
    const res = await run("/jobs", { category: true, done: true });
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBeLessThan(300);
  });

  // The gate no longer caches its answer in a cookie (30 Dec 2026), so a stale one from before the change must not
  // stand in for a read that failed: the request carries cm_onb_done=1 and the failed read still serves the page.
  it("fails open on a request carrying a stale cm_onb_done=1", async () => {
    db.mode = "error";
    const res = await run("/jobs", { done: true });
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBeLessThan(300);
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

  // SPEC 20 (29 Dec 2026): the no-pick sentinel is the reason that cell above still has a reader in it. The skip button
  // records "the step was answered, nothing was picked", and the gate must treat that exactly like a known category -
  // serve the page and mark the arrival - because the alternative is the reader who just continued being sent back to
  // the picker they just left, which is the dead end the button exists to prevent.
  it("serves the page for a reader who answered the category step without picking", async () => {
    db.mode = "empty";
    const request = signedInRequest("/jobs");
    request.cookies.set("cm_demo_category", DEMO_CATEGORY_NO_PICK);
    const { middleware } = await import("@/middleware");
    const res = await middleware(request);
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBeLessThan(300);
    expect(res.headers.get("set-cookie") || "").toContain("cm_demo_window=1");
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

  it("reports read-failed exactly once and still serves the page when the onboarding read errors", async () => {
    db.mode = "error";
    const res = await run();
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBeLessThan(300);
    expect(db.gateReports.map((r) => r.reason)).toEqual(["read-failed"]);
  });

  it("reports read-failed exactly once and still serves the page when the onboarding read throws", async () => {
    db.mode = "throw";
    const res = await run();
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBeLessThan(300);
    expect(db.gateReports.map((r) => r.reason)).toEqual(["read-failed"]);
  });

  it("reports nothing when the onboarding read succeeds", async () => {
    db.mode = "completed";
    const completedRes = await run("/jobs", { category: true });
    expect(completedRes.headers.get("location")).toBeNull();
    expect(completedRes.status).toBeLessThan(300);
    expect(db.gateReports).toEqual([]);

    db.mode = "empty";
    const emptyRes = await run();
    expect(emptyRes.headers.get("location") || "").toContain("/demo");
    expect(db.gateReports).toEqual([]);
  });
});
