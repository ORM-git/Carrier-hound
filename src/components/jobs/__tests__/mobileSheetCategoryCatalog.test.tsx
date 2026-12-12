// @vitest-environment jsdom
import React from "react";
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, screen, waitFor } from "@testing-library/react";
import MobileFilterSheet from "../MobileFilterSheet";

/**
 * The phone sheet's category select carried nine hand-kept options while the drawer, the popover and the phone panel
 * read the catalog. A reader on this sheet could not filter to devops, healthcare, logistics or legal at all, and five
 * labels read differently from the catalog's. It now renders the catalog's own options and labels.
 */

const filters = {
  query: "", location: "", category: "", countryCode: "", jobType: "", level: "", experience: "",
  workModel: "", datePosted: "", salaryMin: "", company: "",
} as any;

const CATALOG = [
  { id: "engineering", label: "Engineering & Software", count: 84915 },
  { id: "devops", label: "DevOps & Cloud", count: 21472 },
  { id: "healthcare", label: "Healthcare & Nursing", count: 50195 },
];

describe("the phone sheet's category select is the catalog", () => {
  const realFetch = global.fetch;
  beforeEach(() => {
    global.fetch = vi.fn(async () => new Response(JSON.stringify({ categories: CATALOG }), { status: 200, headers: { "content-type": "application/json" } })) as any;
  });
  afterEach(() => { global.fetch = realFetch; });

  it("offers the catalog's options with the catalog's labels, including the ones the hand-kept nine lacked", async () => {
    render(<MobileFilterSheet isOpen onClose={() => {}} filters={filters} onApply={() => {}} onResetAll={() => {}} activeCount={0} hiddenCount={0} />);
    const select = screen.getByLabelText("Select Job Category") as HTMLSelectElement;
    await waitFor(() => expect(select.options.length).toBe(CATALOG.length + 1));
    const values = Array.from(select.options).map((o) => o.value);
    expect(values).toEqual(["", "engineering", "devops", "healthcare"]);
    const labels = Array.from(select.options).map((o) => o.textContent);
    // The catalog's wording, not a second hand-written set.
    expect(labels).toContain("DevOps & Cloud");
    expect(labels).toContain("Healthcare & Nursing");
    // The labels the hand-kept list used are gone with it.
    expect(labels).not.toContain("Design & Creative");
    expect(labels).not.toContain("Operations & Support");
  });
});
