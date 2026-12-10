// @vitest-environment jsdom
import React from "react";
import { render, screen, cleanup } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ usePathname: () => "/jobs", useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/auth/session", () => ({ signOutUser: vi.fn() }));

import AppTopBar from "../AppTopBar";

afterEach(() => {
  cleanup();
  document.cookie = "sb-test-auth-token=; expires=Thu, 01 Jan 1970 00:00:00 GMT";
});

describe("header in the browser while the session is loading", () => {
  it("holds a neutral placeholder for a visitor who might be signed in", () => {
    document.cookie = "sb-test-auth-token=base64-eyJhbGci";
    render(<AppTopBar pageLabel="JOBS" user={null} authPending />);
    expect(screen.queryByTestId("app-top-bar-auth-pending")).toBeTruthy();
    expect(document.body.textContent).not.toContain("Log in");
    expect(document.body.textContent).not.toContain("Get started");
  });

  it("shows the guest controls for a visitor with no cookie", () => {
    render(<AppTopBar pageLabel="JOBS" user={null} authPending />);
    expect(document.body.textContent).toContain("Log in");
    expect(document.body.textContent).toContain("Get started");
    expect(screen.queryByTestId("app-top-bar-auth-pending")).toBeNull();
  });
});
