// @vitest-environment jsdom
import React from "react";
import { render, screen, fireEvent, cleanup } from "@testing-library/react";
import { afterEach, beforeEach, describe, it, expect, vi } from "vitest";
import PhoneVideoFilters from "../PhoneVideoFilters";
import type { JobFilterValues } from "../JobFilterBar";
const base: JobFilterValues = {
  location: "",
  category: "",
  level: "",
  jobType: "",
  workModel: "",
  datePosted: "",
  sort: "match",

  excludedTitles: [],
  includedCompanies: [],
  excludedCompanies: [],
};
beforeEach(() => {
  Element.prototype.scrollTo = vi.fn();
  window.matchMedia = vi.fn().mockReturnValue({ matches: true });
});
afterEach(cleanup);
function setup(filters = base) {
  const onApply = vi.fn(),
    onClose = vi.fn();
  return {
    ...render(<PhoneVideoFilters isOpen filters={filters} onApply={onApply} onClose={onClose} />),
    onApply,
    onClose,
  };
}
describe("Actual phone Jobs filter contract", () => {
  it("keeps checkbox edits local and emits existing browse tokens only on Update", () => {
    const { onApply } = setup();
    fireEvent.click(screen.getByRole("button", { name: /Basic Job Criteria/ }));
    fireEvent.click(screen.getByLabelText("Full-time"));
    fireEvent.click(screen.getByLabelText("Contract"));
    fireEvent.click(screen.getByLabelText("Remote"));
    fireEvent.click(screen.getByLabelText("Entry Level"));
    fireEvent.click(screen.getByLabelText("Past 3 days"));
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    expect(onApply).toHaveBeenCalledOnce();
    expect(onApply).toHaveBeenCalledWith({
      ...base,
      jobType: "full-time, contract",
      workModel: "remote",
      level: "entry",
      datePosted: "3d",
    });
  });
  it("discard close does not apply; reopening replaces draft with actual filters", () => {
    const { onApply, onClose, rerender } = setup();
    fireEvent.click(screen.getByRole("button", { name: /Basic Job Criteria/ }));
    fireEvent.click(screen.getByLabelText("Full-time"));
    fireEvent.click(screen.getByLabelText("Close filter settings"));
    expect(onApply).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalledOnce();
    rerender(
      <PhoneVideoFilters isOpen={false} filters={base} onApply={onApply} onClose={onClose} />
    );
    rerender(<PhoneVideoFilters isOpen filters={base} onApply={onApply} onClose={onClose} />);
    expect(screen.getByLabelText("Full-time")).not.toBeChecked();
  });
  it("touch device: opening a picker does not focus the search box (no keyboard, no iOS zoom)", () => {
    (window as any).matchMedia = (q: string) => ({ matches: q.includes("coarse"), media: q });
    try {
      const { container } = setup({ ...base, countryCode: "US" });
      fireEvent.click(screen.getByRole("button", { name: /Basic Job Criteria/ }));
      const buttons = container.querySelectorAll<HTMLButtonElement>(".cm-vf-group-body .cm-vf-add");
      fireEvent.click(buttons[0]);
      expect(screen.getByRole("searchbox")).toBeTruthy();
      expect(document.activeElement).not.toBe(screen.getByRole("searchbox"));
    } finally {
      delete (window as any).matchMedia;
    }
  });
  it("nested country search selection stays draft; Escape returns, second Escape closes", () => {
    const { onApply, onClose, container } = setup({ ...base, countryCode: "US" });
    fireEvent.click(screen.getByRole("button", { name: /Basic Job Criteria/ }));
    // Owner, 14 Dec: the job-category group now sits first on the sheet, so the country trigger is addressed by
    // its own key rather than by position.
    fireEvent.click(container.querySelector<HTMLButtonElement>('[data-picker-trigger="countryCode"]')!);
    fireEvent.change(screen.getByRole("searchbox"), { target: { value: "India" } });
    fireEvent.click(screen.getByRole("button", { name: "India" }));
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(screen.getByRole("dialog")).toHaveAccessibleName("Filter positions");
    expect(onClose).not.toHaveBeenCalled();
    expect(document.activeElement).toBe(container.querySelector('[data-picker-trigger="countryCode"]'));
    fireEvent.keyDown(screen.getByRole("dialog"), { key: "Escape" });
    expect(onClose).toHaveBeenCalledOnce();
  });
  it("Reset is local, clears stale unsupported experience and preserves sort", () => {
    const { onApply } = setup({
      ...base,
      company: "Acme",
      experience: "2-5",
      sort: "newest",
    });
    fireEvent.click(screen.getByRole("button", { name: "Reset filters" }));
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    expect(onApply).toHaveBeenCalledWith({
      ...base,
      countryCode: "",
      salaryMin: "",
      sourceType: "",
      company: "",
      experience: "",
      sort: "newest",
    });
  });
  it("one accordion only, unsupported dimensions are disclosures not interactive fake filters", () => {
    const { container } = setup();
    fireEvent.click(screen.getByRole("button", { name: /Basic Job Criteria/ }));
    fireEvent.click(screen.getByRole("button", { name: /Company Insights/ }));
    // Owner, 14 Dec: the sheet now carries a fourth group (Job category, first, the one a free reader keeps), so
    // the two untouched groups stay open while the two clicked ones close. Accordion intent is unchanged.
    expect(container.querySelectorAll("h3 button[aria-expanded=true]")).toHaveLength(2);
    expect(screen.queryByLabelText(/visa|sponsorship|radius|excluded titles/i)).toBeNull();
    expect(container.querySelector(".cm-vf-unavailable")?.textContent).toContain("Not available");
  });
});

