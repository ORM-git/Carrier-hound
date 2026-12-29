// @vitest-environment node
//
// Owner, 29 Dec 2026: "In the sign in page if the user have signup not signed in then usko b catagory select karaoo ..
// okk kuch aur gadbad mat kardena." The category is a browser cookie and not a fact on the account, so a reader who
// signed up on another device - or whose cookie is gone - reached the feed with no category at all, and the gate never
// asked because it only looked at onboarding and the resume.
//
// These are behavioural cells: a real request goes through the middleware and the response is read. The onboarding and
// resume answers are held still so each cell decides one thing, and the two neighbour cells at the bottom are the ones
// that would catch "gadbad" - a reader who already picked, and the unpaid reader whose path must not move.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const READER = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "reader@example.com",
  email_confirmed_at: "2026-01-01T00:00:00Z",
  app_metadata: { provider: "email", providers: ["email"] },
};

/** "completed": a finished account with a readable resume. "empty": nothing done yet. */
const db = vi.hoisted(() => ({ mode: "completed" as "completed" | "empty", resume: "parsed" as "parsed" | "none" }));
const plan = vi.hoisted(() => ({ state: "paid" as "paid" | "unpaid" | "unknown" }));

const POINTER = "reader/onboarding/cv.pdf";

function chainFor(table: string) {
  const answer = () => {
    if (db.mode === "completed" && table === "profiles") {
      return { data: { user_id: READER.id, onboarding_completed_at: "2026-01-01T00:00:00Z" }, error: null };
    }
    if (db.mode === "completed" && table === "user_preferences") {
      return { data: { user_id: READER.id, onboarding_completed: true, roles: ["Engineer"], deleted_at: null }, error: null };
    }
    if (db.mode === "completed" && db.resume === "none" && table === "onboarding_resume_uploads") {
      return { data: null, error: null };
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

vi.mock("@/lib/auth/onboarding", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/onboarding")>();
  return {
    ...actual,
    evaluateAccountOnboarding: async () => (db.mode === "completed" ? "completed" : "incomplete"),
    checkAccountOnboardingCompleted: async () => db.mode === "completed",
  };
});
vi.mock("@/lib/auth/paidOnboardingGate", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/paidOnboardingGate")>();
  return { ...actual, evaluatePaidGate: async () => plan.state };
});
vi.mock("@/lib/supabase/admin", () => ({ getAdminSupabaseClient: () => ({ from: (t: string) => chainFor(t) }) }));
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
  db.mode = "completed";
  db.resume = "parsed";
  plan.state = "paid";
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

const run = async (path = "/jobs", opts: { category?: boolean } = {}) => {
  const request = new NextRequest("http://localhost:3000" + path, { headers: {} });
  request.cookies.set("sb-testref-auth-token", "session");
  request.cookies.set("sb-access-token", "tok-reader");
  if (opts.category) request.cookies.set("cm_demo_category", "engineering");
  const { middleware } = await import("@/middleware");
  return middleware(request);
};

describe("/jobs asks a finished reader for a category when the browser has none", () => {
  it("sends a signed-in, finished reader with no category cookie to the category step", async () => {
    const res = await run("/jobs");
    const location = new URL(res.headers.get("location") || "");
    expect(location.pathname).toBe("/demo");
    expect(location.searchParams.get("phase")).toBe("category");
    expect(location.searchParams.get("next")).toBe("/jobs");
  });

  it("carries the reader's own query, not only the path", async () => {
    const res = await run("/jobs?q=designer");
    const location = new URL(res.headers.get("location") || "");
    expect(location.searchParams.get("next")).toBe("/jobs?q=designer");
  });

  it("does not cache the pass while the category is missing, so the step cannot be skipped for a day", async () => {
    const res = await run("/jobs");
    expect(res.headers.get("set-cookie") || "").not.toContain("cm_onb_done=1");
  });

  // Neighbour 1: a reader who already picked goes straight to the feed, exactly as before this card.
  it("serves the feed to a finished reader who already has a category", async () => {
    const res = await run("/jobs", { category: true });
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBeLessThan(300);
    expect(res.headers.get("set-cookie") || "").toContain("cm_onb_done=1");
  });

  // Neighbour 2: the unpaid, unfinished path does not move. It reaches the category step from its own branch, and a
  // paid, unfinished reader still reaches onboarding rather than any category step.
  it("keeps the paid, unfinished reader on the onboarding gate", async () => {
    db.mode = "empty";
    const res = await run("/jobs", { category: true });
    const location = new URL(res.headers.get("location") || "");
    expect(location.pathname).toBe("/onboarding");
    expect(location.searchParams.get("next")).toBe("/jobs");
  });

  it("keeps the unpaid, unfinished reader on its own category branch", async () => {
    db.mode = "empty";
    plan.state = "unpaid";
    const res = await run("/jobs");
    const location = new URL(res.headers.get("location") || "");
    expect(location.pathname).toBe("/demo");
    expect(location.searchParams.get("phase")).toBe("category");
  });

  // The resume step still comes first for a finished account that has no readable resume: this card grew one condition
  // inside the branch that already decided the resume, it did not reorder the steps.
  it("still sends a finished reader with no resume to the resume step first", async () => {
    // The ordering this card must not disturb: no resume answers before no category does. Remove the resume and the
    // reader lands on the resume step, not on the category step that the cell above pins.
    db.mode = "completed";
    db.resume = "none";
    const res = await run("/jobs");
    const location = new URL(res.headers.get("location") || "");
    expect(location.pathname).toBe("/onboarding");
    expect(location.searchParams.get("requireResume")).toBe("1");
  });
});
