// @vitest-environment jsdom
/**
 * Row 25 of the open-issues doc: the admin overview reports zeros and "No activity recorded." when the
 * stats read fails. A failed read leaves `stats` null, and the render path treated null as "nothing to
 * show", so the page claimed 0 users and no activity instead of saying it could not load.
 */
import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";

// tsconfig keeps "jsx": "preserve" for Next's automatic runtime, so Vitest's esbuild compiles this tree to
// React.createElement calls. The page module has no React import of its own; give it one.
(globalThis as { React?: typeof React }).React = React;
import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("@/components/admin/EarlyAccessRequestsSection", () => ({
  default: () => <div data-testid="early-access" />,
}));

vi.mock("next/link", () => ({
  default: ({ children }: { children: React.ReactNode }) => <span>{children}</span>,
}));

import AdminDashboardPage from "../page";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("admin overview when the stats read fails", () => {
  it("does not claim zero users or an empty activity list", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "boom" }), { status: 500 }))
    );

    render(<AdminDashboardPage />);

    await waitFor(() =>
      expect(screen.getByText(/Failed to load analytics/i)).toBeInTheDocument()
    );

    // The two empty-state lines must not stand in for a failed read.
    expect(screen.queryByText("No activity recorded.")).toBeNull();
    expect(screen.queryByText("No users found.")).toBeNull();

    // Four stat cards must read as unavailable, never as 0.
    expect(screen.queryByText("0")).toBeNull();
    expect(screen.getAllByText("Unavailable")).toHaveLength(4);
  });

  it("still renders real numbers when the read succeeds", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              ok: true,
              stats: {
                totalViews: 1234,
                uniqueVisitors: 56,
                totalUsers: 789,
                totalProUsers: 12,
                dailyViews: [{ date: "2026-12-10", views: 5 }],
                recentSignups: [],
              },
            }),
            { status: 200 }
          )
      )
    );

    render(<AdminDashboardPage />);

    await waitFor(() => expect(screen.getByText("1,234")).toBeInTheDocument());
    expect(screen.queryByText("Unavailable")).toBeNull();
    // An empty list on a successful read is a real empty list.
    expect(screen.getByText("No users found.")).toBeInTheDocument();
  });

  it("keeps the real empty activity copy for a successful read with no activity", async () => {
    // A successful read that genuinely has no rows must still read as empty, not as unavailable.
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () =>
          new Response(
            JSON.stringify({
              ok: true,
              stats: {
                totalViews: 0,
                uniqueVisitors: 0,
                totalUsers: 0,
                totalProUsers: 0,
                dailyViews: [],
                recentSignups: [],
              },
            }),
            { status: 200 }
          )
      )
    );

    render(<AdminDashboardPage />);

    await waitFor(() =>
      expect(screen.getByText("No activity recorded.")).toBeInTheDocument()
    );
    expect(screen.getByText("No users found.")).toBeInTheDocument();
    expect(screen.queryByText("Unavailable")).toBeNull();
    expect(screen.queryByText(/stats request failed/i)).toBeNull();
  });
});
