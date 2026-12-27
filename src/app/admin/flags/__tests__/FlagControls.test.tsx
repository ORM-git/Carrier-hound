// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

vi.mock("../../adminAuthHeaders", () => ({ adminAuthHeaders: async () => ({ Authorization: "Bearer test-token" }) }));
(globalThis as any).React = React;
import FlagControls from "../FlagControls";

const payload = {
  ok: true,
  source: "environment",
  tableReady: true,
  editable: [
    { flag: "PLATFORM_JOBS_API_PAUSED", label: "Public jobs API paused", kind: "kill", description: "Job search answers 503." },
    { flag: "PLATFORM_SIGNUPS_PAUSED", label: "New signups paused", kind: "kill", description: "Signup answers 503." },
  ],
  overrides: [{ flag: "PLATFORM_SIGNUPS_PAUSED", enabled: true, reason: "incident", updated_at: null }],
  flags: [
    { flag: "PLATFORM_JOBS_API_PAUSED", enabled: false, effective: false, runtime: true },
    { flag: "PLATFORM_SIGNUPS_PAUSED", enabled: false, effective: true, runtime: true },
  ],
};

describe("admin flag switch controls", () => {
  beforeEach(() => { vi.restoreAllMocks(); });
  afterEach(() => { cleanup(); });

  it("shows the environment value, the override and the effective state", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(payload), { status: 200 })));
    render(<FlagControls />);
    await waitFor(() => expect(screen.getByText("Public jobs API paused")).toBeTruthy());
    expect(screen.getByText("New signups paused")).toBeTruthy();
    expect(screen.getByText("env: false | override: none")).toBeTruthy();
    expect(screen.getByText("env: false | override: true")).toBeTruthy();
    expect(screen.getByText("Set with: incident")).toBeTruthy();
    expect(screen.getAllByRole("button", { name: "Switch on" })).toHaveLength(2);
  });

  it("sends the switch and the typed reason, then reports what happened", async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) =>
      init?.method === "PUT"
        ? new Response(JSON.stringify({ ok: true, note: "Takes effect within 30 seconds on each server instance." }), { status: 200 })
        : new Response(JSON.stringify(payload), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<FlagControls />);
    await waitFor(() => expect(screen.getByText("Public jobs API paused")).toBeTruthy());
    fireEvent.change(screen.getByLabelText("Reason for Public jobs API paused"), { target: { value: "supabase incident" } });
    fireEvent.click(screen.getAllByRole("button", { name: "Switch on" })[0]);
    await waitFor(() => expect(screen.getByText(/Saved PLATFORM_JOBS_API_PAUSED/)).toBeTruthy());
    const put = fetchMock.mock.calls.find((c: any) => c[1]?.method === "PUT") as any;
    expect(JSON.parse(put[1].body)).toEqual({ flag: "PLATFORM_JOBS_API_PAUSED", value: true, reason: "supabase incident" });
    expect(put[1].headers.Authorization).toBe("Bearer test-token");
  });

  it("shows the server error instead of a success", async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) =>
      init?.method === "PUT"
        ? new Response(JSON.stringify({ error: "Audit log unavailable; change refused" }), { status: 503 })
        : new Response(JSON.stringify(payload), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<FlagControls />);
    await waitFor(() => expect(screen.getByText("New signups paused")).toBeTruthy());
    fireEvent.click(screen.getAllByRole("button", { name: "Switch off" })[0]);
    await waitFor(() => expect(screen.getByText("Audit log unavailable; change refused")).toBeTruthy());
  });

  it("locks a switch the environment has already turned on", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      ...payload,
      overrides: [],
      flags: [
        { flag: "PLATFORM_JOBS_API_PAUSED", enabled: true, effective: true, runtime: true },
        { flag: "PLATFORM_SIGNUPS_PAUSED", enabled: false, effective: false, runtime: true },
      ],
    }), { status: 200 })));
    render(<FlagControls />);
    await waitFor(() => expect(screen.getByText(/A row cannot cancel it/)).toBeTruthy());
    const on = screen.getAllByRole("button", { name: "Switch on" })[0] as HTMLButtonElement;
    const off = screen.getAllByRole("button", { name: "Switch off" })[0] as HTMLButtonElement;
    expect(on.disabled).toBe(true);
    expect(off.disabled).toBe(true);
    expect((screen.getAllByRole("button", { name: "Switch on" })[1] as HTMLButtonElement).disabled).toBe(false);
  });

  it("shows ON from the API's effective value even when a stale row says false", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({
      ...payload,
      overrides: [{ flag: "PLATFORM_JOBS_API_PAUSED", enabled: false, reason: "old row", updated_at: null }],
      flags: [
        { flag: "PLATFORM_JOBS_API_PAUSED", enabled: true, effective: true, runtime: true },
        { flag: "PLATFORM_SIGNUPS_PAUSED", enabled: false, effective: false, runtime: true },
      ],
    }), { status: 200 })));
    render(<FlagControls />);
    await waitFor(() => expect(screen.getByText(/A row cannot cancel it/)).toBeTruthy());
    expect(screen.getByText("ON")).toBeTruthy();
    expect(screen.queryByText("off")).toBeTruthy(); // the second switch
    expect(screen.getAllByText("off")).toHaveLength(1);
  });

  it("says so when the table is not applied", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ ...payload, tableReady: false, overrides: [] }), { status: 200 })));
    render(<FlagControls />);
    await waitFor(() => expect(screen.getByText(/admin_flag_overrides table is not applied yet/)).toBeTruthy());
  });
});
