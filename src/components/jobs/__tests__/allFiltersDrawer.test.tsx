// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import AllFiltersDrawer from "../AllFiltersDrawer";
import type { JobFilterValues } from "../JobFilterBar";

const base: JobFilterValues = { location: "", category: "", level: "", jobType: "", workModel: "", datePosted: "all", sort: "match" };
const open = (over: Partial<JobFilterValues> = {}, onApply = vi.fn(), onClose = vi.fn(), extra: Partial<React.ComponentProps<typeof AllFiltersDrawer>> = {}) => {
  render(<AllFiltersDrawer isOpen onClose={onClose} filters={{ ...base, ...over }} onApply={onApply} onResetAll={vi.fn()} activeCount={0} {...extra} />);
  return { onApply, onClose };
};
const applied = (fn: ReturnType<typeof vi.fn>) => fn.mock.calls[0][0] as JobFilterValues;
afterEach(() => { cleanup(); vi.unstubAllEnvs(); });

describe("All Filters drawer (desktop, four sections)", () => {
  it("shows the four sections in the rail and one scrolling form with a heading for each", () => {
    open();
    const nav = screen.getByRole("navigation", { name: "Filter sections" });
    for (const t of ["Basic Job Criteria", "Areas of Interests", "Company Insights"]) expect(within(nav).getByText(t)).toBeTruthy();
    for (const t of ["Basic Job Criteria", "Areas of Interests", "Company Insights"]) expect(screen.getAllByRole("heading", { name: t }).length).toBe(1);
    expect(within(nav).getByText(/Applying for Intern\/New Grad\?/)).toBeTruthy();
    // Owner, 12 Dec: the Compensation & Sponsorship section is gone from the drawer, not hidden behind a flag.
    expect(within(nav).queryByText(/Compensation/)).toBeNull();
    expect(screen.queryByText(/Compensation & Sponsorship/)).toBeNull();
    expect(screen.queryByLabelText("Minimum annual salary")).toBeNull();
    expect(screen.queryByText(/H1B sponsorship/)).toBeNull();
    expect(screen.queryByText(/security clearance/)).toBeNull();
    expect(screen.queryByText(/US-citizen-only/)).toBeNull();
  });

  it("free: the Company box is a lock, not a dead control, and Confirm sends no company", () => {
    // Owner, 6 Dec: company filtering is paid-only, so the server drops the param for a Free account. Since 14 Dec
    // the page keeps a Free reader out of this drawer altogether (the All Filters trigger is a lock), so the rule is
    // pinned here on the component itself rather than through the page.
    const { onApply } = open({}, vi.fn(), vi.fn(), { isPro: false });
    const company = screen.getByRole("region", { name: "Company Insights" });
    expect(within(company).queryByLabelText("Company")).toBeNull();
    expect(within(company).getByText("Pro feature")).toBeTruthy();
    fireEvent.click(screen.getByText("Confirm"));
    expect(applied(onApply).company ?? "").toBe("");
  });

  it("Confirm applies exactly what was picked; closing without Confirm applies nothing", () => {
    const { onApply, onClose } = open();
    fireEvent.click(screen.getByLabelText("Full-time"));
    fireEvent.click(screen.getByLabelText("Hybrid"));
    fireEvent.click(screen.getByLabelText("Director / Executive"));
    fireEvent.click(screen.getByLabelText("Past 3 days"));
    fireEvent.click(screen.getByRole("button", { name: "India" }));
    fireEvent.change(screen.getByLabelText("City or specific area"), { target: { value: "Pune" } });
    fireEvent.change(screen.getByLabelText("Company"), { target: { value: "Stripe" } });
    fireEvent.click(screen.getByRole("button", { name: "Employer" }));
    expect(onApply).not.toHaveBeenCalled();
    fireEvent.click(screen.getByText("Confirm"));
    const a = applied(onApply);
    expect(a).toMatchObject({ jobType: "full-time", workModel: "hybrid", level: "director", datePosted: "3d", countryCode: "IN", location: "Pune", company: "Stripe", sourceType: "direct" });
    expect(onClose).toHaveBeenCalled();
  });

  it("the saved country fills an empty Country control, and Confirm keeps it instead of clearing it", () => {
    // Owner report, 12 Dec: the feed was narrowed by the saved country (India), the drawer showed no country,
    // and Confirm wrote that emptiness back - so applying a search filter silently cleared a saved preference.
    const { onApply } = open({ countryCode: "" }, vi.fn(), vi.fn(), { savedFallback: { countryCode: "IN" } });
    expect(screen.getByText("Country: IN")).toBeTruthy();
    fireEvent.change(screen.getByLabelText("City or specific area"), { target: { value: "Pune" } });
    fireEvent.click(screen.getByText("Confirm"));
    expect(applied(onApply)).toMatchObject({ countryCode: "IN", location: "Pune" });
  });

  it("an explicit country always wins over the saved one", () => {
    const { onApply } = open({ countryCode: "US" }, vi.fn(), vi.fn(), { savedFallback: { countryCode: "IN" } });
    fireEvent.click(screen.getByText("Confirm"));
    expect(applied(onApply).countryCode).toBe("US");
  });

  it("SPEC 20 (b): a category carried in from the reader's setup is labelled, and removable like any other chip", () => {
    // Defect 2: the carried filter arrived unlabelled, so it read as something the reader had set on this screen.
    open({ category: "engineering" }, vi.fn(), vi.fn(), { setupCategory: "engineering" });
    expect(screen.getByText(/From your setup/)).toBeTruthy();
    // Removable: the chip's own remove control is there, named after the label it removes.
    expect(screen.getByRole("button", { name: /Remove .*From your setup/ })).toBeTruthy();
  });

  it("SPEC 20 (b): a category the reader picks themselves carries no setup label", () => {
    // The same category value, but nothing was carried in: the label is about where it came from, not what it is.
    open({ category: "engineering" }, vi.fn(), vi.fn(), { setupCategory: "" });
    expect(screen.queryByText(/From your setup/)).toBeNull();
  });

  it("close button and Escape close without applying", () => {
    const { onApply, onClose } = open();
    fireEvent.click(screen.getByLabelText("Close all filters drawer"));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onApply).not.toHaveBeenCalled();
  });

  it("date posted Clear All empties the window; Reset All clears every control", () => {
    const { onApply } = open({ datePosted: "7d", jobType: "contract", salaryMin: "80000", company: "Acme" });
    fireEvent.click(screen.getByLabelText("Clear date posted"));
    fireEvent.click(screen.getByText("Reset All"));
    fireEvent.click(screen.getByText("Confirm"));
    expect(applied(onApply)).toMatchObject({ datePosted: "", jobType: "", salaryMin: "", company: "" });
  });

  it("every active filter is a chip, and the badge counts filter groups", () => {
    // 5 chips (jobType, workModel, entry, senior, datePosted) but 4 filter groups: the badge uses
    // the same group-count rule as the page's activeFiltersCount, not the chip count.
    // Owner, 18 Dec: the chip row shows every active filter up to eight, as the reference desktop panel does,
    // instead of stopping at three.
    const { onApply } = open({ jobType: "full-time", workModel: "remote", level: "entry,senior", datePosted: "24h" });
    const row = within(screen.getByTestId("af-chips"));
    for (const label of ["Full-time", "Remote anywhere", "Entry Level", "Senior Level", "Past 24 hours"])
      expect(row.getByText(label)).toBeTruthy();
    expect(screen.queryByText(/^\+\d+ Filters$/)).toBeNull();
    expect(screen.getByText("All Filters").parentElement!.textContent).toContain("4");
    fireEvent.click(screen.getByText("Confirm"));
    expect(applied(onApply)).toMatchObject({ jobType: "full-time", workModel: "remote" });
  });

  it("offers no company-type section at all, and keeps the company name search", () => {
    // Owner, 25 Dec 2026: the company-type section comes out of the drawer on phone and PC. It was a second axis over
    // the same company data the Company Insights search already reaches, and a reader who used it could not tell what
    // it had done to the list. The company NAME search stays, because that one is a different question.
    // The saved buckets are carried in, so the drawer has everything it would need to draw the section: if it were
    // still there, it would render, and the cell would fail.
    const prefs = { roles: [], preferredIndustries: [], excludedIndustries: [], preferredCompanyTypes: ["MNC_BIGTECH"], excludedCompanyTypes: [], preferredSkills: [], excludedSkills: [], preferenceExclusions: {} } as any;
    open({}, vi.fn(), vi.fn(), {
      preferences: prefs,
      onSavePreferences: vi.fn(async (_next: any) => {}),
      accountPlan: "pro",
      capabilities: { industryFilter: true, companyTypeFilter: true, titleExclusions: true, preferredSkillsRanking: true, excludedSkillsFilter: true },
    });
    expect(screen.queryByTestId("company-type-filter")).toBeNull();
    expect(screen.queryByText(/Company type/i)).toBeNull();
    expect(screen.queryByLabelText(/company type/i)).toBeNull();
    // The name search is still there, and still a real field.
    expect(screen.getByLabelText("Company")).toBeTruthy();
  });

  it("Areas of Interests and Company Insights are real controls, saved to the profile on Confirm", async () => {
    const prefs = { roles: [], preferredIndustries: [], excludedIndustries: [], preferredCompanyTypes: [], excludedCompanyTypes: [], preferredSkills: [], excludedSkills: [], preferenceExclusions: {} } as any;
    const onSavePreferences = vi.fn(async (_next: any) => {});
    const { onApply } = open({}, vi.fn(), vi.fn(), {
      preferences: prefs,
      onSavePreferences,
      accountPlan: "pro",
      capabilities: { industryFilter: true, companyTypeFilter: true, titleExclusions: true, preferredSkillsRanking: true, excludedSkillsFilter: false },
    });
    // Industry include/exclude and the role rule are the same saved preferences the Preferences sheet writes.
    // The company-type section is gone (25 Dec 2026, owner): the drawer no longer offers that axis at all, so the
    // cells below assert its absence rather than clicking it.
    expect(screen.queryByTestId("company-type-filter")).toBeNull();
    expect(screen.queryByLabelText(/company type/i)).toBeNull();
    fireEvent.click(screen.getByLabelText("Individual contributor"));
    fireEvent.click(screen.getByLabelText("Exclude staffing agencies"));
    fireEvent.click(screen.getByText("Confirm"));
    await screen.findByRole("dialog");
    expect(onSavePreferences).toHaveBeenCalledTimes(1);
    const saved = onSavePreferences.mock.calls[0][0] as any;
    // Nothing on the company-type axis is touched by a Confirm from this drawer any more: the saved buckets are
    // carried through unchanged (empty here), so removing the section never wipes a value a reader already had.
    expect(saved.preferredCompanyTypes).toEqual([]);
    expect(saved.excludedCompanyTypes).toEqual([]);
    expect(saved.preferredIndustries).toEqual([]);
    expect(saved.preferenceExclusions.roleTrack).toBe("ic");
    expect(saved.preferenceExclusions.excludeStaffingAgencies).toBe(true);
    expect(onApply).toHaveBeenCalledTimes(1);
    // Nothing in these sections is an "Unavailable" stub any more.
    expect(screen.queryByText("Unavailable")).toBeNull();
  });

  it("excluded skills are stored but say so honestly while the filter is not applied", async () => {
    const prefs = { roles: [], preferredIndustries: [], excludedIndustries: [], preferredCompanyTypes: [], excludedCompanyTypes: [], preferredSkills: [], excludedSkills: [], preferenceExclusions: {} } as any;
    const onSavePreferences = vi.fn(async (_next: any) => {});
    open({}, vi.fn(), vi.fn(), {
      preferences: prefs,
      onSavePreferences,
      accountPlan: "pro",
      capabilities: { industryFilter: true, companyTypeFilter: true, titleExclusions: true, preferredSkillsRanking: true, excludedSkillsFilter: false },
    });
    expect(screen.getByText(/Saved, but not applied to your feed yet: this filter does not change the list/)).toBeTruthy();
    fireEvent.change(screen.getByLabelText("Add Excluded skills"), { target: { value: "Salesforce" } });
    fireEvent.submit(screen.getByLabelText("Add Excluded skills").closest("form")!);
    fireEvent.click(screen.getByText("Confirm"));
    await screen.findByRole("dialog");
    expect((onSavePreferences.mock.calls[0][0] as any).excludedSkills).toEqual(["Salesforce"]);
  });

  it("a failed preference save keeps the drawer open and applies nothing", async () => {
    const prefs = { roles: [], preferredIndustries: [], excludedIndustries: [], preferredCompanyTypes: [], excludedCompanyTypes: [], preferredSkills: [], excludedSkills: [], preferenceExclusions: {} } as any;
    const onSavePreferences = vi.fn(async () => { throw new Error("nope"); });
    const onApply = vi.fn();
    const onClose = vi.fn();
    open({}, onApply, onClose, {
      preferences: prefs,
      onSavePreferences,
      accountPlan: "pro",
      capabilities: { industryFilter: true, companyTypeFilter: true, titleExclusions: true, preferredSkillsRanking: true, excludedSkillsFilter: false },
    });
    fireEvent.click(screen.getByLabelText("Individual contributor"));
    fireEvent.click(screen.getByText("Confirm"));
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(onApply).not.toHaveBeenCalled();
    expect(onClose).not.toHaveBeenCalled();
  });

  it("title and company lists appear only when the owner flag is on, and Confirm carries them", () => {
    vi.stubEnv("NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS", "true");
    const { onApply } = open();
    fireEvent.click(screen.getByText("Excluded Title"));
    fireEvent.change(screen.getByLabelText("Add Excluded Title"), { target: { value: "Intern" } });
    fireEvent.submit(screen.getByLabelText("Add Excluded Title").closest("form")!);
    fireEvent.change(screen.getByLabelText("Add Exclude Company"), { target: { value: "Acme" } });
    fireEvent.submit(screen.getByLabelText("Add Exclude Company").closest("form")!);
    fireEvent.click(screen.getByText("Confirm"));
    expect(applied(onApply)).toMatchObject({ excludedTitles: ["Intern"], excludedCompanies: ["Acme"] });
  });

  it("survives closed -> open -> close -> reopen on one mounted instance (hook order stable)", () => {
    const props = { onClose: vi.fn(), onApply: vi.fn(), onResetAll: vi.fn(), activeCount: 0 };
    const f = { ...base };
    const { rerender } = render(<AllFiltersDrawer isOpen={false} filters={f} {...props} />);
    expect(screen.queryByText("Confirm")).toBeNull();
    rerender(<AllFiltersDrawer isOpen filters={f} {...props} />);
    expect(screen.getByText("Confirm")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /Company Insights/ }));
    rerender(<AllFiltersDrawer isOpen={false} filters={f} {...props} />);
    expect(screen.queryByText("Confirm")).toBeNull();
    rerender(<AllFiltersDrawer isOpen filters={f} {...props} />);
    expect(screen.getByText("Confirm")).toBeTruthy();
  });

  it("moves focus into the dialog on open, traps the first Tab, and restores focus on every close path", async () => {
    const trigger = document.createElement("button");
    document.body.appendChild(trigger);
    trigger.focus();
    const ref = { current: trigger };
    const props = { onClose: vi.fn(), onApply: vi.fn(), onResetAll: vi.fn(), activeCount: 0, triggerRef: ref };
    const { rerender } = render(<AllFiltersDrawer isOpen={false} filters={base} {...props} />);
    rerender(<AllFiltersDrawer isOpen filters={base} {...props} />);
    await new Promise((r) => requestAnimationFrame(() => r(null)));
    const dialog = screen.getByRole("dialog");
    expect(dialog.contains(document.activeElement)).toBe(true);
    // focus escaped to the background trigger: first Tab must pull it back inside
    trigger.focus();
    fireEvent.keyDown(document, { key: "Tab" });
    expect(dialog.contains(document.activeElement)).toBe(true);
    // parent-driven close (covers Confirm, Esc, X, backdrop) restores focus
    rerender(<AllFiltersDrawer isOpen={false} filters={base} {...props} />);
    expect(document.activeElement).toBe(trigger);
    trigger.remove();
  });

  const ready = { ready: true, tabSupported: true, saved: null };

  it("years control is disabled with a reason when the page gives no readiness, wrong tab, or still checking; Confirm then keeps the page choice (undefined)", () => {
    for (const [yc, text] of [
      [undefined, /not available right now/],
      [{ ready: false, tabSupported: true }, /not available right now/],
      [{ ready: true, tabSupported: false }, /Recommended feed only/],
      [{ ready: false, tabSupported: true, checking: true }, /Checking whether required years/],
      [{ ready: true, tabSupported: true, checking: true }, /Checking whether required years/], // stale-true while rechecking
    ] as const) {
      cleanup();
      const { onApply } = open({ requiredYears: { mode: "range", min: 1, max: 3 } }, vi.fn(), vi.fn(), { yearsControl: yc as any });
      expect(screen.getByText(text)).toBeTruthy();
      expect(screen.queryByLabelText("Min years")).toBeNull();
      expect(screen.queryByRole("radiogroup", { name: "Required years mode" })).toBeNull();
      fireEvent.click(screen.getByText("Confirm"));
      expect(applied(onApply).requiredYears).toBeUndefined();
    }
  });

  it("years control (ready): Saved range / Any / range are distinct, Any is explicit, saved range is shown honestly", () => {
    const a = vi.fn();
    open({ requiredYears: { mode: "inherit" } }, a, vi.fn(), { yearsControl: { ...ready, saved: { min: 2, max: 6 } } });
    expect(screen.getByText("Using your saved range: 2-6 yrs")).toBeTruthy();
    expect((screen.getByLabelText("Saved range") as HTMLInputElement).checked).toBe(true);
    fireEvent.click(screen.getByLabelText("Any"));
    expect(screen.getByText("Any years required")).toBeTruthy();
    fireEvent.click(screen.getByText("Confirm"));
    expect(applied(a).requiredYears).toEqual({ mode: "any" });
    cleanup();
    const b = vi.fn();
    open({}, b, vi.fn(), { yearsControl: ready });
    expect(screen.getByText(/You have no saved range, so no years limit applies/)).toBeTruthy();
    fireEvent.click(screen.getByText("Confirm"));
    expect(applied(b).requiredYears).toEqual({ mode: "inherit" });
  });

  it("years range: Confirm sends the normalized range; min<=max kept; empty range is inherit; 0 with no max is Any; Reset goes to Saved range", () => {
    const a = vi.fn();
    open({}, a, vi.fn(), { yearsControl: ready });
    fireEvent.click(screen.getByLabelText("Set a range"));
    const min = screen.getByLabelText("Min years") as HTMLInputElement;
    const max = screen.getByLabelText("Max years") as HTMLInputElement;
    fireEvent.change(min, { target: { value: "2" } });
    fireEvent.change(max, { target: { value: "5" } });
    expect(screen.getByText("2-5 yrs required")).toBeTruthy();
    fireEvent.change(min, { target: { value: "9" } });
    expect(max.value).toBe("9");
    fireEvent.change(max, { target: { value: "4" } });
    expect(min.value).toBe("4");
    fireEvent.change(min, { target: { value: "2" } });
    fireEvent.click(screen.getByText("Confirm"));
    expect(applied(a).requiredYears).toEqual({ mode: "range", min: 2, max: 4 });
    cleanup();
    const e = vi.fn();
    open({}, e, vi.fn(), { yearsControl: ready });
    fireEvent.click(screen.getByLabelText("Set a range"));
    fireEvent.click(screen.getByText("Confirm"));
    expect(applied(e).requiredYears).toEqual({ mode: "inherit" });
    cleanup();
    const z = vi.fn();
    open({}, z, vi.fn(), { yearsControl: ready });
    fireEvent.click(screen.getByLabelText("Set a range"));
    fireEvent.change(screen.getByLabelText("Min years"), { target: { value: "0" } });
    fireEvent.click(screen.getByText("Confirm"));
    expect(applied(z).requiredYears).toEqual({ mode: "any" });
    cleanup();
    const r = vi.fn();
    open({ requiredYears: { mode: "range", min: 1, max: 3 } }, r, vi.fn(), { yearsControl: ready });
    fireEvent.click(screen.getByText("Reset All"));
    fireEvent.click(screen.getByText("Confirm"));
    expect(applied(r).requiredYears).toEqual({ mode: "inherit" });
  });

  it("asks the page to recheck years readiness every time the drawer opens", () => {
    const recheck = vi.fn();
    const props = { onClose: vi.fn(), onApply: vi.fn(), onResetAll: vi.fn(), activeCount: 0, onYearsRecheck: recheck };
    const { rerender } = render(<AllFiltersDrawer isOpen={false} filters={base} {...props} />);
    expect(recheck).not.toHaveBeenCalled();
    rerender(<AllFiltersDrawer isOpen filters={base} {...props} />);
    rerender(<AllFiltersDrawer isOpen={false} filters={base} {...props} />);
    rerender(<AllFiltersDrawer isOpen filters={base} {...props} />);
    expect(recheck).toHaveBeenCalledTimes(2);
  });

  it("ready:true + checking:true (stale-true reopen): no chip, no control, Confirm sends undefined, Reset does not touch years", () => {
    const a = vi.fn();
    open({ requiredYears: { mode: "range", min: 2, max: 5 }, level: "entry" }, a, vi.fn(), { yearsControl: { ready: true, tabSupported: true, checking: true, saved: null } });
    expect(screen.queryByText("2-5 yrs required")).toBeNull();
    expect(screen.queryByLabelText("Min years")).toBeNull();
    fireEvent.click(screen.getByText("Confirm"));
    expect(applied(a).requiredYears).toBeUndefined();
    cleanup();
    const r = vi.fn();
    open({ requiredYears: { mode: "range", min: 2, max: 5 } }, r, vi.fn(), { yearsControl: { ready: true, tabSupported: true, checking: true } });
    fireEvent.click(screen.getByText("Reset All"));
    fireEvent.click(screen.getByText("Confirm"));
    expect(applied(r).requiredYears).toBeUndefined();
  });

  it("range inputs have visible Min years / Max years labels", () => {
    open({}, vi.fn(), vi.fn(), { yearsControl: { ready: true, tabSupported: true } });
    fireEvent.click(screen.getByLabelText("Set a range"));
    expect(screen.getByText("Min years")).toBeTruthy();
    expect(screen.getByText("Max years")).toBeTruthy();
    expect(screen.getByLabelText("Min years")).toBeTruthy();
    expect(screen.getByLabelText("Max years")).toBeTruthy();
  });

  describe("apply result contract", () => {
    const tick = async () => { await Promise.resolve(); await Promise.resolve(); };
    it("void and true close (sync for void); false and a rejected/throwing apply keep the drawer open with the draft", async () => {
      let r = open({}, vi.fn(() => undefined));
      fireEvent.click(screen.getByText("Confirm"));
      expect(r.onClose).toHaveBeenCalledTimes(1);
      cleanup();
      r = open({}, vi.fn(() => true));
      fireEvent.click(screen.getByText("Confirm"));
      expect(r.onClose).toHaveBeenCalledTimes(1);
      cleanup();
      r = open({}, vi.fn(() => false));
      fireEvent.click(screen.getByLabelText("Full-time"));
      fireEvent.click(screen.getByText("Confirm"));
      await tick();
      expect(r.onClose).not.toHaveBeenCalled();
      expect((screen.getByLabelText("Full-time") as HTMLInputElement).checked).toBe(true);
      cleanup();
      r = open({}, vi.fn(() => { throw new Error("x"); }));
      fireEvent.click(screen.getByText("Confirm"));
      await tick();
      expect(r.onClose).not.toHaveBeenCalled();
    });
    it("a Confirm that settles after the drawer was closed, or closed and reopened, cannot close or lock the new session", async () => {
      const resolvers: Array<(v: boolean) => void> = [];
      const onApply = vi.fn(() => new Promise<boolean>((r) => { resolvers.push(r); }));
      const onClose = vi.fn();
      const props = { onClose, filters: base, onApply, onResetAll: vi.fn(), activeCount: 0 };
      const { rerender } = render(<AllFiltersDrawer isOpen {...props} />);
      fireEvent.click(screen.getByText("Confirm"));
      rerender(<AllFiltersDrawer isOpen={false} {...props} />);
      rerender(<AllFiltersDrawer isOpen {...props} />);
      // new session is not locked by the old pending Confirm
      fireEvent.click(screen.getByText("Confirm"));
      expect(onApply).toHaveBeenCalledTimes(2);
      resolvers[0](true); // stale true from the previous session
      await tick();
      expect(onClose).not.toHaveBeenCalled();
      resolvers[1](true); // the current session's own answer still closes
      await tick();
      expect(onClose).toHaveBeenCalledTimes(1);
    });
    it("a stale rejection from an old session does not unlock a pending Confirm in the new session (double click stays one apply)", async () => {
      const resolvers: Array<(v: boolean) => void> = [];
      const onApply = vi.fn(() => new Promise<boolean>((r) => { resolvers.push(r); }));
      const props = { onClose: vi.fn(), filters: base, onApply, onResetAll: vi.fn(), activeCount: 0 };
      const { rerender } = render(<AllFiltersDrawer isOpen {...props} />);
      fireEvent.click(screen.getByText("Confirm"));
      rerender(<AllFiltersDrawer isOpen={false} {...props} />);
      rerender(<AllFiltersDrawer isOpen {...props} />);
      fireEvent.click(screen.getByText("Confirm"));
      resolvers[0](false);
      await tick();
      fireEvent.click(screen.getByText("Confirm"));
      expect(onApply).toHaveBeenCalledTimes(2);
    });
    it("async apply: closes only after it resolves non-false; false keeps it open and a second Confirm is allowed; double click is ignored while pending", async () => {
      let res!: (v: boolean) => void;
      const onApply = vi.fn(() => new Promise<boolean>((r) => { res = r; }));
      const { onClose } = open({}, onApply);
      fireEvent.click(screen.getByText("Confirm"));
      fireEvent.click(screen.getByText("Confirm"));
      expect(onApply).toHaveBeenCalledTimes(1);
      expect(onClose).not.toHaveBeenCalled();
      res(false);
      await tick();
      expect(onClose).not.toHaveBeenCalled();
      fireEvent.click(screen.getByText("Confirm"));
      expect(onApply).toHaveBeenCalledTimes(2);
      res(true);
      await tick();
      expect(onClose).toHaveBeenCalledTimes(1);
    });
  });

  it("measures the panel with a ResizeObserver and window resize, and disconnects/removes both on close and unmount", () => {
    const disconnect = vi.fn();
    const observe = vi.fn();
    const RO = vi.fn(function (this: any) { this.observe = observe; this.disconnect = disconnect; this.unobserve = vi.fn(); });
    vi.stubGlobal("ResizeObserver", RO);
    const add = vi.spyOn(window, "addEventListener");
    const remove = vi.spyOn(window, "removeEventListener");
    const props = { onClose: vi.fn(), filters: base, onApply: vi.fn(), onResetAll: vi.fn(), activeCount: 0 };
    const { rerender, unmount } = render(<AllFiltersDrawer isOpen {...props} />);
    expect(RO).toHaveBeenCalledTimes(1);
    expect(observe).toHaveBeenCalledTimes(1);
    const resizeAdds = add.mock.calls.filter((c) => c[0] === "resize").length;
    expect(resizeAdds).toBe(1);
    rerender(<AllFiltersDrawer isOpen={false} {...props} />);
    expect(disconnect).toHaveBeenCalledTimes(1);
    expect(remove.mock.calls.filter((c) => c[0] === "resize").length).toBe(1);
    rerender(<AllFiltersDrawer isOpen {...props} />);
    expect(RO).toHaveBeenCalledTimes(2);
    unmount();
    expect(disconnect).toHaveBeenCalledTimes(2);
    expect(remove.mock.calls.filter((c) => c[0] === "resize").length).toBe(2);
    add.mockRestore();
    remove.mockRestore();
    vi.unstubAllGlobals();
  });

  it("the dim backdrop closes the drawer on click, is presentation-only (not a control), and Escape and the close button still close it", () => {
    const { onClose } = open();
    const backdrop = document.querySelector('div[aria-hidden="true"].fixed.inset-0') as HTMLElement;
    expect(backdrop.getAttribute("role")).toBe("presentation");
    fireEvent.click(backdrop);
    expect(onClose).toHaveBeenCalledTimes(1);
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose.mock.calls.length).toBeGreaterThanOrEqual(2);
  });
});

