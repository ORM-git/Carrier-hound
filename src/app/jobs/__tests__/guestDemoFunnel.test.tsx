// @vitest-environment jsdom
// Owner, 14 Dec, revised 15 Dec: the guest demo funnel around the five follow-up steps - no category step, the ten
// unlocked rows during the tour, the one-open state after the pricing return, and the ship-dark fallback when the demo
// routes 404.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { fixtureJob, flush, installBrowserStandIns, page, resetHarness, h } from "./jobsHarness";

vi.mock("@/lib/jobs/service", async () => (await import("./jobsHarness")).jobsServiceMock());
vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));

import JobsPage from "@/app/jobs/page";
import { demoGuestSignupHref } from "@/lib/demo/demoFunnel";

const TEN = Array.from({ length: 10 }, (_, i) =>
  fixtureJob(i + 1, {
    id: `demo-${i + 1}`,
    title: `Demo Role ${i + 1}`,
    company: `Demo Company ${i + 1}`,
    category: "engineering",
  })
);

type FetchCall = { url: string; init?: RequestInit };
const fetchCalls: FetchCall[] = [];
/** 404 is what both demo routes answer while NEXT_PUBLIC_GUEST_DEMO_ENABLED is off. */
let demoRoutesLive = true;
/** Serve a three-row first page that still says there is more: the shape the scroll-to-load fix is about. */
let shortFirstPage = false;

function jsonResponse(payload: unknown, ok = true, status = 200) {
  return { ok, status, json: async () => payload } as unknown as Response;
}

function installFetch() {
  fetchCalls.length = 0;
  globalThis.fetch = (async (input: any, init?: RequestInit) => {
    const url = typeof input === "string" ? input : String(input?.url ?? input);
    fetchCalls.push({ url, init });
    if (url.startsWith("/api/jobs/categories")) {
      return jsonResponse({
        categories: [
          { id: "engineering", label: "Engineering", count: 4200 },
          { id: "marketing", label: "Marketing & Growth", count: 310 },
        ],
      });
    }
    if (url.startsWith("/api/jobs/demo/session")) {
      if (!demoRoutesLive) return jsonResponse({ error: "not_found" }, false, 404);
      return jsonResponse({ token: "demo-token", ids: TEN.map((job) => job.id) });
    }
    if (url.startsWith("/api/jobs/demo?")) {
      if (!demoRoutesLive) return jsonResponse({ error: "not_found" }, false, 404);
      const parsed = new URL(url, "https://x.test");
      if (shortFirstPage) {
        // A category whose whole corpus is a handful of rows: the first page does not fill a viewport, and the server
        // still says there is more. This is the shape measured live on 19 Dec 2026.
        if (parsed.searchParams.get("corpus") === "1" || parsed.searchParams.get("cursor")) {
          return jsonResponse({
            jobs: [4, 5, 6].map((n) => fixtureJob(n, { id: `demo-${n}`, title: `Short Page Role ${n}`, category: "engineering" })),
            nextCursor: null,
            hasMore: false,
          });
        }
        return jsonResponse({
          // `corpus: true` is what tells the hook its list continues; without it the tail never renders at all.
          corpus: true,
          jobs: [1, 2, 3].map((n) => fixtureJob(n, { id: `demo-${n}`, title: `Short Page Role ${n}`, category: "engineering" })),
          nextCursor: "cursor-1",
          hasMore: true,
        });
      }
      const id = parsed.searchParams.get("id");
      if (id) {
        const one = TEN.find((job) => job.id === id);
        return one ? jsonResponse({ jobs: [one] }) : jsonResponse({ error: "not_found" }, false, 404);
      }
      return jsonResponse({ jobs: TEN });
    }
    return jsonResponse({}, false, 404);
  }) as typeof fetch;
}

const demoCalls = () => fetchCalls.filter((call) => call.url.includes("/api/jobs/demo"));

/**
 * Owner, 16 Dec 2026: "view job then select catagory then demo". A bare /demo now opens the chooser, so every test
 * that drives the tour picks a category first. The catalog the picker reads is served by the harness, so this is the
 * real control, not a shortcut around it.
 */
async function pickCategory(label = /Engineering/i) {
  const option = await screen.findByRole("option", { name: label });
  fireEvent.click(option);
  await flush();
}

beforeAll(() => {
  installBrowserStandIns();
});

beforeEach(() => {
  resetHarness();
  installFetch();
  demoRoutesLive = true;
  // The tour's dismissal is a browser marker now, so one test's dismissal must not follow the next test into the demo.
  window.localStorage.clear();
  window.history.replaceState({}, "", "/demo");
});

afterEach(cleanup);

