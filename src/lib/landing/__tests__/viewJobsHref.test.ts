// @vitest-environment jsdom
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, renderHook, waitFor } from "@testing-library/react";
import {
  VIEW_JOBS_AUTH_HREF,
  VIEW_JOBS_GUEST_HREF,
  VIEW_JOBS_SIGNUP_HREF,
  viewJobsHrefFor,
} from "../viewJobsHref";
import { hasSessionCookie, useViewJobsHref } from "../useViewJobsHref";
import { readFileSync } from "node:fs";
import { join } from "node:path";

describe("View Jobs CTA", () => {
  // Owner, 19 Dec 2026: "view job ke baad sign up ke baad catagory choose then view demo me 5 then payment then
  // onboarding" - the account comes first, so a guest goes to sign-up. Equally binding, from 16 Dec: a reader who
  // already has an account sees exactly what they see today, which is the sign-up destination with /jobs behind it.
  it("sends a guest to sign-up with the demo's entry behind it, and a reader with a session to today's destination", () => {
    expect(viewJobsHrefFor(false)).toBe(VIEW_JOBS_GUEST_HREF);
    expect(viewJobsHrefFor(true)).toBe(VIEW_JOBS_SIGNUP_HREF);
    expect(VIEW_JOBS_GUEST_HREF).toBe("/signup?next=%2Fdemo%3Fdemo%3D1");
    expect(VIEW_JOBS_SIGNUP_HREF).toBe("/signup?next=%2Fjobs");
    // Both are the sign-up form; only the destination behind it differs.
    expect(new URL(VIEW_JOBS_GUEST_HREF, "https://x.test").pathname).toBe("/signup");
  });

  it("renders today's destination before it can ask, so a session never sees the guest's link", () => {
    // The first paint happens before any cookie can be read. Whichever value sits there is shown to everyone for that
    // instant, so it has to be the signed-in one: a guest briefly seeing sign-up is today's behaviour, and since 19 Dec
    // both values are sign-up, so the only thing that could be wrong for that instant is the `next` behind it.
    expect(VIEW_JOBS_AUTH_HREF).toBe(VIEW_JOBS_SIGNUP_HREF);
    expect(VIEW_JOBS_AUTH_HREF).not.toBe(VIEW_JOBS_GUEST_HREF);
  });

  it("reads a session from the auth cookie, and a missing or empty cookie as a guest", () => {
    expect(hasSessionCookie("sb-szakevhxhwpeskidvtfs-auth-token=base64-eyJhY2Nlc3NfdG9rZW4iOiJ4In0")).toBe(true);
    // Chunked cookies: @supabase/ssr splits a large session across .0, .1 and so on.
    expect(hasSessionCookie("other=1; sb-szakevhxhwpeskidvtfs-auth-token.0=abc; sb-szakevhxhwpeskidvtfs-auth-token.1=def")).toBe(true);
    expect(hasSessionCookie("")).toBe(false);
    expect(hasSessionCookie("sb-other=1; theme=dark")).toBe(false);
  });

  it("hands a guest the sign-up link with the demo behind it, and a signed-in reader today's link", async () => {
    afterEach(() => cleanup());

    // A guest: no auth cookie. The first render is today's destination, and the effect swaps it to the guest's -
    // which is the sign-up form carrying the demo's entry.
    document.cookie = "theme=dark";
    const guest = renderHook(() => useViewJobsHref(VIEW_JOBS_AUTH_HREF));
    await waitFor(() => expect(guest.result.current).toBe(VIEW_JOBS_GUEST_HREF));

    // A reader with a session: the value never moves off today's destination.
    document.cookie = "sb-szakevhxhwpeskidvtfs-auth-token=base64-eyJhY2Nlc3NfdG9rZW4iOiJ4In0";
    const signedIn = renderHook(() => useViewJobsHref(VIEW_JOBS_AUTH_HREF));
    await new Promise((resolve) => setTimeout(resolve, 10));
    expect(signedIn.result.current).toBe(VIEW_JOBS_SIGNUP_HREF);
  });

  it("is used by the landing's View Jobs CTAs, keeps the constant the owner's guards assert, and no bare /jobs link remains", () => {
    const page = readFileSync(join(process.cwd(), "src/app/page.tsx"), "utf8");
    const globe = readFileSync(join(process.cwd(), "src/components/LandingGlobeFeatureSection.tsx"), "utf8");
    // The session-aware hook, not a bare constant: a constant cannot tell a guest from a reader with an account.
    expect(page).toContain("useViewJobsHref(VIEW_JOBS_AUTH_HREF)");
    expect(page.match(/href=\{viewJobsHref\}/g)?.length).toBeGreaterThanOrEqual(5);
    // The constant is still named in the page exactly once, as the hook's signed-in value: the owner's landing guards
    // (scripts/test-landing-top-artifact.ts, scripts/test-landing-feature-cta.ts) assert that literal, and that guard
    // is his rule that the landing is his HTML exactly. Loosening the guard to accept a hook would weaken his check.
    expect(page.match(/VIEW_JOBS_AUTH_HREF/g)?.length).toBe(3); // import, the hook argument, and the wiring comment
    expect(globe).toContain("useViewJobsHref(VIEW_JOBS_AUTH_HREF)");
    expect(globe).toContain("href={viewJobsHref}");
    expect(page).not.toMatch(/href="\/jobs"[^>]*>\s*View Jobs/);
  });
});
