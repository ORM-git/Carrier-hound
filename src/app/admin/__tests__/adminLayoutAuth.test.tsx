// @vitest-environment jsdom
import React, { createElement, act } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { createRoot, type Root } from "react-dom/client";

// The admin layout is a Next.js client component with the automatic JSX runtime; vitest here
// transforms without it, so expose React the way the classic runtime expects.
(globalThis as { React?: typeof React }).React = React;
(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

// The admin shell asks the server for its verdict. This file pins the two things that decide
// whether a real admin gets in: the request must carry the live session's Bearer token (the
// cookie copy can be stale and answers 403), and a non-admin answer must bounce to "/".
const mockGetSession = vi.fn();
const mockRouter = vi.hoisted(() => ({ replace: vi.fn() }));
vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ auth: { getSession: mockGetSession } }),
}));
// A stable router object: a fresh one per call would re-run the layout's effect and double the fetch.
vi.mock("next/navigation", () => ({ useRouter: () => mockRouter }));
vi.mock("../AdminNav", () => ({ default: () => null }));

import AdminLayout from "../layout";

const ADMIN_EMAIL = "xbsuryakant@gmail.com";

describe("admin shell authorization", () => {
  let root: Root | null = null;
  let container: HTMLElement;
  const replace = mockRouter.replace;

  beforeEach(() => {
    mockGetSession.mockReset();
    replace.mockReset();
    vi.stubGlobal("location", { ...window.location, replace });
    container = document.createElement("div");
    document.body.appendChild(container);
  });

  afterEach(() => {
    act(() => root?.unmount());
    root = null;
    container.remove();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const render = async () => {
    root = createRoot(container);
    await act(async () => {
      root!.render(createElement(AdminLayout, null, createElement("div", null, "panel")));
      await Promise.resolve();
    });
    await act(async () => {
      await Promise.resolve();
    });
  };

  it("sends the live session's Bearer token to /api/admin/me", async () => {
    mockGetSession.mockResolvedValue({ data: { session: { access_token: "live-token-123" } } });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ isAdmin: true, email: ADMIN_EMAIL }) });
    vi.stubGlobal("fetch", fetchMock);

    await render();

    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [url, init] = fetchMock.mock.calls[0];
    expect(url).toBe("/api/admin/me");
    expect((init as RequestInit).headers).toMatchObject({ Authorization: "Bearer live-token-123" });
    expect(replace).not.toHaveBeenCalled();
    expect(container.textContent).toContain("panel");
  });

  it("still asks, cookie-only, when there is no session to take a token from", async () => {
    mockGetSession.mockResolvedValue({ data: { session: null } });
    const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({ isAdmin: true, email: ADMIN_EMAIL }) });
    vi.stubGlobal("fetch", fetchMock);

    await render();

    const [, init] = fetchMock.mock.calls[0];
    expect((init as RequestInit).headers).toEqual({});
    expect((init as RequestInit).credentials).toBe("same-origin");
  });

  it("bounces to / when the server says the caller is not an admin", async () => {
    mockGetSession.mockResolvedValue({ data: { session: { access_token: "live-token-123" } } });
    vi.stubGlobal(
      "fetch",
      vi.fn().mockResolvedValue({ ok: false, status: 403, json: async () => ({ error: "Forbidden: Admin access only." }) })
    );

    await render();

    expect(replace).toHaveBeenCalledWith("/");
  });

  it("bounces to / when the request itself fails", async () => {
    mockGetSession.mockResolvedValue({ data: { session: { access_token: "live-token-123" } } });
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("network down")));

    await render();

    expect(replace).toHaveBeenCalledWith("/");
  });
});
