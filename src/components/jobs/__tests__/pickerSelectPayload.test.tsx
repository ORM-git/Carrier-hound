// @vitest-environment jsdom
// Does the picker hand `onSelect` the pick the reader made? Isolated from the page, so a failure here is the picker
// and a pass here moves the question to the page's draft.
//
// 24 Dec 2026: the sheet's job-function control became the two-pane flyout, where the pill is the only selectable
// unit and the pick list is the payload (category and section are no longer selectable, so a pick carries pills only).
// This cell follows that contract instead of the old category-and-section one.
import React from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import JobFunctionPicker from "../JobFunctionPicker";

const TREE = { ok: true, categories: [{ category: "Healthcare", jobs: 65000, sections: [{ section: "Clinical & Regulatory", jobs: 63241, pills: [{ pill: "Clinical Research Associate", jobs: 41 }] }] }] };

beforeEach(() => {
  vi.stubGlobal("fetch", vi.fn(async (input: any) => {
    const url = String(input?.url ?? input);
    if (url.includes("/api/jobs/job-functions/count")) return new Response(JSON.stringify({ ok: true, count: 41 }), { status: 200, headers: { "content-type": "application/json" } });
    if (url.includes("/api/jobs/job-functions")) return new Response(JSON.stringify(TREE), { status: 200, headers: { "content-type": "application/json" } });
    return new Response(JSON.stringify({ degraded: false, categories: [{ id: "engineering", label: "Engineering & Software", count: 10 }] }), { status: 200, headers: { "content-type": "application/json" } });
  }));
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("the flyout's onSelect payload", () => {
  it("hands over the pill that was picked, and nothing else", async () => {
    const onSelect = vi.fn();
    render(<JobFunctionPicker value="" onChange={() => {}} idPrefix="t" surface="sheet" onSelect={onSelect} selection={{ category: "", section: "", pill: "" }} />);

    fireEvent.click(await screen.findByTestId("t-field-trigger"));
    fireEvent.click(await screen.findByRole("button", { name: "Clinical Research Associate" }));
    fireEvent.click(screen.getByTestId("t-confirm"));

    await waitFor(() => expect(onSelect).toHaveBeenCalled());
    expect(onSelect.mock.calls[0][0]).toEqual({ category: "", section: "", pill: "Clinical Research Associate" });
  });
});
