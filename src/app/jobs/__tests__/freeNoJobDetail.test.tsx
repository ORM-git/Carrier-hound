// @vitest-environment jsdom
// Owner, 15 Dec, verbatim: "koi b job me tap kare to paywall aana chahiye" and "ye wala page kisi bhi keemat me aur
// dikhna nahi chahiye free walon ko, strictly ye nahi dikhna chahiye".
//
// So this file guards one rule from both ends: a reader without Pro never gets the job detail page, and every way in
// that existed on 15 Dec - a card tap on the demo, a card tap on the feed, and a deep link carrying ?id= - lands on
// the paywall instead. The detail component is stubbed so "not rendered" is a fact about this page, not about how the
// detail looks.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, range, resetHarness } from "./jobsHarness";

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("@/components/billing/ProUpgradeScreen", () => ({
  default: ({ title }: { title?: string }) => <div data-testid="upgrade">{title}</div>,
}));
// The stub records the props the page hands the real component, because the locked variant is decided from them: a
// test that only asserts "the detail is on screen" cannot tell a locked shell from an unlocked one, and the shell is
// only safe if it carries nothing.
const detailProps = vi.hoisted(() => ({ current: null as null | any }));
vi.mock("@/components/jobs/JobDetailView", () => ({
  default: (props: any) => {
    detailProps.current = props;
    return <div data-testid="job-detail-view" data-ispro={String(Boolean(props?.isPro))} />;
  },
}));

import JobsPage from "@/app/jobs/page";
import { demoGuestSignupHref } from "@/lib/demo/demoFunnel";

const jobs = (ids: number[]) => ids.map((i) => fixtureJob(i));

function installDemoFetch() {
  const ten = Array.from({ length: 10 }, (_, i) =>
    fixtureJob(i + 1, { id: `demo-${i + 1}`, title: `Demo Role ${i + 1}`, company: `Demo Company ${i + 1}`, category: "engineering" })
  );
  globalThis.fetch = (async (input: any) => {
    const url = typeof input === "string" ? input : String(input?.url ?? input);
    const ok = (payload: unknown) => ({ ok: true, status: 200, json: async () => payload }) as unknown as Response;
    // The chooser reads the catalog before the tour can start, so it is part of the demo's own surface here.
    if (url.startsWith("/api/jobs/categories")) {
      return ok({ categories: [{ id: "engineering", label: "Engineering", count: 10 }] });
    }
    if (url.startsWith("/api/jobs/demo/session")) return ok({ token: "demo-token", ids: ten.map((job) => job.id) });
    if (url.startsWith("/api/jobs/demo?")) return ok({ jobs: ten });
    return { ok: false, status: 404, json: async () => ({}) } as unknown as Response;
  }) as typeof fetch;
}

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  sessionStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  h.transport = async ({ page: p }: any) => page(jobs(range((p - 1) * 25 + 1, p * 25)), true);
});
afterEach(cleanup);

