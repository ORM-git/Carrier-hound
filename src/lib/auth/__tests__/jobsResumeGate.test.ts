// @vitest-environment node
//
// The resume half of the /jobs gate (owner, 12 Dec 2026: "Resume ko mandatory kardo").
//
// These are behavioural cells: a real request goes through the middleware and the response is read. The onboarding
// answer is held still ("completed") so each cell decides one thing - whether the reader holds a resume the scorer can
// read. The positive control matters as much as the redirects: without it, a gate that redirects everyone would pass
// every negative cell here and lock paying readers out of their own feed.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const READER = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "reader@example.com",
  email_confirmed_at: "2026-01-01T00:00:00Z",
  app_metadata: { provider: "email", providers: ["email"] },
};

/**
 * What the resume tables answer.
 *   "none"    - a file on record was never parsed (or there is no file at all): no readable resume.
 *   "failed"  - a file is stored and the parse failed. A stored file that yielded no fields is not a resume.
 *   "parsed"  - the parsed profile belongs to the stored pointer: a readable resume.
 *   "candidate" - the /resume page's door: candidate_profiles carries a confirmed row.
 *   "error"   - every resume read fails, the fail-open case.
 */
const db = vi.hoisted(() => ({ resume: "none" as "none" | "failed" | "parsed" | "candidate" | "error" }));

function builder(answer: { data: unknown; error: unknown }) {
  const chain: any = {
    select: () => chain,
    eq: () => chain,
    is: () => chain,
    order: () => chain,
    limit: () => chain,
    maybeSingle: async () => answer,
    single: async () => answer,
    then: (ok: (v: unknown) => void) => ok(answer),
  };
  return chain;
}

const POINTER = "reader/onboarding/cv.pdf";

function resumeClient() {
  return {
    from: (table: string) => {
      if (db.resume === "error") {
        return builder({ data: null, error: { code: "57P01", message: "terminating connection" } });
      }
      if (table === "onboarding_resume_uploads") {
        return builder({ data: db.resume === "none" ? null : { storage_path: POINTER }, error: null });
      }
      if (table === "onboarding_resume_profiles") {
        if (db.resume === "parsed") {
          return builder({ data: { parse_status: "parsed", source_storage_path: POINTER }, error: null });
        }
        if (db.resume === "failed") {
          return builder({ data: { parse_status: "failed", source_storage_path: POINTER }, error: null });
        }
        return builder({ data: null, error: null });
      }
      if (table === "candidate_profiles" && db.resume === "candidate") {
        return builder({
          data: { user_id: READER.id, confirmed_at: "2026-12-01T00:00:00Z", skills: ["Python"], deleted_at: null },
          error: null,
        });
      }
      return builder({ data: null, error: null });
    },
  };
}

vi.mock("@supabase/supabase-js", () => ({ createClient: () => resumeClient() }));
vi.mock("@supabase/ssr", () => ({
  createServerClient: () => ({
    auth: {
      getUser: async (token?: string) =>
        token === "tok-reader"
          ? { data: { user: READER }, error: null }
          : { data: { user: null }, error: new Error("invalid token") },
    },
    from: (table: string) => resumeClient().from(table),
  }),
}));
// The onboarding answer is not what these cells test: hold it at "completed" so the resume read is the only variable.
vi.mock("@/lib/auth/onboarding", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/onboarding")>();
  return {
    ...actual,
    evaluateAccountOnboarding: async () => "completed",
    checkAccountOnboardingCompleted: async () => true,
  };
});
vi.mock("@/lib/auth/paidOnboardingGate", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/paidOnboardingGate")>();
  return { ...actual, evaluatePaidGate: async () => "paid" };
});
vi.mock("@/lib/admin/auditLog", () => ({ logAdminAction: async () => {} }));
vi.mock("@/cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));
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
  db.resume = "none";
  (globalThis as any).__mockSupabaseClient = {
    auth: {
      getUser: async (token: string) =>
        token === "tok-reader"
          ? { data: { user: READER }, error: null }
          : { data: { user: null }, error: new Error("invalid token") },
      signOut: async () => {},
    },
    from: (table: string) => resumeClient().from(table),
  };
});

