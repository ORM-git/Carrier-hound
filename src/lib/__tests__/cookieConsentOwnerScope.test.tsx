// @vitest-environment jsdom
/**
 * Consent belongs to the account that gave it (owner, 29 Dec 2026: a signed-up user who deletes their account and
 * signs up again must see the banner again).
 *
 * Supabase issues a new auth uuid for a new account, so the record the deleted account left behind is foreign to the
 * new one. Two paths could quietly fail that, and each has its own cell here rather than riding on the other:
 *
 *   1. a record whose owner is a different account;
 *   2. a record with NO owner, accepted while signed out - the one a signed-in reader could inherit silently.
 *
 * The third case is the control: the same reader, the same record, the owner matching, must still count.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createElement, act } from "react";
import { createRoot, type Root } from "react-dom/client";
import { readCookieConsent } from "../analytics/cookieConsent";
import { COOKIE_CONSENT_KEY } from "@/components/CookieNotice";

vi.mock("next/navigation", () => ({ usePathname: () => "/jobs" }));

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** A Supabase-shaped session cookie carrying one user id, which is all the reader looks at. */
function signInAs(userId: string): void {
  const payload = JSON.stringify({ user: { id: userId } });
  const b64 = Buffer.from(payload, "utf8").toString("base64url");
  document.cookie = `sb-testproj-auth-token=base64-${b64}; path=/`;
}

function signOut(): void {
  document.cookie = "sb-testproj-auth-token=; path=/; max-age=0";
}

function storeRecord(record: unknown): void {
  window.localStorage.setItem(COOKIE_CONSENT_KEY, JSON.stringify(record));
}

beforeEach(() => {
  window.localStorage.clear();
  signOut();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe("consent is scoped to the account that gave it", () => {
  it("a record accepted by another account does not count for the account now signed in", () => {
    // Account A accepted, then the reader deleted it and signed up again: new uuid, same browser.
    storeRecord({ v: 1, data: true, owner: "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa" });
    signInAs("bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb");

    expect(readCookieConsent()).toBe(false);
  });

  it("a record accepted while signed out counts for the account that signs in, and is bound to it", () => {
    // An ownerless record is this browser's consent, not another account's: the visitor who accepted before
    // signing in must not be asked again. It is adopted, so the next load takes the ordinary owner path.
    storeRecord({ v: 1, data: true });
    signInAs("cccccccc-3333-4333-8333-cccccccccccc");

    expect(readCookieConsent()).toBe(true);
    expect(JSON.parse(window.localStorage.getItem(COOKIE_CONSENT_KEY) as string).owner).toBe(
      "cccccccc-3333-4333-8333-cccccccccccc"
    );
  });

  it("the same account's own record still counts, which is what makes the other two meaningful", () => {
    storeRecord({ v: 1, data: true, owner: "dddddddd-4444-4444-8444-dddddddddddd" });
    signInAs("dddddddd-4444-4444-8444-dddddddddddd");

    expect(readCookieConsent()).toBe(true);
  });

  it("a signed-out visitor keeps the browser-wide record", () => {
    storeRecord({ v: 1, data: true, owner: "eeeeeeee-5555-4555-8555-eeeeeeeeeeee" });

    expect(readCookieConsent()).toBe(true);
  });
});

describe("the notice itself, for the account that replaced a deleted one", () => {
  let root: Root | null = null;
  let host: HTMLDivElement | null = null;

  async function renderNotice() {
    const { default: CookieNotice } = await import("@/components/CookieNotice");
    host = document.createElement("div");
    document.body.appendChild(host);
    root = createRoot(host);
    await act(async () => {
      root!.render(createElement(CookieNotice));
    });
  }

  afterEach(async () => {
    if (root) await act(async () => root!.unmount());
    host?.remove();
    root = null;
    host = null;
  });

  it("shows the banner to a new account holding the deleted account's record, and drops that record", async () => {
    storeRecord({ v: 1, data: true, owner: "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa" });
    signInAs("bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb");

    await renderNotice();

    const notice = document.querySelector('[aria-label="Cookie and privacy notice"]');
    expect(notice, "the banner must be visible for the new account").toBeTruthy();
    // The stale record is cleared rather than left to be re-read: nothing of the deleted account's acceptance
    // survives for the next account that signs in on this browser.
    expect(window.localStorage.getItem(COOKIE_CONSENT_KEY)).toBeNull();
  });

  it("does not show the banner to the account that accepted", async () => {
    storeRecord({ v: 1, data: true, owner: "dddddddd-4444-4444-8444-dddddddddddd" });
    signInAs("dddddddd-4444-4444-8444-dddddddddddd");

    await renderNotice();

    expect(document.querySelector('[aria-label="Cookie and privacy notice"]')).toBeNull();
  });
});