describe("the demo's entry", () => {
  it("opens on the category step and mints nothing until one is picked", async () => {
    render(<JobsPage />);

    // Owner, 16 Dec 2026: "view job then select catagory then demo" - the chooser is the demo's entry again. This
    // reverses his 15 Dec "View jobs ke baad catagory mat dikhaoo", which is what this test used to pin.
    expect(await screen.findByTestId("demo-category-step")).toBeTruthy();
    expect(await screen.findByRole("option", { name: /Engineering/i })).toBeTruthy();
    // Nothing has been minted for a screen that has nothing to show yet.
    expect(demoCalls()).toHaveLength(0);

    await pickCategory();

    await waitFor(() => expect(demoCalls().some((call) => call.url.startsWith("/api/jobs/demo/session"))).toBe(true));
    const session = demoCalls().find((call) => call.url.startsWith("/api/jobs/demo/session"))!;
    expect(session.init?.method).toBe("POST");
    // The route still picks the ten itself, so the request carries no ids - but it does carry the category the
    // reader just chose, which is what the pick is for.
    expect(JSON.parse(String(session.init?.body))).toEqual({ category: "engineering" });

    // The tour's rows are the demo's own, not the guest feed's. A card prints its title twice at phone width, so the
    // count is not the assertion - its presence is.
    expect((await screen.findAllByText("Demo Role 1")).length).toBeGreaterThan(0);
    expect(screen.queryByTestId("demo-category-step")).toBeNull();
  });

  it("still reaches the tour when the category catalog cannot be read", async () => {
    // The picker's list is a network read, and a failed read leaves it with nothing to click. The demo must not
    // become a blank screen because of it: the skip control opens the tour with no category, which is what the route
    // does when none is named.
    globalThis.fetch = (async (input: any, init?: RequestInit) => {
      const url = typeof input === "string" ? input : String(input?.url ?? input);
      fetchCalls.push({ url, init });
      if (url.startsWith("/api/jobs/categories")) return jsonResponse({ error: "unavailable" }, false, 503);
      if (url.startsWith("/api/jobs/demo/session")) {
        return jsonResponse({ token: "demo-token", ids: TEN.map((job) => job.id) });
      }
      if (url.startsWith("/api/jobs/demo?")) return jsonResponse({ jobs: TEN });
      return jsonResponse({}, false, 404);
    }) as typeof fetch;

    render(<JobsPage />);

    const skip = await screen.findByTestId("demo-category-skip");
    fireEvent.click(skip);
    await flush();
    expect((await screen.findAllByText("Demo Role 1")).length).toBeGreaterThan(0);
  });

  it("draws the demo's dummy score on the guest's masked cards", { timeout: 15000 }, async () => {
    // Owner, 19 Dec: a guest's three cards are blurred like a free preview and still carry the dummy number, because
    // the tour's first step points at it. This is the wiring between the two halves of that rule: the route sends the
    // ladder and the card prints it. Both halves failed before this patch - the route nulled every score, and the card
    // collapsed the slot on a masked row even when a number did arrive - so a cell that only read the route, or only
    // the card, would have missed one of them.
    const scored = TEN.slice(0, 3).map((job, i) => ({
      ...job,
      score: [86, 81, 78][i],
      comp_masked: true,
      location: "",
      salary: "",
    }));
    globalThis.fetch = (async (input: any, init?: RequestInit) => {
      const url = typeof input === "string" ? input : String(input?.url ?? input);
      fetchCalls.push({ url, init });
      if (url.startsWith("/api/jobs/categories")) {
        return jsonResponse({ categories: [{ id: "engineering", label: "Engineering", count: 4200 }] });
      }
      if (url.startsWith("/api/jobs/demo/session")) {
        return jsonResponse({ token: "demo-token", ids: scored.map((job) => job.id) });
      }
      if (url.startsWith("/api/jobs/demo?")) return jsonResponse({ jobs: scored });
      return jsonResponse({}, false, 404);
    }) as typeof fetch;

    render(<JobsPage />);
    await pickCategory();
    await waitFor(() => expect(screen.getAllByText(/86/).length).toBeGreaterThan(0));
    expect(screen.getAllByText(/81/).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/78/).length).toBeGreaterThan(0);
    // And still masked: the employer is the blurred label, not the row's own company name.
    expect(screen.queryByText("Demo Company 1")).toBeNull();
    expect(screen.getAllByText("Company hidden").length).toBeGreaterThan(0);
  });
});

