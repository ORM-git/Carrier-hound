// @vitest-environment jsdom
/**
 * Row 42 of the open-issues doc: the admin users list says "No users matching criteria." when the list
 * request fails, while its own toast says the load failed. An admin could read that as "this account does
 * not exist" and act on it.
 */
import React from "react";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";

// tsconfig keeps "jsx": "preserve" for Next's automatic runtime, so Vitest's esbuild compiles this tree to
// React.createElement calls. The page module has no React import of its own; give it one.
(globalThis as { React?: typeof React }).React = React;

import AdminUsersPage from "../page";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

describe("admin users list when the read fails", () => {
  it("does not claim there are no matching users", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(new Error("network down"))));

    render(<AdminUsersPage />);

    await waitFor(() => expect(screen.getByText("Retry")).toBeInTheDocument());

    // The empty-table copy must not stand in for a failed read.
    expect(screen.queryByText("No users matching criteria.")).toBeNull();
    // The error is visible in the table itself, not only in the toast.
    expect(screen.getAllByText(/Failed to load users list/i).length).toBeGreaterThan(0);
  });

  it("does not claim there are no matching users when the API answers 500", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ error: "boom" }), { status: 500 }))
    );

    render(<AdminUsersPage />);

    await waitFor(() => expect(screen.getByText("Retry")).toBeInTheDocument());
    expect(screen.queryByText("No users matching criteria.")).toBeNull();
  });

  it("still says it when a successful read genuinely matches nobody", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => new Response(JSON.stringify({ ok: true, users: [] }), { status: 200 }))
    );

    render(<AdminUsersPage />);

    await waitFor(() =>
      expect(screen.getByText("No users matching criteria.")).toBeInTheDocument()
    );
    expect(screen.queryByText("Retry")).toBeNull();
  });
});
