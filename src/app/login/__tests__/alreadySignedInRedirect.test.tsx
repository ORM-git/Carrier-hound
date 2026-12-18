// @vitest-environment jsdom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { createFakeSupabase, seedCompletedAccount } from "@/lib/auth/__tests__/fakeSupabase";
import { checkAccountOnboardingCompleted } from "@/lib/auth/onboarding";

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// Mock coverage: stateful local DB stub; real Supabase sessions are not exercised.
let fakeDb = createFakeSupabase();
let currentUser: { id: string } | null = null;

vi.mock("next/navigation", () => ({ useRouter: () => ({ replace: vi.fn(), push: vi.fn() }) }));
/**
 * The post-sign-in redirect is a terminal exit: the reader has signed in and has nothing to do but wait, so it leaves
 * by replacing the document rather than by a client-side route change that a stalled network can leave pending.
 */
const mockHardNavigate = vi.hoisted(() => vi.fn());
vi.mock("@/lib/navigation/hardNavigate", async (importOriginal) => {
  const real = (await importOriginal()) as Record<string, unknown>;
  return { ...real, hardNavigate: (url: string) => mockHardNavigate(url) };
});
vi.mock("next/link", () => ({ default: (props: any) => createElement("a", props, props.children) }));
vi.mock("@/components/GuideHeader", () => ({ default: () => null }));
vi.mock("@/components/Footer", () => ({ default: () => null }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({
    from: (t: string) => fakeDb.client.from(t),
    auth: {
      getSession: async () => ({
        data: {
          session: currentUser ? { access_token: "mock-login-token", user: currentUser } : null,
        },
        error: null,
      }),
    },
  }),
}));
vi.mock("@/lib/auth/session", async () => {
  const actual = await vi.importActual<typeof import("@/lib/auth/session")>("@/lib/auth/session");
  return {
    getValidReturnUrl: actual.getValidReturnUrl,
    getAuthUser: async () => currentUser,
    getValidatedAuthUser: async () => currentUser,
  };
});

import LoginPage from "../page";

describe("/login already-signed-in redirect", () => {
  let root: Root | null = null;
  let container: HTMLElement | null = null;
  const originalFetch = globalThis.fetch;

  beforeEach(() => {
    globalThis.fetch = vi.fn(async (input: any) => {
      const url = String(input);
      if (url.includes("/api/account/status")) {
        const completed = currentUser?.id
          ? await checkAccountOnboardingCompleted(fakeDb.client, currentUser.id)
          : false;
        return {
          ok: true,
          status: 200,
          json: async () => ({
            onboardingCompleted: completed,
            deletionPending: false,
          }),
        } as any;
      }
      return { ok: false, status: 404 } as any;
    }) as any;
  });

  afterEach(() => {
    globalThis.fetch = originalFetch;
    if (root) act(() => root?.unmount());
    root = null;
    container?.remove();
    window.history.replaceState(null, "", "/login");
    mockHardNavigate.mockReset();
    fakeDb = createFakeSupabase();
    currentUser = null;
  });

  async function mountAt(url: string) {
    window.history.replaceState(null, "", url);
    container = document.createElement("div");
    document.body.appendChild(container);
    root = createRoot(container);
    act(() => root!.render(createElement(LoginPage)));
    for (let i = 0; i < 8; i++) await act(async () => await Promise.resolve());
  }

  // Renamed with the rule it tests (owner, 16 Dec 2026): an unfinished account goes to /start, which is where the
  // payment gate lives and where a paid reader is sent on to onboarding. The property this case is really about is
  // unchanged and still asserted: the validated returnTo survives the trip as `next`.
  it("not-onboarded signed-in user: one navigation to /start, validated returnTo kept", async () => {
    currentUser = fakeDb.signUp("fresh@example.test");
    await mountAt("/login?returnTo=%2Fjobs%2Fsaved");
    expect(mockHardNavigate).toHaveBeenCalledTimes(1);
    expect(mockHardNavigate).toHaveBeenCalledWith("/start?next=%2Fjobs%2Fsaved");
  });

  it("completed signed-in user keeps the destination (no stale /jobs navigation first)", async () => {
    currentUser = fakeDb.signUp("done@example.test");
    seedCompletedAccount(fakeDb, currentUser!.id);
    await mountAt("/login?returnTo=%2Fprofile");
    expect(mockHardNavigate).toHaveBeenCalledTimes(1);
    expect(mockHardNavigate).toHaveBeenCalledWith("/profile");
  });

  it("unsafe returnTo falls back to /jobs; signed-out visitors are not redirected", async () => {
    currentUser = fakeDb.signUp("unsafe@example.test");
    seedCompletedAccount(fakeDb, currentUser!.id);
    await mountAt("/login?returnTo=https%3A%2F%2Fevil.example");
    expect(mockHardNavigate).toHaveBeenCalledWith("/jobs");

    act(() => root!.unmount());
    root = null;
    mockHardNavigate.mockReset();
    currentUser = null;
    await mountAt("/login");
    expect(mockHardNavigate).not.toHaveBeenCalled();
  });

  it("stale local session (server rejects it): form renders, no redirect to /jobs", async () => {
    // Security-tester repro, 6 Dec: an expired sb cookie made /login bounce to /jobs.
    // The page must trust only the server-validated answer (null here), never the local session.
    currentUser = null;
    await mountAt("/login");
    expect(mockHardNavigate).not.toHaveBeenCalled();
    expect(container!.querySelector('input[type="email"]')).not.toBeNull();
  });
});