describe("the controls around the tour", () => {
  // Owner, 16 Dec 2026: "the tour should sit after the Sign up / View demo choice". A reader who picks View demo and
  // lands in the demo gets the tour; a reader who has not chosen a category yet gets the chooser with no popup over it;
  // the landing is not the demo, so it never opens there. One rule for a guest and for a signed-in reader: the choice
  // earns the tour, not the session. Each case below is bound to one part of that rule.
  const TOUR = { name: /Guided Product Tour/i };

  it("opens the tour for a guest who chose a category and is in the demo", { timeout: 15000 }, async () => {
    render(<JobsPage />);
    expect(await screen.findByTestId("demo-category-step")).toBeTruthy();
    await pickCategory();
    // The tour mounts after its own anchor wait (up to 2500ms in JobsProductTour), so this waits past that window.
    expect(await screen.findByRole("dialog", TOUR, { timeout: 4000 })).toBeTruthy();
    expect(await screen.findByText(/QUICK TOUR/i)).toBeTruthy();
  });

  it("does not open the tour before a category is chosen", { timeout: 15000 }, async () => {
    render(<JobsPage />);
    expect(await screen.findByTestId("demo-category-step")).toBeTruthy();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 3200));
    });
    expect(screen.queryByRole("dialog", TOUR)).toBeNull();
    expect(screen.queryByText(/QUICK TOUR/i)).toBeNull();
  });

  it("does not open the tour outside the demo, where nobody has made the choice", { timeout: 15000 }, async () => {
    // The landing hands a guest to /demo; the tour is the demo's, so the jobs page without a demo phase - the shape
    // the landing and every non-demo entry render - must never raise it.
    window.history.replaceState({}, "", "/jobs");
    h.transport = async () => page([fixtureJob(7, { id: "feed-7", title: "Plain Feed Role", category: "engineering" })], false);
    render(<JobsPage />);
    await flush();
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 3200));
    });
    expect(screen.queryByRole("dialog", TOUR)).toBeNull();
    expect(screen.queryByText(/QUICK TOUR/i)).toBeNull();
  });

  it("keeps the tour closed once the reader dismisses it", { timeout: 15000 }, async () => {
    render(<JobsPage />);
    await pickCategory();
    // The tour renders two exit controls (the header's icon and the footer's labelled button); either one exits.
    const exits = await screen.findAllByRole("button", { name: /^Exit( tour)?$/i }, { timeout: 6000 });
    fireEvent.click(exits[0]);
    await waitFor(() => expect(screen.queryByText(/QUICK TOUR/i)).toBeNull());
    // A re-render must not reopen it: the dismissal belongs to the reader, not to the render.
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 3200));
    });
    expect(screen.queryByRole("dialog", TOUR)).toBeNull();
  });

  // Owner, 16 Dec 2026: the tour appears once, after the choice. A dismissal that a reload undoes is the same popup
  // again in slower form, so Exit records the reader's own marker - the same one the funnel's completion path writes.
  it("opens again in a new session, even though this browser dismissed and finished it before", { timeout: 25000 }, async () => {
    // Main, 19 Dec, from the walker: the tour was one-shot per browser, forever - his own browser had dismissed it once
    // and could never see it again without clearing storage. The suppression is the session's now; the local stamps stay
    // as the record they were (the funnel's one-open return state is keyed to them).
    window.localStorage.setItem("cm.demo.tourDismissed.v1", "1");
    window.localStorage.setItem("cm.demo.tourDone.v1", "1");
    render(<JobsPage />);
    await pickCategory();
    // A new session: the tour is back.
    expect((await screen.findAllByRole("button", { name: /^Exit( tour)?$/i }, { timeout: 6000 })).length).toBeGreaterThan(0);
    // And within this session a dismissal keeps it closed on the next load, which is what "per session" means.
    const exits = await screen.findAllByRole("button", { name: /^Exit( tour)?$/i });
    fireEvent.click(exits[0]);
    expect(window.sessionStorage.getItem("cm.demo.tourSession.v1")).toBe("1");
  });

  it("records the dismissal so a reload does not bring the tour back, and keeps the demo's open cards", { timeout: 25000 }, async () => {
    render(<JobsPage />);
    await pickCategory();
    const exits = await screen.findAllByRole("button", { name: /^Exit( tour)?$/i }, { timeout: 6000 });
    fireEvent.click(exits[0]);
    // Main, 19 Dec: Exit writes both markers - the dismissal keeps the overlay shut, and the funnel marker is what the
    // session-keyed downgrade reads. For a guest the phase still stays "tour" (that effect needs a session), so the
    // demo's open cards below are unchanged.
    expect(window.localStorage.getItem("cm.demo.tourDismissed.v1")).toBe("1");
    expect(window.localStorage.getItem("cm.demo.tourDone.v1")).toBe("1");

    // A reload of the same URL, with the markers the reader's browser now holds.
    cleanup();
    fetchCalls.length = 0;
    window.history.replaceState({}, "", "/demo?category=engineering");
    render(<JobsPage />);
    // The rows have to be on screen before the absence means anything: the tour only mounts against a ready feed.
    expect((await screen.findAllByText("Demo Role 1")).length).toBeGreaterThan(0);
    await act(async () => {
      await new Promise((resolve) => setTimeout(resolve, 3200));
    });
    expect(screen.queryByText(/QUICK TOUR/i)).toBeNull();
    // And the demo is still the tour-shaped one: every row is read, never the single-open read the funnel's completion
    // produces.
    const reads = fetchCalls.filter((call) => call.url.startsWith("/api/jobs/demo?"));
    expect(reads.some((call) => call.url.includes("id="))).toBe(false);
  });

  it("still records the marker when the funnel completes, and ends a guest at sign-up", { timeout: 25000 }, async () => {
    // The completion path owns its own write; this pins it so the Exit change cannot quietly replace it.
    render(<JobsPage />);
    await pickCategory();
    // The tour only shows the steps whose anchors are on screen, so walk whatever Nexts this feed has and stop at the
    // last one rather than assuming a count.
    await screen.findAllByRole("button", { name: /^Exit( tour)?$/i }, { timeout: 6000 });
    for (let step = 0; step < 8; step += 1) {
      const next = screen.queryByRole("button", { name: /^Next\b/i });
      if (!next) break;
      fireEvent.click(next);
      await flush();
    }
    // Owner, 19 Dec: the last step closes with "OK" - the demo is a taste, not the shelf - and the way on to a full
    // feed is the sign-in line above the button. The intent this test has always had still holds: a guest who finishes
    // the tour ends up at sign-up, so the click has to reach the funnel's completion path, which pushes /signup.
    const last = await screen.findByRole("button", { name: /^OK$/i }, { timeout: 6000 });
    expect(screen.queryByRole("button", { name: /^Done\b/i })).toBeNull();
    fireEvent.click(last);
    await flush();
    await waitFor(() => expect(window.localStorage.getItem("cm.demo.tourDone.v1")).toBe("1"));
    // The completion path marks the funnel, not a dismissal: the two must not be the same write.
    expect(window.localStorage.getItem("cm.demo.tourDismissed.v1")).toBeNull();
    // And the exit is the sign-up that hands the reader back to the chooser, carrying the demo's own marker.
    expect(h.router.push).toHaveBeenCalledWith("/signup?next=%2Fdemo%3Fdemo%3D1");
  });

  it("lands a reader who finished the tour on the one-open state when they come back by Browser Back", { timeout: 25000 }, async () => {
    // Owner, 19 Dec 2026 (via main): back from pricing is one card open and the rest masked, whichever way the reader
    // comes back. The return-state rule used to run inside the entry effect, before the session was known, so it never
    // fired on a cold load: Browser Back reopened the five-open tour list while pricing's own Back-to-jobs link landed
    // on one open. This cell renders with the session arriving after the demo effect, which is the cold-load order.
    h.user = { id: "user-back", email: "reader@example.com" } as never;
    window.localStorage.setItem("cm.demo.tourDone.v1", "1");
    window.history.replaceState({}, "", "/demo?category=engineering");
    render(<JobsPage />);
    // The last demo read is the single-id one, which is the one-open return state. A tour list read can go out once
    // before the session lands, because the downgrade cannot run until it knows who is asking; what this cell pins is
    // the state the reader is left in.
    await waitFor(() => {
      const reads = demoCalls().filter((call) => call.url.startsWith("/api/jobs/demo?"));
      expect(reads.length).toBeGreaterThan(0);
      expect(reads[reads.length - 1].url).toContain("id=demo-1");
    });
    expect(window.localStorage.getItem("cm.demo.tourDone.v1")).toBe("1");
  });

  it("does not paint the empty state while the demo's own read is still in flight", { timeout: 25000 }, async () => {
    // Owner walk, 19 Dec 2026 on cac71e89: the demo list showed "No positions currently found" before any card. The
    // demo owns that slot - its own line when its read refuses or comes back empty, and nothing while it is loading.
    let release: (value: unknown) => void = () => {};
    const pending = new Promise((resolve) => { release = resolve; });
    globalThis.fetch = (async (input: any, _init?: RequestInit) => {
      const url = typeof input === "string" ? input : String(input?.input ?? input);
      if (url.startsWith("/api/jobs/categories")) {
        return jsonResponse({ categories: [{ id: "engineering", label: "Engineering", count: 4200 }] });
      }
      if (url.startsWith("/api/jobs/demo/session")) {
        await pending;
        return jsonResponse({ token: "demo-token", ids: TEN.map((job) => job.id) });
      }
      if (url.startsWith("/api/jobs/demo?")) return jsonResponse({ jobs: TEN });
      return jsonResponse({}, false, 404);
    }) as typeof fetch;

    render(<JobsPage />);
    await pickCategory();
    await flush();
    // The demo's read has not answered: no card, and no empty-state sentence doing the loading state's job.
    expect(screen.queryByText(/No positions currently found/i)).toBeNull();

    release(null);
    await waitFor(() => expect(screen.getAllByText("Demo Role 1").length).toBeGreaterThan(0));
    expect(screen.queryByText(/No positions currently found/i)).toBeNull();
  });

  it("resolves to the one-open state when the restored document is shown again (Browser Back)", { timeout: 25000 }, async () => {
    // Owner walk, 19 Dec 2026 on cac71e89: Back from the payment screen came back to five open cards. A restored
    // document does not mount, so no effect runs; `pageshow` is how the browser announces it. jsdom cannot produce a
    // real bfcache restore, so this cell drives the listener directly: the page is mounted on the tour with no marker,
    // the marker appears (as it would have when the reader pressed Done), and the event is fired.
    h.user = { id: "user-restore", email: "reader@example.com" } as never;
    window.history.replaceState({}, "", "/demo?category=engineering");
    render(<JobsPage />);
    await waitFor(() => {
      const reads = demoCalls().filter((call) => call.url.startsWith("/api/jobs/demo?"));
      expect(reads.some((call) => !call.url.includes("id="))).toBe(true);
    });

    window.localStorage.setItem("cm.demo.tourDone.v1", "1");
    await act(async () => {
      window.dispatchEvent(new Event("pageshow"));
    });

    await waitFor(() => {
      const reads = demoCalls().filter((call) => call.url.startsWith("/api/jobs/demo?"));
      expect(reads[reads.length - 1].url).toContain("id=demo-1");
    });
  });

  it("wires and unwires the restore listeners", { timeout: 25000 }, async () => {
    // The provable half, kept apart from the cell above on purpose: jsdom has no bfcache, so what can be asserted
    // honestly is that the page listens for both events while the demo is open and stops when it closes.
    const added: string[] = [];
    const removed: string[] = [];
    const addSpy = vi.spyOn(window, "addEventListener").mockImplementation((type: string) => { added.push(type); });
    const removeSpy = vi.spyOn(window, "removeEventListener").mockImplementation((type: string) => { removed.push(type); });
    h.user = { id: "user-wire", email: "reader@example.com" } as never;
    window.history.replaceState({}, "", "/demo?category=engineering");
    const view = render(<JobsPage />);
    await flush();
    expect(added).toContain("pageshow");
    expect(added).toContain("popstate");
    view.unmount();
    expect(removed).toContain("pageshow");
    expect(removed).toContain("popstate");
    addSpy.mockRestore();
    removeSpy.mockRestore();
  });

  it("hands a guest who finished the tour to sign-up, carrying the demo's entry rather than /jobs", { timeout: 25000 }, async () => {
    // Owner, 19 Dec 2026: "view job ke baad sign up ke baad catagory choose then view demo me 5 then payment then
    // onboarding". The guest's last step carries a sign-in line; it used to send them to /jobs, which skipped the
    // category and the demo. It now carries the funnel's own marked entry.
    render(<JobsPage />);
    await pickCategory();
    await screen.findAllByRole("button", { name: /^Exit( tour)?$/i }, { timeout: 6000 });
    for (let step = 0; step < 8; step += 1) {
      const next = screen.queryByRole("button", { name: /^Next\b/i });
      if (!next) break;
      fireEvent.click(next);
      await flush();
    }
    const note = await screen.findByTestId("demo-tour-signin-note", {}, { timeout: 6000 });
    fireEvent.click(note);
    await flush();
    expect(h.router.push).toHaveBeenCalledWith("/signup?next=%2Fdemo%3Fdemo%3D1");
  });

  it("pins the destination the demo hands a guest to, once, so no control can drift from it", () => {
    // Row 157, live on d1ff6df167c3 at 07:31 IST: the tour's sign-in line already carried the funnel's entry while the
    // line under the cards carried /jobs. The value is pinned here and the controls below are asserted against the same
    // function, so a copy that drifts reds instead of shipping.
    expect(demoGuestSignupHref()).toBe("/signup?next=%2Fdemo%3Fdemo%3D1");
  });

  it("the line under the guest's cards carries the demo's entry, not /jobs", { timeout: 25000 }, async () => {
    // The way on from the guest cap. Live on d1ff6df167c3 at 07:31:10 IST this control landed on
    // /signup?next=%2Fjobs, so a guest who signed up from it was dropped on the feed with no category and no demo.
    render(<JobsPage />);
    await pickCategory();
    const line = await screen.findByTestId("demo-guest-signin-line", {}, { timeout: 6000 });
    const button = line.querySelector("button") as HTMLButtonElement;
    fireEvent.click(button);
    await flush();
    expect(h.router.push).toHaveBeenCalledWith(demoGuestSignupHref());
    expect(h.router.push).not.toHaveBeenCalledWith("/signup?next=%2Fjobs");
  });

  it("Save on a guest's demo card carries the demo's entry, not /jobs", { timeout: 25000 }, async () => {
    // Live on d1ff6df167c3 at 07:31:34 IST: a guest tapping Save on a demo card landed on /signup?next=%2Fjobs - the
    // same drift, one control further in. Save is not the apply path, so this is handleSaveJob's guest branch.
    render(<JobsPage />);
    await pickCategory();
    const saves = await screen.findAllByRole("button", { name: "Save job" }, { timeout: 6000 });
    fireEvent.click(saves[0]);
    await flush();
    expect(h.router.push).toHaveBeenCalledWith(demoGuestSignupHref());
    expect(h.router.push).not.toHaveBeenCalledWith("/signup?next=%2Fjobs");
  });

  it("a guest tapping an open demo card is asked to sign up, not to pay", { timeout: 25000 }, async () => {
    // Owner, 18 Dec 2026 (app chat), on the demo's open cards: "not signed in -> sign in; signed up -> pricing".
    // Read live on 20 Dec: a guest tapping an open card landed on
    // /pricing?next=%2Fjobs%3Fcategory%3Dengineering%26id%3D...&demo=1 with the signed-in line about coming back to a
    // job, so the first thing the product asked of someone with no account was money.
    render(<JobsPage />);
    await pickCategory();
    const cards = await screen.findAllByTestId("job-card", {}, { timeout: 6000 });
    fireEvent.click(cards[0]);
    await flush();
    expect(h.router.push).toHaveBeenCalledWith(demoGuestSignupHref());
    const pushed = (h.router.push as unknown as { mock: { calls: [string][] } }).mock.calls.map((c) => c[0]);
    expect(pushed.some((url) => url.startsWith("/pricing"))).toBe(false);
  });

  it("after the five steps a guest's Save goes to the payment page, and the sign-up door here is closed on purpose", { timeout: 30000 }, async () => {
    // Owner, 28 Dec 2026 (app chat): "5 steps over hone ke baad ... if they tap on any part of the card they should be
    // redirected to Payment page." Save is part of the card. Before this the post-tour guest still took the funnel's
    // sign-up door, which is right DURING the tour (the cell above) and wrong after it.
    window.localStorage.setItem("cm.demo.tourDone.v1", "1");
    window.history.replaceState({}, "", "/demo?category=engineering");
    render(<JobsPage />);
    const saves = await screen.findAllByRole("button", { name: "Save job" }, { timeout: 8000 });
    fireEvent.click(saves[0]);
    await flush();
    const pushed = (h.router.push as unknown as { mock: { calls: [string][] } }).mock.calls.map((c) => c[0]);
    expect(pushed.some((url) => url.startsWith("/pricing?next="))).toBe(true);
    // The absence is the assertion, and it is the one a future change is most likely to break: if someone reopens a
    // sign-up door on the card after the tour, this cell is what should fail, and this comment is why failing is right.
    // Owner, 28 Dec 2026: after the five steps, any part of the card goes to the payment page. During the tour the
    // sign-up door stays (the cells above assert it), so the two halves together pin the boundary.
    expect(pushed.some((url) => url.startsWith("/signup"))).toBe(false);
  });

  it("after the five steps a guest's Apply goes to the payment page carrying the job, and must not reopen the sign-up door", { timeout: 30000 }, async () => {
    // Same instruction, on the control the owner names first in practice. The destination keeps the job it was about,
    // so paying still opens the card the reader tapped.
    window.localStorage.setItem("cm.demo.tourDone.v1", "1");
    window.history.replaceState({}, "", "/demo?category=engineering");
    render(<JobsPage />);
    const applies = await screen.findAllByRole("button", { name: /^Apply$/ }, { timeout: 8000 });
    fireEvent.click(applies[0]);
    await flush();
    const pushed = (h.router.push as unknown as { mock: { calls: [string][] } }).mock.calls.map((c) => c[0]);
    const pricing = pushed.filter((url) => url.startsWith("/pricing?next="));
    expect(pricing.length).toBeGreaterThan(0);
    expect(pricing.some((url) => decodeURIComponent(url).includes("/jobs?id="))).toBe(true);
    // Same absence, same reason: post-tour the card's own controls must not fall back to the funnel's sign-up door.
    expect(pushed.some((url) => url.startsWith("/signup"))).toBe(false);
  });

  it("the phone filter sheet hands a guest on the demo the funnel's entry, not /jobs", { timeout: 25000 }, async () => {
    // The third control of the same class (row 157): at phone width the Filters tap opens this sheet for a guest, and
    // its "Sign in" link is the only way to an account from there. Live on d1ff6df167c3 it carried
    // /signup?next=%2Fjobs, so a guest who took it signed up onto the feed with no category and no demo.
    render(<JobsPage />);
    await pickCategory();
    fireEvent.click(await screen.findByRole("button", { name: "Open filter settings" }, { timeout: 6000 }));
    await flush();
    const links = await screen.findAllByRole("link", { name: "Sign in" });
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expect(link.getAttribute("href")).toBe(demoGuestSignupHref());
    expect(links.some((link) => link.getAttribute("href") === "/signup?next=%2Fjobs")).toBe(false);
  });

  it("ends a signed-in reader's finished tour on the feed, not on payment", { timeout: 25000 }, async () => {
    // Owner, 21 Dec 2026 (via main): "after step 5, it is skipping directly to payment page. we need to let people
    // scroll and play around instead of jumping to payment." The account is behind this reader, so the last step now
    // closes the tour where they are: the feed stays, scrollable, with the same locked cards and filters, and payment
    // is reached only by tapping something locked (the 17 Dec rule). The 19 Dec behaviour this replaces pushed the
    // demo's own pricing visit; against that code this cell fails on the first expectation.
    h.user = { id: "user-pay", email: "reader@example.com" } as never;
    render(<JobsPage />);
    await pickCategory();
    await screen.findAllByRole("button", { name: /^Exit( tour)?$/i }, { timeout: 6000 });
    for (let step = 0; step < 8; step += 1) {
      const next = screen.queryByRole("button", { name: /^Next\b/i });
      if (!next) break;
      fireEvent.click(next);
      await flush();
    }
    const last = await screen.findByRole("button", { name: /^Done$/i }, { timeout: 6000 });
    fireEvent.click(last);
    await flush();
    // No pricing visit on completion, and no trip back to the chooser either.
    expect(h.router.push).not.toHaveBeenCalledWith(expect.stringMatching(/^\/pricing/));
    expect(h.router.push).not.toHaveBeenCalledWith("/demo?demo=1");
    // The tour is gone and the demo's own done mark is written, so the feed is the reader's for the rest of the visit.
    await waitFor(() => expect(screen.queryByText(/QUICK TOUR/i)).toBeNull());
    expect(window.localStorage.getItem("cm.demo.tourDone.v1")).toBe("1");
  });

  it("brings a signed-in reader who pressed Exit back to the one-open state, not a tour phase with no overlay", { timeout: 25000 }, async () => {
    // Main, 19 Dec 2026: Exit writes the funnel marker too, and this is why - the downgrade effect keys on that marker,
    // so without it a signed-in reader who pressed Exit came back to a page still in the tour phase whose overlay would
    // not open. The failure this cell pins is the state, not the marker: the last demo read on the return is the
    // single-id one.
    h.user = { id: "user-exit", email: "reader@example.com" } as never;
    render(<JobsPage />);
    await pickCategory();
    const exits = await screen.findAllByRole("button", { name: /^Exit( tour)?$/i }, { timeout: 6000 });
    fireEvent.click(exits[0]);
    await waitFor(() => expect(screen.queryByText(/QUICK TOUR/i)).toBeNull());
    expect(window.localStorage.getItem("cm.demo.tourDismissed.v1")).toBe("1");
    expect(window.localStorage.getItem("cm.demo.tourDone.v1")).toBe("1");

    // The return, in the cold-load order the downgrade was written for: the session lands after the demo effect.
    cleanup();
    fetchCalls.length = 0;
    window.history.replaceState({}, "", "/demo?category=engineering");
    render(<JobsPage />);
    await waitFor(() => {
      const reads = demoCalls().filter((call) => call.url.startsWith("/api/jobs/demo?"));
      expect(reads.length).toBeGreaterThan(0);
      expect(reads[reads.length - 1].url).toContain("id=demo-1");
    });
    expect(screen.queryByText(/QUICK TOUR/i)).toBeNull();
  });

  it("still opens the tour for a reader with a session, and Exit closes it without navigating", { timeout: 15000 }, async () => {
    // Same rule for a session: the choice earns the tour. Exit must not navigate - a control labelled Exit that moves
    // the reader is not an exit.
    h.user = { id: "user-tour", email: "reader@example.com" } as never;
    render(<JobsPage />);
    await pickCategory();
    // The tour renders two exit controls (the header's icon and the footer's labelled button); either one exits.
    const exits = await screen.findAllByRole("button", { name: /^Exit( tour)?$/i }, { timeout: 6000 });
    fireEvent.click(exits[0]);
    await waitFor(() => expect(screen.queryByText(/QUICK TOUR/i)).toBeNull());
    expect(window.location.pathname).toBe("/demo");
    expect(window.location.search).not.toContain("post_pricing");
  });
});

