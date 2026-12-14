// @vitest-environment jsdom
import React from "react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen, within } from "@testing-library/react";
import AllFiltersDrawer from "../AllFiltersDrawer";
import type { JobFilterValues } from "../JobFilterBar";

const base: JobFilterValues = { location: "", category: "", level: "", jobType: "", workModel: "", datePosted: "all", hidden: false, sort: "match" };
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
    for (const t of ["Basic Job Criteria", "Areas of Interests", "Company Insights", "Preferences & Hidden"]) expect(within(nav).getByText(t)).toBeTruthy();
    for (const t of ["Basic Job Criteria", "Areas of Interests", "Company Insights", "Preferences & Hidden"]) expect(screen.getAllByRole("heading", { name: t }).length).toBe(1);
    expect(within(nav).getByText(/Applying for Intern\/New Grad\?/)).toBeTruthy();
    // Owner, 12 Dec: the Compensation & Sponsorship section is gone from the drawer, not hidden behind a flag.
    expect(within(nav).queryByText(/Compensation/)).toBeNull();
    expect(screen.queryByText(/Compensation & Sponsorship/)).toBeNull();
    // 14 Dec: the salary floor is back, in Basic Job Criteria, as the same control the filter bar uses (owner asked
    // for the floor in All Filters). The Compensation & Sponsorship section stays gone: sponsorship and clearance
    // questions are still absent from this drawer.
    expect(screen.getByLabelText("Minimum annual salary")).toBeTruthy();
    expect(screen.queryByText(/H1B sponsorship/)).toBeNull();
    expect(screen.queryByText(/security clearance/)).toBeNull();
    expect(screen.queryByText(/US-citizen-only/)).toBeNull();
  });

  it("salary floor: the shared control sets salaryMin, Open to all clears it, and unknown-salary wording is stated", () => {
    // Same control as the filter bar (MinimumSalaryControl), so the two cannot disagree.
    const a = open({ salaryMin: "80000" });
    expect((screen.getByLabelText("Minimum annual salary") as HTMLInputElement).value).toBe("80000");
    expect(screen.getByTestId("minimum-salary-value").textContent).toBe("$80k+/year");
    fireEvent.change(screen.getByLabelText("Minimum annual salary"), { target: { value: "120000" } });
    fireEvent.click(screen.getByText("Confirm"));
    expect(applied(a.onApply)).toMatchObject({ salaryMin: "120000" });
    cleanup();

    // Open to all = no floor at all (empty, never 0, which would read as a real floor of zero).
    const b = open({ salaryMin: "80000" });
    fireEvent.click(screen.getByRole("switch", { name: "Open to all salaries" }));
    expect((screen.getByLabelText("Minimum annual salary") as HTMLInputElement).value).toBe("0");
    fireEvent.click(screen.getByText("Confirm"));
    expect(applied(b.onApply).salaryMin).toBe("");
    cleanup();

    // The drawer states what the floor does with rows it cannot compare.
    open();
    expect(screen.getByText(/Jobs with no stated salary stay in/)).toBeTruthy();
    expect(screen.getByText(/period was only guessed is left out/)).toBeTruthy();
  });

  it("include skills: saved with the other preferences and applied in the same Confirm; the unknown-skill rule is stated", async () => {
    const onSavePreferences = vi.fn(async () => {});
    const { onApply } = open({}, vi.fn(), vi.fn(), {
      capabilities: { includedSkillsFilter: true },
      accountPlan: "pro",
      preferences: { includedSkills: [] } as any,
      onSavePreferences,
    });
    fireEvent.change(screen.getByLabelText("Add Include skills"), { target: { value: "Go" } });
    fireEvent.submit(screen.getByLabelText("Add Include skills").closest("form") as HTMLFormElement);
    expect(screen.getByText(/cannot match, so it is left out/)).toBeTruthy();
    fireEvent.click(screen.getByText("Confirm"));
    // The save resolves first, then the apply runs: both are awaited so the assertion is not a race.
    await act(async () => { await Promise.resolve(); await Promise.resolve(); });
    expect(onSavePreferences).toHaveBeenCalledTimes(1);
    expect((onSavePreferences.mock.calls[0] as any)[0].includedSkills).toEqual(["Go"]);
    expect(onApply).toHaveBeenCalled();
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

  it("close button and Escape close without applying", () => {
    const { onApply, onClose } = open();
    fireEvent.click(screen.getByLabelText("Close all filters drawer"));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(onClose).toHaveBeenCalledTimes(2);
    expect(onApply).not.toHaveBeenCalled();
  });

  it("date posted Clear All empties the window; Reset All clears every control", () => {
    const { onApply } = open({ datePosted: "7d", jobType: "contract", salaryMin: "80000", company: "Acme", hidden: true });
    fireEvent.click(screen.getByLabelText("Clear date posted"));
    fireEvent.click(screen.getByText("Reset All"));
    fireEvent.click(screen.getByText("Confirm"));
    expect(applied(onApply)).toMatchObject({ datePosted: "", jobType: "", salaryMin: "", company: "", hidden: false });
  });

  it("hidden-positions switch is wired, chips show the first three plus a +N Filters count, and the badge counts filter groups", () => {
    // 5 chips (jobType, workModel, entry, senior, datePosted) but 4 filter groups: the badge uses
    // the same group-count rule as the page's activeFiltersCount, not the chip count.
    const { onApply } = open({ jobType: "full-time", workModel: "remote", level: "entry,senior", datePosted: "24h" });
    expect(screen.getByText("+2 Filters")).toBeTruthy();
    expect(screen.getByText("All Filters").parentElement!.textContent).toContain("4");
    fireEvent.click(screen.getByRole("switch", { name: "View Hidden Positions toggle" }));
    fireEvent.click(screen.getByText("Confirm"));
    expect(applied(onApply).hidden).toBe(true);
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
    fireEvent.click(screen.getByLabelText("Include company type MNC / Big Tech"));
    fireEvent.click(screen.getByLabelText("Exclude company type Startups"));
    fireEvent.click(screen.getByLabelText("Individual contributor"));
    fireEvent.click(screen.getByLabelText("Exclude staffing agencies"));
    fireEvent.click(screen.getByText("Confirm"));
    await screen.findByRole("dialog");
    expect(onSavePreferences).toHaveBeenCalledTimes(1);
    const saved = onSavePreferences.mock.calls[0][0] as any;
    // The four buckets are saved on the company TYPE axis, never on the industry axis.
    expect(saved.preferredCompanyTypes).toEqual(["MNC_BIGTECH"]);
    expect(saved.excludedCompanyTypes).toEqual(["OTHER_STARTUPS"]);
    expect(saved.preferredIndustries).toEqual([]);
    expect(saved.preferenceExclusions.roleTrack).toBe("ic");
    expect(saved.preferenceExclusions.excludeStaffingAgencies).toBe(true);
    expect(onApply).toHaveBeenCalledTimes(1);
    // Nothing in these sections is an "Unavailable" stub any more.
    expect(screen.queryByText("Unavailable")).toBeNull();
  });

  it("excluded skills are stored but say so honestly while the database function is missing", async () => {
    const prefs = { roles: [], preferredIndustries: [], excludedIndustries: [], preferredCompanyTypes: [], excludedCompanyTypes: [], preferredSkills: [], excludedSkills: [], preferenceExclusions: {} } as any;
    const onSavePreferences = vi.fn(async (_next: any) => {});
    open({}, vi.fn(), vi.fn(), {
      preferences: prefs,
      onSavePreferences,
      accountPlan: "pro",
      capabilities: { industryFilter: true, companyTypeFilter: true, titleExclusions: true, preferredSkillsRanking: true, excludedSkillsFilter: false },
    });
    expect(screen.getByText(/Saved, but not applied to your feed yet: filtering by excluded skill/)).toBeTruthy();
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
    fireEvent.click(screen.getByLabelText("Include company type MNC / Big Tech"));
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
      expect(screen.queryByLabelText("Minimum years of experience")).toBeNull();
      expect(screen.queryByRole("switch", { name: "Open to all years of experience" })).toBeNull();
      fireEvent.click(screen.getByText("Confirm"));
      expect(applied(onApply).requiredYears).toBeUndefined();
    }
  });

  it("years control (ready): the dual-handle slider starts at the saved range, the switch is the only way to say no limit", () => {
    const a = vi.fn();
    open({ requiredYears: { mode: "inherit" } }, a, vi.fn(), { yearsControl: { ...ready, saved: { min: 2, max: 6 } } });
    expect(screen.getByText("Using your saved range: 2-6 yrs")).toBeTruthy();
    expect((screen.getByLabelText("Minimum years of experience") as HTMLInputElement).value).toBe("2");
    expect((screen.getByLabelText("Maximum years of experience") as HTMLInputElement).value).toBe("6");
    fireEvent.click(screen.getByRole("switch", { name: "Open to all years of experience" }));
    expect(screen.getByText("No years limit")).toBeTruthy();
    expect(screen.getByText("Any years required")).toBeTruthy();
    fireEvent.click(screen.getByText("Confirm"));
    expect(applied(a).requiredYears).toEqual({ mode: "any" });
    cleanup();

    // No saved range: nothing is limited until a handle moves, and Confirm keeps the page's choice.
    const b = vi.fn();
    open({}, b, vi.fn(), { yearsControl: ready });
    expect(screen.getByText(/You have no saved range, so no years limit applies/)).toBeTruthy();
    fireEvent.click(screen.getByText("Confirm"));
    expect(applied(b).requiredYears).toEqual({ mode: "inherit" });
  });

  it("years range: moving a handle sends that range; handles cannot cross; a range covering everything is Any; saved range can be restored", () => {
    const a = vi.fn();
    open({}, a, vi.fn(), { yearsControl: { ...ready, saved: { min: 2, max: 6 } } });
    fireEvent.change(screen.getByLabelText("Minimum years of experience"), { target: { value: "3" } });
    expect(screen.getByText("3 to 6 years")).toBeTruthy();
    expect(screen.getByText("This range replaces your saved range for this search.")).toBeTruthy();
    fireEvent.click(screen.getByText("Confirm"));
    expect(applied(a).requiredYears).toEqual({ mode: "range", min: 3, max: 6 });
    cleanup();

    // The dragged minimum cannot pass the untouched maximum.
    open({}, vi.fn(), vi.fn(), { yearsControl: { ...ready, saved: { min: 2, max: 5 } } });
    fireEvent.change(screen.getByLabelText("Minimum years of experience"), { target: { value: "9" } });
    expect((screen.getByLabelText("Minimum years of experience") as HTMLInputElement).value).toBe("5");
    expect((screen.getByLabelText("Maximum years of experience") as HTMLInputElement).value).toBe("5");
    cleanup();

    // Handles at 0..top mean no limit at all: the same request as the switch.
    const z = vi.fn();
    open({}, z, vi.fn(), { yearsControl: ready });
    fireEvent.change(screen.getByLabelText("Minimum years of experience"), { target: { value: "1" } });
    fireEvent.change(screen.getByLabelText("Minimum years of experience"), { target: { value: "0" } });
    fireEvent.click(screen.getByText("Confirm"));
    expect(applied(z).requiredYears).toEqual({ mode: "any" });
    cleanup();

    // "Use my saved range" puts the explicit range back on the saved one.
    open({ requiredYears: { mode: "range", min: 9, max: 12 } }, vi.fn(), vi.fn(), { yearsControl: { ...ready, saved: { min: 2, max: 6 } } });
    fireEvent.click(screen.getByText("Use my saved range"));
    expect(screen.getByText("Using your saved range: 2-6 yrs")).toBeTruthy();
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

  it("the years control is one labelled dual-handle slider, not two number boxes", () => {
    open({}, vi.fn(), vi.fn(), { yearsControl: { ready: true, tabSupported: true } });
    expect(screen.getByText(/Required Experience 0-\d+ Years/)).toBeTruthy();
    expect(screen.getByLabelText("Minimum years of experience").getAttribute("type")).toBe("range");
    expect(screen.getByLabelText("Maximum years of experience").getAttribute("type")).toBe("range");
    expect(screen.queryByLabelText("Min years")).toBeNull();
    expect(screen.queryByLabelText("Max years")).toBeNull();
    expect(screen.getByTestId("years-summary").textContent).toBe("Any");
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
