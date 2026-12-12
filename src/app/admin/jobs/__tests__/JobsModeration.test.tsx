// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup, within } from "@testing-library/react";

vi.mock("../../adminAuthHeaders", () => ({ adminAuthHeaders: async () => ({ Authorization: "Bearer test-token" }) }));
(globalThis as any).React = React;
import JobsModeration from "../JobsModeration";

const rows = [
  { id: "job-1", title: "Senior Engineer", company: "Acme", status: "active", is_active: true, location: "Remote", last_seen_at: "2026-12-11T04:00:00Z" },
  { id: "job-2", title: "Scam Listing", company: "Bad Co", status: "hidden", is_active: false, location: "Nowhere", last_seen_at: "2026-12-11T03:00:00Z" },
  { id: "job-3", title: "Old Role", company: "Old Co", status: "expired", is_active: false, location: "Pune", last_seen_at: "2026-12-10T03:00:00Z" },
];

function mockFetch(postResult: { ok: boolean; body: any }) {
  return vi.fn(async (_url: string, init?: RequestInit) =>
    init?.method === "POST"
      ? new Response(JSON.stringify(postResult.body), { status: postResult.ok ? 200 : 503 })
      : new Response(JSON.stringify({ ok: true, rows, limit: 50 }), { status: 200 }));
}

const rowFor = (title: string) => screen.getByText(title).closest("tr") as HTMLElement;

describe("admin jobs moderation table", () => {
  beforeEach(() => { vi.restoreAllMocks(); });
  afterEach(() => { cleanup(); });

  it("offers hide on a live job, unhide on a hidden one, and neither on an expired one", async () => {
    vi.stubGlobal("fetch", mockFetch({ ok: true, body: {} }));
    render(<JobsModeration query="" />);
    await waitFor(() => expect(screen.getByText("Senior Engineer")).toBeTruthy());
    expect(within(rowFor("Senior Engineer")).getByRole("button", { name: "Hide" })).toBeTruthy();
    expect(within(rowFor("Scam Listing")).getByRole("button", { name: "Unhide" })).toBeTruthy();
    const expiredButton = within(rowFor("Old Role")).getByRole("button", { name: "Hide" }) as HTMLButtonElement;
    expect(expiredButton.disabled).toBe(true);
  });

  it("requires a typed reason before it will send a hide, then reports and reloads", async () => {
    const fetchMock = mockFetch({ ok: true, body: { ok: true, status: "hidden", isActive: false } });
    vi.stubGlobal("fetch", fetchMock);
    render(<JobsModeration query="" />);
    await waitFor(() => expect(screen.getByText("Senior Engineer")).toBeTruthy());

    fireEvent.click(within(rowFor("Senior Engineer")).getByRole("button", { name: "Hide" }));
    const confirm = screen.getByRole("button", { name: "Confirm hide" }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);

    fireEvent.change(screen.getByLabelText("Reason for hiding Senior Engineer"), { target: { value: "scam listing" } });
    expect(confirm.disabled).toBe(false);
    fireEvent.click(confirm);

    await waitFor(() => expect(screen.getByText("Hidden Senior Engineer")).toBeTruthy());
    const post = fetchMock.mock.calls.find((c: any) => c[1]?.method === "POST") as any;
    expect(JSON.parse(post[1].body)).toEqual({ jobId: "job-1", action: "hide", reason: "scam listing" });
    expect(post[1].headers.Authorization).toBe("Bearer test-token");
    const gets = fetchMock.mock.calls.filter((c: any) => !c[1]?.method);
    expect(gets.length).toBe(2);
  });

  it("shows the server's refusal instead of a success", async () => {
    const fetchMock = mockFetch({ ok: false, body: { error: "Audit log unavailable; nothing changed" } });
    vi.stubGlobal("fetch", fetchMock);
    render(<JobsModeration query="" />);
    await waitFor(() => expect(screen.getByText("Senior Engineer")).toBeTruthy());

    fireEvent.click(within(rowFor("Scam Listing")).getByRole("button", { name: "Unhide" }));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Audit log unavailable"));
    expect(screen.queryByText(/^Hidden /)).toBeNull();
    expect(screen.queryByText(/^Restored /)).toBeNull();
  });
});
