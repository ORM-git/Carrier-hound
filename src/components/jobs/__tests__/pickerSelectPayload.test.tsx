// @vitest-environment jsdom
// Does the tree hand the picker's onSelect the category and section it clicked? Isolated from the page, so a failure
// here is the picker and a pass here moves the question to the page's draft.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import JobFunctionPicker from "../JobFunctionPicker";

const TREE = { ok: true, categories: [{ category: "Healthcare", jobs: 65000, sections: [{ section: "Clinical & Regulatory", jobs: 63241, pills: [{ pill: "Clinical Research Associate", jobs: 41 }] }] }] };

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async (input: any) => {
    const url = String(input?.url ?? input);
    if (url.includes("/api/jobs/job-functions")) return new Response(JSON.stringify(TREE), { status: 200, headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify({ degraded: false, categories: [{ id: "engineering", label: "Engineering & Software", count: 10 }] }), { status: 200, headers: { "content-type": "application/json" } });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("the tree's onSelect payload", () => {
  it("hands over the category and the section that were clicked", async () => {
    const onSelect = vi.fn();
    render(<JobFunctionPicker value="" onChange={() => {}} idPrefix="t" onSelect={onSelect} selection={{ category: "", section: "", pill: "" }} />);

    fireEvent.click(await screen.findByRole("button", { name: /^Expand Healthcare$/ }));
    const section = await screen.findByRole("button", { name: /^Clinical & Regulatory/ });
    fireEvent.click(section);

    await waitFor(() => expect(onSelect).toHaveBeenCalled());
    expect(onSelect.mock.calls[0][0]).toEqual({ category: "Healthcare", section: "Clinical & Regulatory", pill: null });
  });
});