describe("the state the pricing return leaves", () => {
  it("keeps one row open and the rest of the page on the masked guest feed", async () => {
    window.history.replaceState({}, "", "/demo?category=engineering&phase=post_pricing");
    h.transport = async () => page([fixtureJob(9, { id: "feed-9", title: "Masked Feed Role", category: "engineering" })], false);

    render(<JobsPage />);

    // Exactly one unmasked read, by id, and it is the top id the session named.
    await waitFor(() => {
      const reads = demoCalls().filter((call) => call.url.startsWith("/api/jobs/demo?"));
      expect(reads).toHaveLength(1);
      expect(reads[0].url).toContain("id=demo-1");
    });
    // The list read that would hand back all twelve is never made after the pricing return.
    expect(demoCalls().some((call) => !call.url.includes("id=") && call.url.startsWith("/api/jobs/demo?"))).toBe(false);

    expect((await screen.findAllByText("Demo Role 1")).length).toBeGreaterThan(0);
    expect((await screen.findAllByText("Masked Feed Role")).length).toBeGreaterThan(0);
    expect(screen.queryByTestId("demo-category-step")).toBeNull();
  });
});

/**
 * The pinned card belongs to the visit that ran the tour (25 Dec 2026).
 *
 * Deleting the flag restores the bug with every other demo cell green, so these two are the pair that pins it: the
 * completion visit keeps its one open row (that is the state the funnel ends in), and a return visit - the marker puts
 * the reader into the same state without a tour - does not get the card pinned above the feed it came to read.
 */