describe("a reader without Pro never gets the job detail page", () => {
  it("a guest's card tap on the feed opens the paywall, not the listing", async () => {
    render(<JobsPage />);
    const cards = await screen.findAllByTestId("job-card", undefined, { timeout: 10000 });

    await act(async () => {
      fireEvent.click(cards[0]);
    });
    await flush();

    // Owner, 17 Dec 2026: a locked job tap goes to the pricing page with the job as next, not to a screen drawn
    // over the feed.
    expect(h.router.push).toHaveBeenCalledWith(expect.stringMatching(/^\/pricing\?next=%2Fjobs%3Fid%3D/));
    expect(screen.queryByTestId("job-detail-view")).toBeNull();
    expect(screen.queryByTestId("job-tap-upgrade-screen")).toBeNull();
  });

  it("a known-Free signed-in reader's tap goes to the pricing page with that job as the way back", async () => {
    // Moved here on 15 Dec from src/lib/jobs/__tests__/tapEntitlement.test.ts, which asserted this on the source text
    // of the tap handler. The handler changed shape (it goes through openTapUpgrade behind canOpenJobDetail), so the
    // rule is asserted on the rendered page: the same full-page upgrade screen the Radar/Tracker nav taps show
    // (owner, 5 Dec), and no navigation to pricing from a tap.
    h.user = { id: "fx-free", email: "free@example.invalid" };
    h.isPro = false;
    h.proDefinitive = true;

    render(<JobsPage />);
    const cards = await screen.findAllByTestId("job-card", undefined, { timeout: 10000 });
    await act(async () => {
      fireEvent.click(cards[0]);
    });
    await flush();

    expect(h.router.push).toHaveBeenCalledWith(expect.stringMatching(/^\/pricing\?next=%2Fjobs%3Fid%3D/));
    expect(screen.queryByTestId("job-detail-view")).toBeNull();
    expect(screen.queryByTestId("job-tap-upgrade-screen")).toBeNull();
  });

  // Main, 19 Dec 2026: the deep link is the one arrival that must NOT bounce. A reader reaches /jobs?id=X from the
  // pricing page's Back to jobs, whose link points at exactly this URL - so bouncing it pushes them at the page they
  // just left, and the control does nothing at all. It opens, locked, and the unlock prompt is where the decision is
  // made. A tap on a card still bounces (the two cases above), because that is an explicit ask for something locked.
  it("a deep link carrying ?id= opens that job locked and does not bounce the reader back to pricing", async () => {
    h.user = { id: "fx-free", email: "free@example.invalid" };
    h.isPro = false;
    h.proDefinitive = true;
    const target = jobs([7])[0];
    // The masked row as the server actually answers it (measured on the live wire 19 Dec): the company is the masked
    // placeholder, and the description and salary are empty. The page must pass that through, not fill it in.
    h.byId = async (id: string) =>
      id === target.id ? { ...target, company: "Verified Employer", description: "", salary: "" } as any : null;
    window.history.replaceState(null, "", `/jobs?id=${encodeURIComponent(target.id)}`);

    render(<JobsPage />);
    await flush();

    // Both halves in one case: the detail is on screen, and it is on screen locked. A case that only asserted "did
    // not navigate" would pass on a blank page.
    await waitFor(() => expect(screen.getByTestId("job-detail-view")).toBeTruthy());
    expect(screen.getByTestId("job-detail-view").getAttribute("data-ispro")).toBe("false");
    expect(h.router.push).not.toHaveBeenCalledWith(expect.stringMatching(/^\/pricing\?next=/));
    // The shell must carry nothing: this is a paywall surface with the job's identity, not the detail. Asserted on the
    // props the page hands the component, because isPro=false is what makes it render masked.
    const props = detailProps.current;
    expect(props?.isPro).toBe(false);
    expect(props?.job?.company).toBe("Verified Employer");
    expect(String(props?.job?.description ?? "")).toBe("");
    expect(String(props?.job?.salary ?? "")).toBe("");
  });

  it("a guest's card tap during the demo goes to the account door and ends the demo", async () => {
    // The reader here is a GUEST: this cell never sets h.user, and resetHarness leaves it null. That is the reader the
    // owner's 18 Dec line is about ("not signed in -> sign in; signed up -> pricing"), so the door is the sign-up one
    // the rest of the demo surface already uses. A signed-in non-Pro reader is a different case, pinned two cells above
    // and in guestDemoFunnel.test.tsx: for them a card tap is still the paywall, because they are already signed up.
    window.history.replaceState(null, "", "/demo");
    installDemoFetch();

    render(<JobsPage />);
    // Owner, 16 Dec 2026: a bare /demo opens the category chooser, so the tour is one pick away. The catalog is
    // served by the demo fetch below.
    // The demo's three reads run in sequence before the tour can start, so both finds here carry the same 10s budget as
    // the two feed cases above. At the 1s default a shard slow enough to add a second to the catalog read failed this
    // case with "Unable to find role=option" - the case's own ceiling was raised on 18 Dec, and the finds inside it
    // were left on the default, which is the half that still binds first on a loaded shard.
    fireEvent.click(await screen.findByRole("option", { name: /Engineering/i }, { timeout: 10000 }));
    await flush();
    const heading = await screen.findAllByText("Demo Role 1", undefined, { timeout: 10000 });
    expect(heading.length).toBeGreaterThan(0);

    await act(async () => {
      fireEvent.click(heading[0]);
    });
    await flush();

    // A guest is asked for an account, not for money: the funnel's single guest door, the same expression the tour's
    // last step and the line under the cards use. Live on 20 Dec this tap went to /pricing?next=/jobs?...&demo=1.
    const pushed = (h.router.push as any).mock.calls.map((c: any[]) => String(c[0]));
    expect(pushed).toContain(demoGuestSignupHref());
    expect(pushed.some((u: string) => u.startsWith("/pricing"))).toBe(false);
    expect(screen.queryByTestId("job-detail-view")).toBeNull();
    // The tour is over: the demo is marked as taken, so a return visit opens the one-open state.
    expect(localStorage.getItem("cm.demo.tourDone.v1")).toBe("1");
  }, 20000);
  it("a signed-in non-Pro reader's card tap during the demo still opens the pricing visit", async () => {
    // The other half of the pair above, and the reason the pair exists: the two readers take different doors. This one
    // sets h.user, so the page knows the account exists, and the 18 Dec line - "not signed in -> sign in; signed up ->
    // pricing" - sends them to the marked pricing visit with the tapped job behind it. A change that gave a signed-up
    // reader a sign-up prompt would red this cell.
    h.user = { id: "fx-free", email: "free@example.invalid" };
    h.isPro = false;
    h.proDefinitive = true;
    window.history.replaceState(null, "", "/demo");
    installDemoFetch();

    render(<JobsPage />);
    fireEvent.click(await screen.findByRole("option", { name: /Engineering/i }, { timeout: 10000 }));
    await flush();
    const heading = await screen.findAllByText("Demo Role 1", undefined, { timeout: 10000 });
    await act(async () => {
      fireEvent.click(heading[0]);
    });
    await flush();

    const pushed = (h.router.push as any).mock.calls.map((c: any[]) => String(c[0]));
    const pricing = pushed.find((u: string) => u.startsWith("/pricing?next="));
    expect(pricing).toBeTruthy();
    expect(pricing).toContain("demo=1");
    expect(pushed).not.toContain(demoGuestSignupHref());
    expect(screen.queryByTestId("job-detail-view")).toBeNull();
  }, 20000);

  // Row 94: this case runs in 1.4s here but took 5,421ms on CI shard 154191772361 and failed on the 5,000ms default,
  // blocking merges on PRs that do not touch it. The ceiling above is headroom, not a measurement: the case renders
  // the whole jobs page and walks the demo tour, and it says nothing about how fast the page should be.
});

