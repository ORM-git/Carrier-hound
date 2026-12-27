// @vitest-environment jsdom
// A9, at the page rather than in the code: a reader whose own burst trips the feed's rate limit must not be told the
// jobs directory is broken. The page is mounted with the REAL jobs service and only the network stubbed, so this pins
// what a 429 with `Retry-After` actually renders - the sentence, and a Retry that is held for the wait the route asked
// for instead of inviting a tap that can only be refused.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import { h, installBrowserStandIns, resetHarness } from "./jobsHarness";

vi.mock("@/lib/auth/session", async () => (await import("./jobsHarness")).sessionMock());
vi.mock("@/lib/billing/subscription", async () => (await import("./jobsHarness")).billingMock());
vi.mock("@/lib/tracker/storage", async () => (await import("./jobsHarness")).trackerMock());
vi.mock("@/lib/resume/storage", async () => (await import("./jobsHarness")).resumeStorageMock());
vi.mock("next/navigation", async () => (await import("./jobsHarness")).navigationMock());
vi.mock("@/lib/analytics/funnel", async () => (await import("./jobsHarness")).funnelMock());
vi.mock("@/lib/supabase/client", async () => (await import("./jobsHarness")).supabaseClientMock());
vi.mock("react-toastify", () => ({ toast: Object.assign(vi.fn(), { success: vi.fn(), error: vi.fn(), info: vi.fn() }) }));
vi.mock("@/components/monitoring/GlobalErrorReporter", () => ({ reportClientError: vi.fn() }));

vi.setConfig({ testTimeout: 30000 });

import JobsPage from "@/app/jobs/page";

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  window.history.replaceState(null, "", "/jobs");
  h.user = { id: "fx-pro", email: "pro@example.invalid" };
  h.isPro = true;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("a rate limit the reader has to sit out", () => {
  // Two behaviours, two tests, so neither depends on the clock staying still while the other runs. The first used to
  // assert a live countdown inside the same test that first waited for the page to mount, and on a loaded runner the
  // mount took longer than the three-second window - the countdown had already reached zero, the copy had degraded to
  // "Try again shortly", and the assertion failed for a reason that had nothing to do with the page being wrong.
  const rateLimited = (retryAfterSeconds: number) =>
    vi.stubGlobal("fetch", vi.fn(async () =>
      new Response(JSON.stringify({ error: "Rate limit exceeded. Please try again shortly.", retryAfter: retryAfterSeconds }), {
        status: 429,
        headers: { "Retry-After": String(retryAfterSeconds) },
      })
    ));

  it("pauses the feed and says it is a rate limit, never the jobs directory", async () => {
    // An hour, not the ten seconds this used to pass. The assertion below reads the Retry at whatever instant the
    // mount happens to finish, so a ten-second hold made the test a race against the runner: on a loaded shard the
    // mount took longer than the window, the countdown had already reached zero, and `disabled` was false for a reason
    // that had nothing to do with the page. The hold has to be long enough that no mount can outlast it - that is the
    // only way this asserts the behaviour rather than the machine. It still exercises the same path: the service hands
    // back the rate-limit answer for any wait above RATE_LIMIT_MAX_WAIT_MS, and the page holds the Retry for the wait
    // it was given. Nothing here asserts the rendered seconds; those belong to the clock, and to the test below.
    rateLimited(3600);

    render(<JobsPage />);

    await waitFor(() => expect(screen.queryByTestId("search-degraded-state")).toBeTruthy(), { timeout: 15000 });
    const card = screen.getByTestId("search-degraded-state");
    const copy = within(card).getByTestId("feed-failure-copy").textContent || "";
    expect(copy).toContain("loaded a lot of pages in a short time");
    expect(copy).not.toContain("jobs directory");
    expect(copy).not.toContain("temporary issue");

    // The behaviour the copy is there for: the Retry is held for the wait the route asked for, so it cannot invite a
    // tap that can only be refused. Asserted as a settled pair, in one waitFor, for the same reason as the test below:
    // useSecondsUntil computes the countdown in an effect, so the paint that first shows this card renders the button
    // with 0 seconds left and only the next commit holds it. Reading `disabled` on the first paint is a race against
    // one effect flush, and on a loaded runner the effect lands after the assertion (shard flake, 14 Dec, expected
    // false to be true at line 73). The claim is unchanged - the button ends up held, and it stays held because the
    // hold is an hour long - and it still fails if the page never holds it, at the waitFor's timeout rather than at
    // the first paint.
    await waitFor(
      () => {
        const retry = within(card).getByRole("button") as HTMLButtonElement;
        expect(retry.disabled).toBe(true);
        expect(retry.textContent || "").toMatch(/Retry in \d+s/);
      },
      { timeout: 5000 }
    );
  }, 30000);

  it("gives the Retry back when the wait it was given has passed", async () => {
    // Three seconds, above the service's own two-second threshold for waiting a limit out, so this test can watch the
    // wait actually end instead of waiting out a window sized for the other test.
    rateLimited(3);

    render(<JobsPage />);

    await waitFor(() => expect(screen.queryByTestId("search-degraded-state")).toBeTruthy(), { timeout: 15000 });
    const card = screen.getByTestId("search-degraded-state");

    // Both halves wait, in one waitFor: the button's disabled flag and its label are rendered from two different
    // values, so the flag can flip a tick before the label does. Asserting the label after the waitFor had already
    // returned read "Retry in 3s" on an enabled button (shard 1/2 at 6e337295) - a snapshot of a render that was
    // correct one tick later. Waiting for the pair is the claim: the wait ended and the label says so.
    await waitFor(
      () => {
        const retry = within(card).getByRole("button") as HTMLButtonElement;
        expect(retry.disabled).toBe(false);
        expect(retry.textContent || "").toContain("Retry");
        expect(retry.textContent || "").not.toContain("Retry in");
      },
      { timeout: 15000 }
    );
  }, 30000);
});