describe("the drawer's salary chip prints the request's currency (row 196, surface four)", () => {
  // The drawer formats the floor itself, so it can drift from the chip and the Active row without either test noticing.
  // A render with an INR floor and the drawer's own currency prop is the only thing that would catch that.
  it("prints a rupee floor as the helper reads it, not as a dollar", () => {
    open({ salaryMin: "1200000" }, vi.fn(), vi.fn(), { salaryCurrency: "INR" });
    expect(screen.getAllByText(/Min Salary|₹12L\+/).some((n) => (n.textContent || "").includes("₹12L+"))).toBe(true);
  });

  it("does not format the floor itself anywhere in the drawer", async () => {
    const fs = await import("node:fs");
    const src = fs.readFileSync("src/components/jobs/AllFiltersDrawer.tsx", "utf8");
    expect(src).not.toMatch(/\$\$\{Number\(/);
    expect(src).toMatch(/salaryFloorLabel\(/);
  });
});

// Row 205 on this surface (main, 28 Dec 2026): the drawer's date control read the session's own value, so a saved
// window the request was applying never reached it - "Any time" over a filtered list, the same complaint the desktop
// bar answered. The applied window is shown as the selected option only: it is not written into the draft, so it is
// not counted, not sent, and Confirm cannot turn it into a session filter.
describe("the drawer shows the window the request applies", () => {
  const option = (label: string) => screen.getByLabelText(label) as HTMLInputElement;

  it("selects the saved window when the session has none", () => {
    open({ datePosted: "" }, vi.fn(), vi.fn(), { savedDateWindow: "3d" });
    expect(option("Past 3 days").checked, "a saved window the request applies did not reach this control").toBe(true);
    // Exactly one of the four is selected: this control has no "Any time" option, it has a Clear button.
    for (const label of ["Past 24 hours", "Past week", "Past month"]) expect(option(label).checked).toBe(false);
  });

  it("and does not turn it into a session filter on Confirm", () => {
    const onApply = vi.fn();
    open({ datePosted: "" }, onApply, vi.fn(), { savedDateWindow: "3d" });
    fireEvent.click(screen.getByText("Confirm"));
    expect(applied(onApply).datePosted).toBe("");
  });

  it("a session choice still wins over it", () => {
    open({ datePosted: "7d" }, vi.fn(), vi.fn(), { savedDateWindow: "3d" });
    expect(option("Past week").checked).toBe(true);
    expect(option("Past 3 days").checked).toBe(false);
  });
});

// The other half of the "Any time" card (main, 28 Dec 2026): this control's clear used to write "", which is also what
// the draft holds before the reader touches it. One spelling cannot mean both "nothing chosen" and "no window", so the
// saved window had no way to hear the reader decline it. The control writes the explicit value; Confirm carries it.
describe("the drawer's Any time is an explicit statement", () => {
  it("sends the explicit no-window value, not an empty one", () => {
    const onApply = vi.fn();
    open({ datePosted: "3d" }, onApply, vi.fn());
    fireEvent.click(screen.getByLabelText("Clear date posted"));
    fireEvent.click(screen.getByText("Confirm"));
    expect(applied(onApply).datePosted, "the drawer cleared to a value the request cannot tell from \"nothing chosen\"").toBe("all");
  });
});
