// @vitest-environment node
//
// The completion cookie is an optimisation, not a fact about the browser (29 Dec 2026).
//
// `cm_onb_done` is httpOnly, so a client-side sign-out cannot clear it, and it used to live 24 hours from the first
// pass with nothing clearing it on the way out. On a shared machine - a cyber cafe, a college lab, a friend's laptop,
// which is how a lot of readers first see this site - the next account to sign in inherited the previous reader's
// "finished setup" and never saw the category gate at all.
//
// These are behavioural cells: a real request goes through the middleware and the response is read. The first two are
// the clearing; the third is the reason it matters - a second sign-in on the same browser must not inherit the first
// account's completion.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const READER = {
  id: "22222222-2222-4222-8222-222222222222",
  email: "reader@example.com",
  email_confirmed_at: "2026-01-01T00:00:00Z",
  app_metadata: { provider: "email", providers: ["email"] },
};

const db = vi.hoisted(() => ({ mode: "empty" as "empty" | "completed" }));

/** A Supabase-shaped client: the same chain the sibling gate test uses, answering per `db.mode`. */
function client() {
  let currentTable: string | undefined = undefined;
  const answer = () => {
    if (db.mode === "completed") {
      if (currentTable === "deleted_account_tombstones") return { data: null, error: null };
      if (currentTable === "user_preferences") {
        return {
          data: { user_id: READER.id, onboarding_completed: true, roles: ["Software Engineer"], deleted_at: null },
          error: null,
        };
      }
      if (currentTable === "onboarding_resume_uploads") return { data: { storage_path: "resumes/r1.pdf" }, error: null };
      if (currentTable === "onboarding_resume_profiles") {
        return { data: { parse_status: "parsed", source_storage_path: "resumes/r1.pdf" }, error: null };
      }
      return { data: { id: "resume-1", user_id: READER.id }, error: null };
    }
    return { data: null, error: null };
  };
  const chain: any = new Proxy(function () {}, {
    get: (_t, prop) => {
      if (prop === "from") return (table: string) => { currentTable = table; return chain; };
      if (prop === "then") return (ok: (v: unknown) => void, fail?: (e: unknown) => void) => Promise.resolve(answer()).then(ok, fail);
      if (prop === "maybeSingle" || prop === "single") return () => Promise.resolve(answer());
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
vi.mock("@/lib/auth/onboardingGateConfig", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/onboardingGateConfig")>();
  return { ...actual, reportOnboardingGateOpen: () => {} };
});

beforeEach(() => {
  process.env.SUPABASE_SERVICE_ROLE_KEY = "svc-test";
  db.mode = "empty";
  (globalThis as any).__mockSupabaseClient = {
    auth: {
      getUser: async (token: string) =>
        token === "tok-reader" ? { data: { user: READER }, error: null } : { data: { user: null }, error: new Error("invalid token") },
      signOut: async () => {},
    },
    from: client,
  };
});

const request = (path: string, opts: { session?: boolean; done?: boolean } = {}) => {
  const req = new NextRequest("http://localhost:3000" + path, { headers: {} });
  if (opts.session) {
    req.cookies.set("sb-testref-auth-token", "session");
    req.cookies.set("sb-access-token", "tok-reader");
  }
  if (opts.done) req.cookies.set("cm_onb_done", "1");
  return req;
};

const run = async (req: NextRequest) => {
  const { middleware } = await import("@/middleware");
  return middleware(req);
};

const clearsCompletion = (res: Response) => {
  const set = res.headers.get("set-cookie") || "";
  return /cm_onb_done=;/.test(set) || /cm_onb_done=1;\s*[^,]*Max-Age=0/i.test(set);
};

describe("the completion cookie does not outlive the reader who earned it", () => {
  it("clears it on a request with no session - the sign-out path", async () => {
    db.mode = "completed";
    const res = await run(request("/jobs", { done: true }));
    expect(clearsCompletion(res)).toBe(true);
  });

  it("clears it at the sign-in doors, which is where a second account begins", async () => {
    db.mode = "completed";
    for (const path of ["/login", "/signup"]) {
      const res = await run(request(path, { session: true, done: true }));
      expect(clearsCompletion(res), `${path} must not carry the previous reader's completion forward`).toBe(true);
    }
  });

  it("a second sign-in on the same browser does not inherit the first account's completion", async () => {
    // The browser arrives with the previous reader's cache on it. They sign out: a request with no session, which is
    // what a sign-out is, and the cookie is cleared on that response.
    const signedOut = await run(request("/login", { done: true }));
    expect(clearsCompletion(signedOut)).toBe(true);

    // The second reader signs in on the same browser with no cache left, so the gate runs for them instead of trusting
    // something that belongs to someone else. Their account has no onboarding work, so they get the category step
    // rather than the feed.
    db.mode = "empty";
    const second = await run(request("/jobs", { session: true }));
    const location = second.headers.get("location") || "";
    expect(location, "a fresh account must not be served the feed on the previous reader's cookie").not.toBe("");
    expect(location).toContain("phase=category");
  });
});
