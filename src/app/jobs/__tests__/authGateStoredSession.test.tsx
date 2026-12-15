// @vitest-environment jsdom
// Owner report 15 Dec: on his own phone every card said "Not scored yet" and "Upload your resume to get the
// score", on an account whose resume is fine. The cause was the bootstrap reading one null from getAuthUser -
// cookie restore on a cold navigation, a refresh in flight, or the 5s getUser timeout - and opening the guest
// gate on it, which sends the feed without an Authorization header and sets resumeState "none".
//
// The existing suites all start from a settled auth read, so none of them covered this: a null FIRST read with
// a session still on disk, and a second read that answers the reader. The assertion is the guest gate's own
// signature rather than a string on a card - a guest asks for the feed immediately even while the profile read
// hangs (guestFeedGate.test.tsx), while a signed-in reader's request waits for the profile it carries. So if
// the page reads the first null as a guest, the request goes out and this fails.
import React from "react";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, render } from "@testing-library/react";
import { fixtureJob, flush, h, installBrowserStandIns, page, resetHarness } from "./jobsHarness";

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

const USER = { id: "fx-user", email: "fixture@example.invalid" };
const STORED_SESSION = "sb-fxproject-auth-token";
const never = () => new Promise<any>(() => {});

beforeAll(installBrowserStandIns);
beforeEach(() => {
  resetHarness();
  localStorage.clear();
  document.cookie = `${STORED_SESSION}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
  window.history.replaceState(null, "", "/jobs");
});
afterEach(() => {
  cleanup();
  document.cookie = `${STORED_SESSION}=; expires=Thu, 01 Jan 1970 00:00:00 GMT; path=/`;
  window.history.replaceState(null, "", "/jobs");
});

describe("a session still on disk is not read as a guest", () => {
  it("a null first auth read with a stored session is retried, so the page is not opened as a guest", async () => {
    // The first read answers null, the way a cold cookie restore does; every read after it answers the reader.
    let reads = 0;
    Object.defineProperty(h, "user", {
      configurable: true,
      get() {
        reads += 1;
        return reads === 1 ? null : USER;
      },
    });
    localStorage.setItem(STORED_SESSION, JSON.stringify({ access_token: "fx" }));
    // A profile read that never settles: a guest asks for the feed anyway, a signed-in reader's request waits
    // for the profile it carries. That difference is the assertion.
    h.candidateProfile = never;
    h.transport = async () => page([fixtureJob(1)], false, 1);

    render(<JobsPage />);
    await act(async () => { await flush(); });
    // The retry is a real 800ms wait, so the test waits it out rather than assuming it.
    await act(async () => { await new Promise((resolve) => setTimeout(resolve, 1500)); });
    await act(async () => { await flush(); });
    await act(async () => { await flush(); });

    // The retry happened: one null read was not the answer.
    expect(reads).toBeGreaterThan(1);
    // And the page is signed-in, not guest: no feed request went out around the profile it carries.
    expect(h.calls.length).toBe(0);
  }, 20000);
});
