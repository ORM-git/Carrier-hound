// @vitest-environment jsdom
/**
 * Row 406 (26 Dec 2026): the category the feed opens on has one durable home, `cm_demo_category`, and one writer - the
 * demo's category step - which the signup funnel never reaches. Sign-in goes /pricing -> /onboarding -> /jobs, and by
 * then the account is completed, so the gate that sends an unpaid, not-onboarded reader to the step never fires. The
 * reader landed on Category All with nothing saying a choice was lost.
 *
 * These cells are page-level: the assertion is that the handoff records a category at all, from the reader's own role
 * when it implies one and from the product's default when it does not, and that it never overwrites a pick.
 */
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { DEMO_CATEGORY_NO_PICK, demoCategoryOrDefault } from "@/lib/demo/demoCategoryCookie";

const getPrefs = vi.fn(async (): Promise<any> => null);

vi.mock("@/lib/auth/onboarding", () => ({
  checkAccountOnboardingCompleted: vi.fn(async () => false),
  markAccountOnboardingCompleted: vi.fn(async () => undefined),
  syncParsedResumeFactsAtCommit: vi.fn(async () => "updated"),
}));
vi.mock("@/lib/auth/session", () => ({
  getValidReturnUrl: (_value: string | null, fallback: string) => fallback,
  getAuthUser: vi.fn(async () => ({ id: "u-1", email: "u@example.invalid" })),
  getUserPreferences: () => getPrefs(),
  saveUserPreferences: vi.fn(async () => undefined),
  signOutUser: vi.fn(async () => undefined),
  writePrefsCache: vi.fn(),
}));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: async () => ({ data: { session: { access_token: "t" } } }) } }),
}));
const leave = vi.hoisted(() => vi.fn());
const stored = vi.hoisted(() => ({ profile: null as any }));
const replace = vi.hoisted(() => vi.fn());
vi.mock("@/lib/navigation/hardNavigate", () => ({ hardNavigate: leave }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace, push: vi.fn() }),
  useSearchParams: () => ({ get: () => null }),
}));
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("@/lib/analytics/funnel", () => ({ trackFunnelEvent: vi.fn(), hasAnalyticsConsent: () => true }));
vi.mock("@/lib/analytics/posthog", () => ({ phCapture: vi.fn() }));
vi.mock("@/components/auth/AppLoadScreen", () => ({ default: () => <div /> }));
vi.mock("@/components/onboarding/OnboardingStep1", () => ({
  default: (p: any) => (
    <div>
      <button onClick={() => p.onToggleRole("Sales Manager")}>pick sales</button>
      <button onClick={p.onNext}>next</button>
    </div>
  ),
}));
vi.mock("@/components/onboarding/OnboardingStep2", () => ({
  default: (p: any) => (
    <div>
      <button onClick={() => p.onResumeSaved("cv.pdf", { status: "parsed" })}>upload</button>
      <button onClick={p.onFinish}>finish</button>
    </div>
  ),
}));
vi.mock("@/lib/resume/presence", async () => {
  const actual = await vi.importActual<any>("@/lib/resume/presence");
  return { ...actual, fetchOnboardingResumePresence: async () => null };
});
vi.mock("@/lib/resume/storage", async () => {
  const actual = await vi.importActual<any>("@/lib/resume/storage");
  return { ...actual, getCandidateProfile: async () => stored.profile };
});

import OnboardingPage from "@/app/onboarding/page";
import { checkAccountOnboardingCompleted } from "@/lib/auth/onboarding";

const categoryCookie = () => {
  const m = document.cookie.match(/(?:^|;\s*)cm_demo_category=([^;]*)/);
  return m ? decodeURIComponent(m[1]) : null;
};

const finishAs = async (roles: string[], pick?: string) => {
  getPrefs.mockResolvedValue({ roles });
  render(<OnboardingPage />);
  await screen.findByText("next");
  if (pick) fireEvent.click(screen.getByText(pick));
  fireEvent.click(screen.getByText("next"));
  fireEvent.click(await screen.findByText("upload"));
  fireEvent.click(screen.getByText("finish"));
  await waitFor(() => expect(leave).toHaveBeenCalled());
};

beforeEach(() => {
  leave.mockReset();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ preferences: { roles: [] } }), { status: 200 })));
  document.cookie = "cm_demo_category=; Max-Age=0; path=/";
  getPrefs.mockReset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("row 406: the handoff records a category the feed can open on", () => {
  it("a new account that picks its role on step 1 opens the feed on that role's category", async () => {
    await finishAs([], "pick sales");
    expect(categoryCookie()).toBe("sales");
  });

  it("records the category the reader's own saved role implies", async () => {
    await finishAs(["Registered Nurse"]);
    expect(categoryCookie()).toBe("healthcare");
  });

  it("records that the step was answered without a pick when the role implies nothing", async () => {
    // SPEC 20 (29 Dec 2026): this cell asserted `engineering` here, and that was the defect - the product's default
    // stored as if the reader had chosen it, so the next visit seeded it into the feed as a filter nobody set. The
    // outcome the original cell protected is unchanged and asserted on the second line: the feed still opens on the
    // default, because demoCategoryOrDefault answers it when nothing was picked. Only what is STORED changed.
    await finishAs(["Chief of Staff"]);
    expect(categoryCookie()).toBe(DEMO_CATEGORY_NO_PICK);
    expect(demoCategoryOrDefault(categoryCookie())).toBe("engineering");
  });

  it("never overwrites a category the reader picked on the step", async () => {
    document.cookie = "cm_demo_category=healthcare; path=/";
    await finishAs(["Backend Engineer"]);
    expect(categoryCookie()).toBe("healthcare");
  });
});

describe("row 407: the page sends a finished account to the feed", () => {
  it("marks the feed as a replacement, so the feed can say so", async () => {
    vi.mocked(checkAccountOnboardingCompleted).mockResolvedValueOnce(true);
    stored.profile = { confirmedAt: "2026-12-01T00:00:00.000Z" };
    try {
      render(<OnboardingPage />);
      await waitFor(() => expect(replace).toHaveBeenCalledWith("/jobs"));
      expect(document.cookie).toContain("cm_onb_replaced=1");
    } finally {
      stored.profile = null;
      document.cookie = "cm_onb_replaced=; max-age=0; path=/";
    }
  });
});
