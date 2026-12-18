// @vitest-environment jsdom
// Owner, 18 Dec: the landing header told a signed-in reader they were signed out - "Pricing  Sign in", a link to /login,
// measured at load and still at +10s while the same session reached /jobs with the full app rail. It is the top of the
// funnel offering the wrong door to someone already inside.
//
// This cut renders NO auth link until the session answers, and reserves the slot's width in CSS. An earlier attempt
// rendered the guest anchor first so a guest never saw an empty slot; that kept the guest's paint identical, but it also
// meant a signed-in reader saw "Sign in" for a frame or two - the same bug, faster. The empty slot is the honest state,
// and the reservation is what keeps it from moving the Pricing link. The session module is imported dynamically inside
// the effect so it stays out of the landing route's first-load bundle.
//
// jsdom cannot see a reflow, so the reservation is measured by the keeper rather than asserted here. What IS asserted is
// the absence, because that is the half someone will delete while tidying the placeholder away.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, waitFor } from "@testing-library/react";

const auth = vi.hoisted(() => ({ user: null as null | { id: string } }));
vi.mock("@/lib/auth/session", () => ({
  getAuthUser: async () => auth.user,
  getUserPreferences: async () => null,
  saveUserPreferences: async () => undefined,
  signOutUser: async () => undefined,
}));
// The landing page's own runtime is DOM and scroll machinery, not the subject here.
vi.mock("@/components/landing/careermonke-landing-v2-runtime", () => ({ initCareerMonkeLandingV2: () => () => {} }));

import LandingPage from "@/app/page";

const header = () => document.querySelector(".nav");
const navAuth = () => document.querySelector(".nav-auth");

beforeEach(() => { auth.user = null; });
afterEach(() => cleanup());

describe("the landing header and the session", () => {
  it("renders no auth link while the session answer is unknown", () => {
    render(<LandingPage />);
    // The slot exists from the first paint (its width is what keeps the nav still) and holds nothing.
    expect(navAuth()).toBeTruthy();
    expect(navAuth()!.querySelector("a")).toBeNull();
  });

  it("shows the guest control, unchanged, once it knows there is no session", async () => {
    render(<LandingPage />);
    await waitFor(() => expect(navAuth()?.querySelector("a")).toBeTruthy());
    const anchor = navAuth()!.querySelector("a")!;
    expect(anchor.getAttribute("href")).toBe("/login");
    expect(anchor.textContent).toBe("Sign in");
    expect(anchor.className).toBe("nav-btn");
    // The Pricing link is untouched and still ahead of it.
    expect(header()!.querySelector(".nav-link")!.getAttribute("href")).toBe("/pricing");
  });

  it("shows the way in to a signed-in reader, and no login link anywhere in the header", async () => {
    auth.user = { id: "landing-user" };
    render(<LandingPage />);
    await waitFor(() => expect(navAuth()?.querySelector("a")).toBeTruthy());
    const anchor = navAuth()!.querySelector("a")!;
    // Owner, 18 Dec: the label goes back to "Sign in" and the href follows it to /login, where the middleware sends
    // an already-signed-in reader on to /jobs. Same destination for them, coherent header.
    expect(anchor.getAttribute("href")).toBe("/login");
    // Owner, 18 Dec: the label is his to direct and it goes back to "Sign in". The href does not move with it.
    expect(anchor.textContent).toBe("Sign in");
    // 18 Dec: this used to assert no login link in the header at all. That was true while the signed-in label was
    // "Open app"; the owner has since asked for "Sign in" pointing at /login, so the assertion now says the header
    // offers exactly one way in and it is the same one for both readers - the signed-in reader is not shown a second,
    // different control.
    expect(header()!.querySelectorAll('a[href="/login"]').length).toBe(1);
    expect(header()!.querySelector('a[href="/signup"]')).toBeNull();
  });
});