describe("the demo's open card is pinned for the completion visit, not for a return", () => {
  it("completion visit: the open row is still on top of the feed", { timeout: 25000 }, async () => {
    window.history.replaceState({}, "", "/demo?category=engineering&phase=post_pricing");
    h.transport = async () => page([fixtureJob(9, { id: "feed-9", title: "Masked Feed Role", category: "engineering" })], false);
    render(<JobsPage />);
    expect((await screen.findAllByText("Demo Role 1")).length).toBeGreaterThan(0);
  });

  it("return visit: the marker puts the reader in the one-open state, and nothing is pinned", { timeout: 25000 }, async () => {
    h.user = { id: "user-return", email: "reader@example.com" } as never;
    window.localStorage.setItem("cm.demo.tourDone.v1", "1");
    window.history.replaceState({}, "", "/demo?category=engineering");
    h.transport = async () => page([fixtureJob(9, { id: "feed-9", title: "Masked Feed Role", category: "engineering" })], false);
    render(<JobsPage />);
    // The downgrade lands once the session is known, so the feed row is the state to wait for.
    expect((await screen.findAllByText("Masked Feed Role")).length).toBeGreaterThan(0);
    expect(screen.queryByText("Demo Role 1")).toBeNull();
  });
});

describe("ship dark", () => {
  it("falls back to the sign-up path when the demo routes are off", async () => {
    demoRoutesLive = false;
    render(<JobsPage />);

    // The fallback lives on the tour's own failure path, so the reader has to be past the chooser for it to fire.
    await pickCategory();
    await waitFor(() => {
      expect(h.router.push).toHaveBeenCalledWith("/signup?next=%2Fjobs");
    });
  });
});

