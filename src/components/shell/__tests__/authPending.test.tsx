import { readFileSync } from "fs";
import React from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/jobs", useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/auth/session", () => ({ signOutUser: vi.fn() }));

import AppTopBar from "../AppTopBar";

describe("header while the session is loading", () => {
  it("never renders the guest controls while auth is pending", () => {
    const html = renderToStaticMarkup(<AppTopBar pageLabel="JOBS" user={null} authPending />);
    expect(html).not.toContain("Log in");
    expect(html).not.toContain("Get started");
    expect(html).toContain("app-top-bar-auth-pending");
    expect(html).toContain("drawer-auth-pending");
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

  it("jobs page gates the header and tab badges on accessContextReady", () => {
    const page = readFileSync("src/app/jobs/page.tsx", "utf8");
    expect(page).toContain("authPending={!accessContextReady}");
    expect(page).toContain("count: accessContextReady ? savedCount : undefined");
    expect(page).toContain("count: accessContextReady ? appliedCount : undefined");
  });
});
