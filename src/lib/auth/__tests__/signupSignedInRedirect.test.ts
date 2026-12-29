// @vitest-environment node
//
// Owner report, 17 Dec 2026 (app chat, with a screen recording): a reader who is already signed in tapped a landing
// CTA and was shown the "Join Career Monke" sheet. The landing sends a reader with a session to /signup on purpose
// (VIEW_JOBS_SIGNUP_HREF), and /signup was the one auth page with no server-side answer - its only signed-in check
// was a client effect that runs after the sheet had painted.
//
// These are behavioural tests: a real request goes through the middleware and the response is read. The onboarding
// and paid-gate answers are mocked so each case decides one thing only.
//
// What must stay true, in both directions: a reader the server can see a session for never gets the sheet, and a
// reader it cannot see a session for always gets the page. A redirect that fires too eagerly is a loop that locks
// everyone out of signing up, so the signed-out and unverifiable-session cases are as load-bearing as the happy path.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

const READER = {
  id: "11111111-1111-4111-8111-111111111111",
  email: "reader@example.com",
  email_confirmed_at: "2026-01-01T00:00:00Z",
  app_metadata: { provider: "email", providers: ["email"] },
};

/** The two answers the /signup decision turns on. Each test sets them before running. */
const account = vi.hoisted(() => ({
  onboardingCompleted: true,
  paidGate: "paid" as "paid" | "unpaid" | "unknown",
  /** The feed gate's third read (22 Dec): does this account hold a resume the scorer can read? */
  resumeGate: "present" as "present" | "missing" | "unknown",
}));

/** A Supabase-shaped client: every read answers "no row", which is all these cases need. */
function emptyClient() {
  const answer = async () => ({ data: null, error: null });
  const chain: any = new Proxy(function () {}, {
    get: (_t, p) => {
      if (p === "then") return (ok: (v: unknown) => void) => ok({ data: null, error: null });
      if (p === "maybeSingle" || p === "single") return answer;
      return chain;
    },
    apply: () => chain,
  });
  return chain;
}

vi.mock("@supabase/supabase-js", () => ({ createClient: () => emptyClient() }));
// This mock has to answer for the TOKEN, not always "signed in". With no Supabase env in the shell the middleware takes
// its test-mode path and the stub below decides; with NEXT_PUBLIC_SUPABASE_URL and NEXT_PUBLIC_SUPABASE_ANON_KEY set -
// which is what CI has - src/middleware.ts builds a real server client through this factory instead, and a factory that
// always answers "signed in" makes every request in the suite look authenticated: a guest's /login redirects to /jobs
// and the unverifiable-cookie case never runs. That is a green suite that proves nothing about the guard it exists for,
// so the answer is read from the token the request actually carries, in both environments.
vi.mock("@supabase/ssr", () => ({
  createServerClient: (_url: string, _key: string, options?: any) => ({
    auth: {
      getUser: async (token?: string) => {
        const cookies: { name: string; value: string }[] = options?.cookies?.getAll?.() || [];
        const carried = cookies.find((c) => c.name === "sb-access-token")?.value;
        const presented = token || carried;
        return presented === "tok-reader"
          ? { data: { user: READER }, error: null }
          : { data: { user: null }, error: new Error("invalid token") };
      },
      signOut: async () => {},
    },
    from: emptyClient,
  }),
}));
// The decision under test is "does /signup answer before the sheet paints", not how onboarding is computed. Those two
// answers are held still here so each case changes exactly one thing.
vi.mock("@/lib/auth/onboarding", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/onboarding")>();
  return {
    ...actual,
    checkAccountOnboardingCompleted: async () => account.onboardingCompleted,
    evaluateAccountOnboarding: async () => (account.onboardingCompleted ? "completed" : "incomplete"),
  };
});
vi.mock("@/lib/auth/resumeGate", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/resumeGate")>();
  return { ...actual, evaluateResumeGate: async () => account.resumeGate };
});
vi.mock("@/lib/auth/paidOnboardingGate", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@/lib/auth/paidOnboardingGate")>();
  return { ...actual, evaluatePaidGate: async () => account.paidGate };
});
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
  account.onboardingCompleted = true;
  account.paidGate = "paid";
  account.resumeGate = "present";
  (globalThis as any).__mockSupabaseClient = {
    auth: {
      getUser: async (token: string) =>
        token === "tok-reader"
          ? { data: { user: READER }, error: null }
          : { data: { user: null }, error: new Error("invalid token") },
      signOut: async () => {},
    },
    from: emptyClient,
  };
});