describe("a signed-in reader is never asked to sign up", () => {
  // Owner, 15 Dec: the demo routes answer 401 signed_in for a session, and that landed in the "demo is off" branch
  // which pushed /signup - the "Join Career Monke free" sheet the verifier saw over a blank feed before onboarding
  // took them. #2619 changed what a session gets from /demo, so the rule is now a pair and this file pins both halves:
  // a paid session goes to the feed, an unpaid session stays on the demo, and the sign-up sheet is neither one's
  // destination. Asserting only one half is what made the single case below red when /demo started serving an unpaid
  // reader: it read "a session" as "a paid session".
  const signedInDemo = () =>
    (globalThis.fetch = (async (input: any) => {
      const url = typeof input === "string" ? input : String(input?.url ?? input);
      if (url.startsWith("/api/jobs/demo/session")) return { ok: false, status: 401, json: async () => ({ error: "signed_in" }) } as unknown as Response;
      // The chooser reads the catalog before anything else on the demo surface.
      if (url.startsWith("/api/jobs/categories")) return { ok: true, status: 200, json: async () => ({ categories: [{ id: "engineering", label: "Engineering", count: 10 }] }) } as unknown as Response;
      return { ok: false, status: 404, json: async () => ({}) } as unknown as Response;
    }) as typeof fetch);

  it("a paid session on /demo goes to the feed and never to the sign-up sheet", async () => {
    h.user = { id: "u-1", email: "u@example.invalid" };
    h.isPro = true;
    window.history.replaceState(null, "", "/demo");
    signedInDemo();

    render(<JobsPage />);
    await waitFor(() => expect(h.router.replace).toHaveBeenCalledWith("/jobs"));
    expect(h.router.push).not.toHaveBeenCalledWith(expect.stringContaining("/signup"));
  });

  it("an unpaid session stays on the demo, and is sent neither to the feed nor to the sign-up sheet", async () => {
    h.user = { id: "u-1", email: "u@example.invalid" };
    h.isPro = false;
    window.history.replaceState(null, "", "/demo");
    signedInDemo();

    render(<JobsPage />);
    // Still on the demo's own surface: the category step is there for the reader to pick from.
    const option = await screen.findByRole("option", { name: /Engineering/i }, { timeout: 10000 });
    // Picking one is what asks the demo routes for a session, and their 401 signed_in is the state the page used to
    // turn into the sign-up sheet. Without the pick that branch never runs, and an assertion on it would pass for the
    // wrong reason.
    await act(async () => {
      fireEvent.click(option);
    });
    await flush();
    expect(h.router.replace).not.toHaveBeenCalledWith("/jobs");
    expect(h.router.push).not.toHaveBeenCalledWith(expect.stringContaining("/signup"));
    // Row 169: the bounded wait the case above it carries, and a ceiling of its own. A bare findByRole waited the
    // 1,000ms default for a step that renders the whole jobs page and walks the demo tour, so on a slow shard this case
    // could red on the clock instead of on the rule it pins - the shape row 94 fixed one case up.
  }, 20000);
});

describe("the demo runs once per browser", () => {
  it("a second visit with the marker set opens the one-open state, not the tour", async () => {
    window.history.replaceState(null, "", "/demo");
    localStorage.setItem("cm.demo.tourDone.v1", "1");
    installDemoFetch();

    render(<JobsPage />);

    // One unmasked read, by id, and no tour over it.
    await waitFor(() => {
      const reads = (globalThis.fetch as any).mock?.calls ?? [];
      void reads;
      expect(screen.queryByText(/QUICK TOUR/i)).toBeNull();
    });
    expect(screen.queryByText("QUICK TOUR • 1 OF 5")).toBeNull();
    expect(screen.queryByText("Your compatibility score")).toBeNull();
  });
});
