// @vitest-environment node
//
// Where a paid buyer who came from /profile lands (owner, 31 Dec 2026). Checkout always hands the buyer to
// /onboarding?paidSetup=1&next=<target>, and the middleware decides there. A real request goes through it and the real
// onboarding reads run against a table stub, so each cell is one state of the account.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const READER = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "reader@example.com",
  email_confirmed_at: "2026-01-01T00:00:00Z",
  app_metadata: { provider: "google", providers: ["google"] },
};

const db = vi.hoisted(() => ({ rows: {} as Record<string, unknown>, fail: [] as string[], paid: "paid" }));

function client() {
  return {
    from: (table: string) => {
      const answer = db.fail.includes(table)
        ? { data: null, error: { code: "57P01", message: "terminating connection" } }
        : { data: db.rows[table] ?? null, error: null };
      const chain: any = { maybeSingle: async () => answer, single: async () => answer, then: (ok: (v: unknown) => void) => ok(answer) };
      for (const step of ["select", "eq", "is", "order", "limit"]) chain[step] = () => chain;
      return chain;
    },
  };
}
const auth = {
  getUser: async (token?: string) =>
    token === "tok-reader" ? { data: { user: READER }, error: null } : { data: { user: null }, error: new Error("invalid token") },
  signOut: async () => {},
};

vi.mock("@supabase/supabase-js", () => ({ createClient: () => client() }));
vi.mock("@supabase/ssr", () => ({ createServerClient: () => ({ auth, ...client() }) }));
vi.mock("@/lib/auth/paidOnboardingGate", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/auth/paidOnboardingGate")>()),
  evaluatePaidGate: async () => db.paid,
}));
vi.mock("@/lib/admin/auditLog", () => ({ logAdminAction: async () => {} }));
vi.mock("@/lib/security/authMonitor", () => ({ noteAdminAuthFailure: async () => {}, getRequestIp: () => "203.0.113.9" }));
vi.mock("@/lib/security/progressiveLockout", () => ({
  isLockedOut: async () => ({ locked: false }),
  recordFailureAndMaybeLock: async () => ({ locked: false }),
}));

const FINISHED = {
  profiles: { user_id: READER.id, onboarding_completed_at: "2026-12-01T00:00:00Z", full_name: "Reader" },
  user_preferences: { user_id: READER.id, onboarding_completed: true, roles: ["Data Analyst"], deleted_at: null },
};

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "svc-test";
  db.rows = { ...FINISHED };
  db.fail = [];
  db.paid = "paid";
  (globalThis as any).__mockSupabaseClient = { auth, ...client() };
});

/** The Location of the redirect, or null when the setup form is served. */
const land = async (next: string) => {
  const request = new NextRequest(`http://localhost:3000/onboarding?paidSetup=1&next=${encodeURIComponent(next)}`);
  request.cookies.set("sb-testref-auth-token", "session");
  request.cookies.set("sb-access-token", "tok-reader");
  const { middleware } = await import("@/middleware");
  const location = (await middleware(request)).headers.get("location");
  return location ? location.replace("http://localhost:3000", "") : null;
};

describe("a paid buyer who came from /profile", () => {
  it("goes back to /profile when setup was finished before, with no resume on the account", async () => {
    expect(await land("/profile")).toBe("/profile");
  });

  it("gets the setup form when the account is new", async () => {
    db.rows = {};
    expect(await land("/profile")).toBeNull();
  });

  it("gets the setup form when a new Google account holds one saved role but never pressed Finish", async () => {
    // checkAccountOnboardingCompleted alone calls this account finished: a name beside a role is enough for it.
    db.rows = {
      profiles: { user_id: READER.id, onboarding_completed_at: null, full_name: "Reader" },
      user_preferences: { user_id: READER.id, onboarding_completed: false, roles: ["Data Analyst"], deleted_at: null },
    };
    expect(await land("/profile")).toBeNull();
  });

  it("gets the setup form when Finish was pressed but no role is left to build the feed from", async () => {
    db.rows = { profiles: FINISHED.profiles };
    expect(await land("/profile")).toBeNull();
  });

  it("gets the setup form when the read fails", async () => {
    db.fail = ["profiles"];
    expect(await land("/profile")).toBeNull();
  });
});

describe("every other paid arrival is as before", () => {
  it.each(["/jobs", "/jobs?id=job-7", "/applications"])("%s opens the setup form for a finished account", async (next) => {
    expect(await land(next)).toBeNull();
  });
});