describe("when the demo has no rows", () => {
  it("stays on the demo with a line instead of bouncing to sign-up", async () => {
    // The session route answers 404 no_demo_jobs when nothing active is behind the demo. That is not the flag being
    // off, so it must not look like it: no sign-up push, and the guest can try again from the line.
    globalThis.fetch = (async (input: any) => {
      const url = typeof input === "string" ? input : String(input?.url ?? input);
      if (url.startsWith("/api/jobs/demo/session")) return jsonResponse({ error: "no_demo_jobs" }, false, 404);
      return jsonResponse({}, false, 404);
    }) as typeof fetch;

    render(<JobsPage />);
    // This override answers 404 to everything, including the category catalog, so the chooser's own no-dead-end
    // control is the way through - which is the path a real reader with a failed catalog read takes.
    fireEvent.click(await screen.findByTestId("demo-category-skip"));
    await flush();

    const notice = await screen.findByTestId("demo-feed-notice");
    expect(notice.textContent).toContain("No demo jobs to show just now");
    expect(h.router.push).not.toHaveBeenCalledWith("/signup?next=%2Fjobs");
    expect(screen.queryByTestId("demo-category-step")).toBeNull();
  });
});

describe("when the demo's budget refuses the pick", () => {
  it("a 429 on the mint keeps the guest on the demo with the real wait, never on /signup", async () => {
    // Live, 14 Dec: the guest budget refused a category pick and the owner read the result as "engineering is still
    // broken". A 429 is "come back in a moment", so it must stay on the demo and say how long the server said.
    globalThis.fetch = (async (input: any) => {
      const url = typeof input === "string" ? input : String(input?.url ?? input);
      if (url.startsWith("/api/jobs/categories")) {
        return jsonResponse({ categories: [{ id: "engineering", label: "Engineering", count: 10 }] });
      }
      if (url.startsWith("/api/jobs/demo/session")) {
        return jsonResponse({ error: "rate_limited", retryAfter: 589 }, false, 429);
      }
      return jsonResponse({}, false, 404);
    }) as typeof fetch;

    render(<JobsPage />);
    await pickCategory();

    const notice = await screen.findByTestId("demo-feed-notice");
    expect(notice.textContent).toContain("about 10 minutes");
    expect(h.router.push).not.toHaveBeenCalledWith("/signup?next=%2Fjobs");
    expect(screen.queryByTestId("demo-category-step")).toBeNull();
  });

  it("a 429 on the read is the same state, not an unavailable demo", async () => {
    // The budget is spent at the read now (DEMO_USED_SESSION_* in the read route), so this is the path that will fire
    // in practice: the mint succeeds, the rows are refused.
    globalThis.fetch = (async (input: any) => {
      const url = typeof input === "string" ? input : String(input?.url ?? input);
      if (url.startsWith("/api/jobs/categories")) {
        return jsonResponse({ categories: [{ id: "engineering", label: "Engineering", count: 10 }] });
      }
      if (url.startsWith("/api/jobs/demo/session")) {
        return jsonResponse({ token: "demo-token", ids: TEN.map((job) => job.id) });
      }
      if (url.startsWith("/api/jobs/demo?")) {
        return jsonResponse({ error: "rate_limited", retryAfter: 120 }, false, 429);
      }
      return jsonResponse({}, false, 404);
    }) as typeof fetch;

    render(<JobsPage />);
    await pickCategory();

    const notice = await screen.findByTestId("demo-feed-notice");
    expect(notice.textContent).toContain("about 2 minutes");
    expect(h.router.push).not.toHaveBeenCalledWith("/signup?next=%2Fjobs");
    expect(screen.queryByTestId("demo-category-step")).toBeNull();
  });
});

