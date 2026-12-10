import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/jobs", useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/auth/session", () => ({ signOutUser: vi.fn() }));

import AppTopBar, { hasSupabaseAuthCookie } from "../AppTopBar";

describe("header while the session is loading", () => {
  it("renders the guest controls for a visitor with no auth cookie, even while pending", () => {
    // The server render cannot see a cookie, so a visitor who has none is a guest from the first byte.
    const html = renderToStaticMarkup(<AppTopBar pageLabel="JOBS" user={null} authPending />);
    expect(html).toContain("Log in");
    expect(html).toContain("Get started");
    expect(html).not.toContain("app-top-bar-auth-pending");
  });

  it("still shows the guest controls once auth has settled with no user", () => {
    const html = renderToStaticMarkup(<AppTopBar pageLabel="JOBS" user={null} />);
    expect(html).toContain("Log in");
    expect(html).toContain("Get started");
  });

  it("shows the account state for a signed-in user, pending or not", () => {
    const user = { id: "u1", email: "a@b.co", user_metadata: {} } as any;
    for (const authPending of [true, false]) {
      const html = renderToStaticMarkup(<AppTopBar pageLabel="JOBS" user={user} authPending={authPending} />);
      expect(html).not.toContain("Get started");
      expect(html).toContain("User avatar menu");
    }
  });

  it("hides the tab badge until the session is known, then shows the real count", () => {
    const tabs = (count?: number) => [{ id: "saved", label: "Saved", count, active: false, onClick: () => {} }];
    const pending = renderToStaticMarkup(
      <AppTopBar pageLabel="JOBS" user={null} authPending mobileTabs={tabs(undefined)} />
    );
    expect(pending).toContain("Saved");
    expect(pending).not.toContain(">0</span>");

    const settled = renderToStaticMarkup(<AppTopBar pageLabel="JOBS" user={null} mobileTabs={tabs(3)} />);
    expect(settled).toContain(">3</span>");
  });

  it("reads a guest from the absence of the auth cookie", () => {
    expect(hasSupabaseAuthCookie("")).toBe(false);
    expect(hasSupabaseAuthCookie("theme=dark; consent=1")).toBe(false);
    expect(hasSupabaseAuthCookie("sb-abcdefghijklmnop-auth-token=base64-eyJhbGci")).toBe(true);
    expect(hasSupabaseAuthCookie("theme=dark; sb-abcdefghijklmnop-auth-token.0=chunk")).toBe(true);
  });
});