/** A request carrying a Supabase session cookie, as the browser sends one. */
const withSession = (path: string, token = "tok-reader") => {
  const request = new NextRequest("http://localhost:3000" + path, { headers: {} });
  request.cookies.set("sb-testref-auth-token", "session");
  request.cookies.set("sb-access-token", token);
  return request;
};

/** A request with no session at all: what a guest's browser sends. */
const asGuest = (path: string) => new NextRequest("http://localhost:3000" + path, { headers: {} });

const run = async (request: NextRequest) => {
  const { middleware } = await import("@/middleware");
  return middleware(request);
};

describe("an unfinished signup asking for the feed lands on the feed, not the chooser", () => {
  // Founder's flow, 19 Dec: signed-in unfinished signup goes to Jobs, limited view if unpaid, no chooser on arrival.
  // The chooser was this rewrite, not a decision - so the unpaid branch leaves a feed destination alone and block 4b
  // serves the limited feed. Since 27 Dec it also leaves an explicit setup or plans destination alone: each of those
  // pages asks the setup question itself, and the plans page hands a Free reader on to setup. Everything else still
  // gets the rewrite, which is what these cases are the pair for.
  beforeEach(() => {
    account.onboardingCompleted = false;
    account.paidGate = "unpaid";
  });

  it("sends the reader to /jobs instead of /start when the destination is the feed", async () => {
    const res = await run(withSession("/login?returnTo=%2Fjobs"));
    const target = new URL(res.headers.get("location") || "");
    expect(target.pathname).toBe("/jobs");
    expect(target.search).toBe("");
  });

  it("keeps the rewrite for a job detail, which is not the feed", async () => {
    const res = await run(withSession("/login?returnTo=%2Fjobs%3Fid%3Dabc"));
    const location = decodeURIComponent(res.headers.get("location") || "");
    expect(location).toContain("/start?next=");
    expect(location).toContain("/jobs?id=abc");
  });

  it("leaves an explicit plans destination to the plans page, which asks the setup question itself", async () => {
    // Owner, 27 Dec 2026: "Matches setup pehele". This used to be rewritten to /start, the chooser. It is not any
    // more: the plans page is where the two questions live now (has setup happened, has this reader paid), and it
    // sends a Free, unfinished reader to setup carrying itself as setup's own `next`. A /start hop here would put the
    // chooser in front of a reader who has already answered it.
    const res = await run(withSession("/login?returnTo=%2Fpricing"));
    const target = new URL(res.headers.get("location") || "");
    expect(target.pathname).toBe("/pricing");
    expect(target.search).toBe("");
  });

  it("still sends an unfinished PAID reader to onboarding, feed destination included", async () => {
    account.paidGate = "paid";
    const res = await run(withSession("/login?returnTo=%2Fjobs"));
    const location = decodeURIComponent(res.headers.get("location") || "");
    expect(location).toContain("/onboarding?next=");
    expect(location).toContain("/jobs");
  });
});

describe("/signup: a signed-in reader never sees the sheet", () => {
  it("answers a signed-in reader before the page renders, and sends them to the feed", async () => {
    const res = await run(withSession("/signup"));
    expect(res.status).toBe(307);
    const location = res.headers.get("location") || "";
    expect(location).not.toBeNull();
    expect(new URL(location).pathname).toBe("/jobs");
  });

  it("carries next through to the destination the reader was going to", async () => {
    const res = await run(withSession("/signup?next=%2Fsettings"));
    const target = new URL(res.headers.get("location") || "");
    expect(target.pathname).toBe("/settings");
  });

  it("carries a nested destination intact", async () => {
    const res = await run(withSession("/signup?next=%2Fonboarding%3Fnext%3D%2Fresume"));
    const location = decodeURIComponent(res.headers.get("location") || "");
    expect(location).toContain("/onboarding?next=/resume");
  });

  it("applies the same paid gate /login applies, rather than inventing a second rule", async () => {
    account.onboardingCompleted = false;
    account.paidGate = "unpaid";
    // A destination that is NOT the feed: the gate must keep sending this reader to the chooser exactly as before.
    const res = await run(withSession("/signup?next=%2Fsettings"));
    const location = decodeURIComponent(res.headers.get("location") || "");
    expect(location).toContain("/start?next=");
    expect(location).toContain("/settings");
  });

  it("cannot redirect a reader to /signup itself when the destination names it", async () => {
    const res = await run(withSession("/signup?next=%2Fsignup"));
    const target = new URL(res.headers.get("location") || "");
    expect(target.pathname).not.toBe("/signup");
    expect(target.pathname).toBe("/jobs");
  });
});