describe("the URL the pricing return lands on", () => {
  it("keeps its phase when the page's own filter sync rewrites the query string first", async () => {
    // The production race: the filter-sync effect runs on the first pass and deletes a category the page has not
    // restored yet, so a phase effect that re-read location.search afterwards lost both params and put the guest back
    // on step 1. The mock now applies the rewrite to the real URL, which is what the browser does.
    h.router.replace.mockImplementation((url: string) => {
      window.history.replaceState({}, "", url);
    });
    window.history.replaceState({}, "", "/demo?category=healthcare&phase=post_pricing");
    h.transport = async () => page([fixtureJob(9, { id: "feed-9", title: "Masked Feed Role", category: "healthcare" })], false);

    render(<JobsPage />);

    expect((await screen.findAllByText("Demo Role 1")).length).toBeGreaterThan(0);
    expect(screen.queryByTestId("demo-category-step")).toBeNull();
    expect((await screen.findAllByText("Masked Feed Role")).length).toBeGreaterThan(0);
  });
});

/**
 * Measured live, 19 Dec 2026: three cards on a 900px viewport put the demo's sentinel at top 951 with the document
 * barely taller than the screen. The reader cannot scroll the sentinel into view, so the observer has no change to
 * report and the list never advances - the button was the only way on. Once the list was long, the same sentinel at
 * the same height worked on every scroll, so this is about a short first page, not about the category.
 */
describe("a demo first page too short to scroll", () => {
  beforeEach(() => {
    shortFirstPage = true;
  });
  afterEach(() => {
    shortFirstPage = false;
  });

  it("asks for the next page without a scroll, and appends it under the rows already there", { timeout: 15000 }, async () => {
    render(<JobsPage />);
    await pickCategory();
    // No scroll, no button press: the tail is inside the viewport from the start, so the page asks once by itself.
    await waitFor(() => expect(demoCalls().some((call) => call.url.includes("corpus=1"))).toBe(true), { timeout: 8000 });
    // The page it asked for is appended under the three that were already on screen. The cards render in both the
    // desktop and the phone tree, so each title appears more than once.
    expect((await screen.findAllByText(/Short Page Role 4/)).length).toBeGreaterThan(0);
    expect(screen.getAllByText(/Short Page Role 1/).length).toBeGreaterThan(0);
  });
});