const signedInRequest = (path = "/jobs", opts: { category?: boolean } = {}) => {
  const request = new NextRequest("http://localhost:3000" + path, { headers: {} });
  request.cookies.set("sb-testref-auth-token", "session");
  request.cookies.set("sb-access-token", "tok-reader");
  // A reader who has picked a category (29 Dec 2026). Every cell in this file is about the RESUME decision, so the
  // category is held still as picked unless a cell says otherwise - the same discipline as holding onboarding at
  // "completed". The category cells themselves live in jobsCategoryGate.test.ts.
  if (opts.category !== false) request.cookies.set("cm_demo_category", "engineering");
  return request;
};

const run = async (path = "/jobs", opts: { category?: boolean } = {}) => {
  const { middleware } = await import("@/middleware");
  return middleware(signedInRequest(path, opts));
};

describe("/jobs resume gate", () => {
  it("sends a finished account with no resume to the resume step, not the feed", async () => {
    db.resume = "none";
    const res = await run();
    const location = new URL(res.headers.get("location") || "");
    expect(location.pathname).toBe("/onboarding");
    expect(location.searchParams.get("step")).toBe("2");
    expect(location.searchParams.get("requireResume")).toBe("1");
    expect(location.searchParams.get("next")).toBe("/jobs");
    // The arrival is not cached as a finished one: the gate must run again next time.
    expect(res.headers.get("set-cookie") || "").not.toContain("cm_onb_done=1");
  });

  it("treats a stored file that could not be parsed as no resume", async () => {
    db.resume = "failed";
    const res = await run();
    expect(new URL(res.headers.get("location") || "").pathname).toBe("/onboarding");
  });

  it("serves the feed to an account whose onboarding resume was parsed", async () => {
    db.resume = "parsed";
    const res = await run();
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBeLessThan(300);
    expect(res.headers.get("set-cookie") || "").toContain("cm_onb_done=1");
  });

  it("serves the feed to an account whose resume came through the Resume page", async () => {
    db.resume = "candidate";
    const res = await run();
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBeLessThan(300);
  });

  it("fails open when the resume reads fail", async () => {
    db.resume = "error";
    const res = await run();
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBeLessThan(300);
    expect(res.headers.get("set-cookie") || "").not.toContain("cm_onb_done=1");
  });

  it("cannot loop: the resume step it sends the reader to serves the page", async () => {
    db.resume = "none";
    const first = await run("/jobs");
    const target = new URL(first.headers.get("location") || "");
    const second = await run(target.pathname + target.search);
    expect(second.headers.get("location")).toBeNull();
    expect(second.status).toBeLessThan(300);
  });
});

// Row 407 (26 Dec 2026): a finished account that asks for the setup page is sent to the feed, and nothing said so.
describe("the setup page that a finished account asked for", () => {
  it("sends the sign-in return path on to the feed, and marks that the feed replaced the page", async () => {
    db.resume = "parsed";
    const signIn = await run("/login?returnTo=%2Fonboarding%3Fnext%3D%252Fjobs");
    const asked = new URL(signIn.headers.get("location") || "");
    expect(asked.pathname + asked.search).toBe("/onboarding?next=%2Fjobs");
    const res = await run(asked.pathname + asked.search);
    expect(new URL(res.headers.get("location") || "").pathname).toBe("/jobs");
    const mark = (res.headers.get("set-cookie") || "").match(/cm_onb_replaced=1.*/)?.[0] ?? "";
    expect(mark).toContain("Max-Age=60");
    expect(mark, "the page has to read it").not.toMatch(/httponly/i);
  });

  it("does not mark a destination that is not the feed, or a feed that the reader asked for", async () => {
    db.resume = "parsed";
    for (const path of ["/onboarding?next=%2Ftracker", "/jobs"]) expect((await run(path)).headers.get("set-cookie") || "").not.toContain("cm_onb_replaced");
  });
});