describe("Owner-gated list filters (excludeTitle / includeCompany / excludeCompany)", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("flag off: no list controls; the sheet says they are off", () => {
    setup();
    expect(screen.queryByLabelText("Add Excluded title")).toBeNull();
    expect(screen.queryByLabelText("Add Exclude company")).toBeNull();
    expect(screen.getByText(/excluded titles \(off until enabled by the owner\)/)).toBeTruthy();
  });
  it("a guest is told to sign in for the saved-preference filters, not that the product cannot do it", () => {
    setup();
    // Owner, 12 Dec: the old copy said industry, skills, IC/manager, company stage and staffing were unavailable.
    // They are profile settings the server applies, so the honest sentence is that they need an account.
    expect(screen.getByText(/Sign in to set industry, skills and role type on your profile/)).toBeTruthy();
    expect(screen.getByText(/Sign in to set company stage and staffing agencies on your profile/)).toBeTruthy();
    expect(screen.queryByText(/Industry, skills and IC \/ manager role type/)).toBeNull();
    expect(screen.queryByText(/Visa sponsorship, clearance and citizenship restrictions/)).toBeNull();
    expect(screen.queryByText(/Compensation & Sponsorship/)).toBeNull();
  });
  it("a guest's Sign in link carries the destination the surface hands it", () => {
    // Row 157: on the demo the way to an account is the funnel's entry, so the surface that knows the reader is in the
    // demo passes it in rather than this sheet deciding for itself.
    render(
      <PhoneVideoFilters
        isOpen
        filters={base}
        onApply={vi.fn()}
        onClose={vi.fn()}
        signInHref="/signup?next=%2Fdemo%3Fdemo%3D1"
      />
    );
    const links = screen.getAllByRole("link", { name: "Sign in" });
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expect(link.getAttribute("href")).toBe("/signup?next=%2Fdemo%3Fdemo%3D1");
  });
  it("a signed-in reader is sent to their profile, never told to sign in", () => {
    // Main, live on his own phone (20 Dec 2026): the sheet said "Sign in to set ..." to a reader who was already signed
    // in. These groups are saved preferences, so the signed-in sentence says where they are set - and it keeps the same
    // shape as the guest one, so the two never both appear.
    render(
      <PhoneVideoFilters isOpen filters={base} onApply={vi.fn()} onClose={vi.fn()} signedIn />
    );
    expect(screen.queryByText(/Sign in to set/)).toBeNull();
    expect(screen.queryByRole("link", { name: "Sign in" })).toBeNull();
    expect(screen.getByText(/Set industry, skills and role type on your profile/)).toBeTruthy();
    expect(screen.getByText(/Set company stage and staffing agencies on your profile/)).toBeTruthy();
    const links = screen.getAllByRole("link", { name: "Profile" });
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expect(link.getAttribute("href")).toBe("/profile");
  });

  it("keeps the feed destination when the surface hands it none", () => {
    setup();
    const links = screen.getAllByRole("link", { name: "Sign in" });
    expect(links.length).toBeGreaterThan(0);
    for (const link of links) expect(link.getAttribute("href")).toBe("/signup?next=%2Fjobs");
  });

  it("flag on: list entries stay draft until Update, then apply as lists", () => {
    vi.stubEnv("NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS", "true");
    const { onApply } = setup();
    const add = (label: string, value: string) => {
      const input = screen.getByLabelText(`Add ${label}`);
      fireEvent.change(input, { target: { value } });
      fireEvent.submit(input.closest("form")!);
    };
    add("Excluded title", "Senior");
    add("Excluded title", " senior ");
    add("Include company", "Acme");
    add("Exclude company", "Initech");
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: "Remove filter Company: Acme" }));
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    expect(onApply.mock.calls[0][0]).toMatchObject({
      excludedTitles: ["Senior"],
      includedCompanies: [],
      excludedCompanies: ["Initech"],
    });
  });

  it("opens every group on arrival (owner, 12 Dec) and still folds and unfolds on a tap", () => {
    setup();
    for (const title of ["Basic Job Criteria", "Areas of Interests", "Company Insights"]) {
      const heading = screen.getByRole("button", { name: new RegExp(`^${title}`) });
      expect(heading.getAttribute("aria-expanded"), `${title} starts open`).toBe("true");
      const panel = document.getElementById(heading.getAttribute("aria-controls")!)!;
      expect(panel.getAttribute("data-expanded"), `${title} body starts expanded`).toBe("true");
      fireEvent.click(heading);
      expect(heading.getAttribute("aria-expanded"), `${title} closes on tap`).toBe("false");
      expect(panel.getAttribute("data-expanded"), `${title} body collapses`).toBe("false");
      fireEvent.click(heading);
      expect(heading.getAttribute("aria-expanded"), `${title} reopens on tap`).toBe("true");
    }
  });
});