describe("/signup: the reader the server cannot place still gets the page", () => {
  it("serves the page when the session cookie is present but the token is not valid", async () => {
    const res = await run(withSession("/signup", "tok-not-a-session"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBeLessThan(300);
  });

  it("serves the page to a guest, unchanged", async () => {
    const res = await run(asGuest("/signup"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBeLessThan(300);
  });

  it("serves the page to a guest carrying no cookie at all on a query-string arrival", async () => {
    const res = await run(asGuest("/signup?next=%2Fjobs&reason=link_unusable"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBeLessThan(300);
  });
});

describe("/signup: the redirect cannot loop", () => {
  it("the feed it sends a finished reader to does not send them back", async () => {
    const first = await run(withSession("/signup"));
    const location = first.headers.get("location") || "";
    const target = new URL(location);
    const second = await run(withSession(target.pathname + target.search));

    // 29 Dec 2026: the chain is one hop longer, and it still terminates. /jobs now asks a finished reader with no
    // category for one (src/middleware.ts, the completed branch), so this request answers with the demo's category
    // step instead of the page. That hop is correct rather than a regression: the feed cannot open a category the
    // reader has never given, and the account in this fixture answers "no row", so there is nothing to seed from
    // either - the step is the only place the answer can come from. The property this file exists for is that the
    // chain stops, so the assertion moves one hop out rather than being dropped: the step serves, and it does not
    // send the reader back to /signup or to /jobs.
    const feedAnswer = second.headers.get("location") || "";
    const categoryStep = new URL(feedAnswer);
    expect(categoryStep.pathname).toBe("/demo");
    expect(categoryStep.searchParams.get("phase")).toBe("category");

    const third = await run(withSession(categoryStep.pathname + categoryStep.search));
    expect(third.headers.get("location")).toBeNull();
    expect(third.status).toBeLessThan(300);
  });

  it("a finished account with no readable resume stops at the resume step instead of circling", async () => {
    // The feed gate's other answer (owner, 12 Dec: the resume is mandatory). The property this file exists for is that
    // the chain terminates: /jobs may send this reader to the resume step, but the step must serve, not bounce back.
    account.resumeGate = "missing";
    const signup = await run(withSession("/signup"));
    const feed = new URL(signup.headers.get("location") || "");
    expect(feed.pathname).toBe("/jobs");

    const feedAnswer = await run(withSession(feed.pathname + feed.search));
    const resumeStep = new URL(feedAnswer.headers.get("location") || "");
    expect(resumeStep.pathname).toBe("/onboarding");
    expect(resumeStep.searchParams.get("requireResume")).toBe("1");
    expect(resumeStep.searchParams.get("step")).toBe("2");

    const stepAnswer = await run(withSession(resumeStep.pathname + resumeStep.search));
    expect(stepAnswer.headers.get("location")).toBeNull();
    expect(stepAnswer.status).toBeLessThan(300);
  });

  it("the choice page an unfinished reader is sent to does not send them back", async () => {
    account.onboardingCompleted = false;
    account.paidGate = "unpaid";
    const first = await run(withSession("/signup"));
    const target = new URL(first.headers.get("location") || "");
    const second = await run(withSession(target.pathname + target.search));
    const location = second.headers.get("location") || "";
    expect(location).not.toContain("/signup");
  });
});

describe("/login is unchanged by the /signup guard", () => {
  it("still sends a signed-in finished reader to the feed", async () => {
    const res = await run(withSession("/login"));
    expect(new URL(res.headers.get("location") || "").pathname).toBe("/jobs");
  });

  it("still serves the form to a guest", async () => {
    const res = await run(asGuest("/login"));
    expect(res.headers.get("location")).toBeNull();
    expect(res.status).toBeLessThan(300);
  });
});
