// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import { render, screen, fireEvent, waitFor, cleanup } from "@testing-library/react";

vi.mock("../../../adminAuthHeaders", () => ({ adminAuthHeaders: async () => ({ Authorization: "Bearer test-token" }) }));
(globalThis as any).React = React; // the component relies on the automatic JSX runtime, vitest uses the classic one here
import UserActions from "../UserActions";

const ID = "11111111-1111-4111-8111-111111111111";

describe("UserActions export", () => {
  beforeEach(() => {
    (URL as any).createObjectURL = vi.fn(() => "blob:x");
    (URL as any).revokeObjectURL = vi.fn();
  });
  afterEach(() => { cleanup(); vi.restoreAllMocks(); });

  it("fetches the export with the Bearer header and downloads it", async () => {
    const fetchMock = vi.fn(async () => new Response("{}", { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    render(<UserActions userId={ID} email="a@b.co" />);
    fireEvent.click(screen.getByRole("button", { name: "Export data (JSON)" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Export downloaded."));
    const [url, init] = fetchMock.mock.calls[0] as any;
    expect(url).toBe(`/api/admin/users/export?userId=${ID}`);
    expect(init.headers.Authorization).toBe("Bearer test-token");
  });

  it("shows the server error and downloads nothing on a 403", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify({ error: "Forbidden: Admin access only." }), { status: 403 })));
    render(<UserActions userId={ID} email="a@b.co" />);
    fireEvent.click(screen.getByRole("button", { name: "Export data (JSON)" }));
    await waitFor(() => expect(screen.getByRole("status").textContent).toBe("Forbidden: Admin access only."));
    expect((URL as any).createObjectURL).not.toHaveBeenCalled();
  });
});