// Row 205 on this surface (main, 28 Dec 2026): the sheet's Date posted group read the session's own value, so a saved
// window the request was applying never reached it. Shown as the selected option only - not written into the draft.
describe("the phone sheet shows the window the request applies", () => {
  const open = (filters: Partial<JobFilterValues>, extra: Record<string, unknown> = {}) => {
    const onApply = vi.fn();
    render(<PhoneVideoFilters isOpen filters={{ ...base, ...filters }} onApply={onApply} onClose={vi.fn()} {...extra} />);
    fireEvent.click(screen.getByRole("button", { name: /Basic Job Criteria/ }));
    return onApply;
  };

  it("selects the saved window when the session has none", () => {
    open({ datePosted: "" }, { savedDateWindow: "3d" });
    expect((screen.getByLabelText("Past 3 days") as HTMLInputElement).checked).toBe(true);
    for (const label of ["Past 24 hours", "Past week", "Past month"]) expect((screen.getByLabelText(label) as HTMLInputElement).checked).toBe(false);
  });

  it("and does not turn it into a session filter on Update", () => {
    const onApply = open({ datePosted: "" }, { savedDateWindow: "3d" });
    fireEvent.click(screen.getByRole("button", { name: "Update" }));
    expect((onApply.mock.calls[0][0] as JobFilterValues).datePosted).toBe("");
  });

  it("a session choice still wins over it", () => {
    open({ datePosted: "7d" }, { savedDateWindow: "3d" });
    expect((screen.getByLabelText("Past week") as HTMLInputElement).checked).toBe(true);
    expect((screen.getByLabelText("Past 3 days") as HTMLInputElement).checked).toBe(false);
  });
});
