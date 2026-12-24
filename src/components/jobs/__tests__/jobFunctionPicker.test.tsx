// @vitest-environment jsdom
import React from "react";
import { describe, it, expect, vi, afterEach, beforeEach } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor, within } from "@testing-library/react";
import JobFilterBar, { JobFilterValues } from "../JobFilterBar";
import AllFiltersDrawer from "../AllFiltersDrawer";
import {
  EXTRA_CATEGORY_VALUES,
  JOB_FUNCTION_PANES,
  JOB_FUNCTION_VALUE_LABELS,
  JOB_FUNCTION_VALUES,
  UNMAPPED_JOB_FUNCTION_GROUPS,
  jobFunctionLabel,
} from "@/lib/jobs/jobFunctions";
import { ONBOARDING_CATEGORIES } from "@/data/onboardingCategories";

const base: JobFilterValues = { location: "", category: "", level: "", jobType: "", workModel: "", datePosted: "all", hidden: false, sort: "match" };

const renderBar = (onChange = vi.fn(), over: Partial<JobFilterValues> = {}) => {
  render(
    <JobFilterBar
      filters={{ ...base, ...over }}
      onChange={onChange}
      onClearAll={vi.fn()}
      activeCount={0}
      hiddenCount={0}
      onOpenAllFilters={vi.fn()}
      onOpenMobileFilters={vi.fn()}
      isMobileFiltersOpen={false}
      mobileFiltersTriggerRef={{ current: null }}
      hasConfirmedResume={false}
    />
  );
  return { onChange };
};

const openDrawer = (onApply = vi.fn(), over: Partial<JobFilterValues> = {}) => {
  render(<AllFiltersDrawer isOpen onClose={vi.fn()} filters={{ ...base, ...over }} onApply={onApply} onResetAll={vi.fn()} activeCount={0} />);
  return { onApply };
};

// The picker reads the category list from the data now (GET /api/jobs/categories), so every case here runs against a
// catalog shaped the way the route returns one: ids are the values ingestion writes, labels the settled names.
const CATALOG_IDS = [...JOB_FUNCTION_VALUES, ...EXTRA_CATEGORY_VALUES, "data"];
const catalogBody = () => ({
  degraded: false,
  approximate: false,
  categories: [...CATALOG_IDS.map((id) => ({ id, label: jobFunctionLabel(id), count: 10 })), { id: "other", label: "Other", count: 1 }],
});
// The top bar is category-only since 24 Dec 2026 (owner: "In /jobs just keep category, no pills. For pills you would
// have to select in All Filters"), so its picker reads the TAXONOMY's categories from GET /api/jobs/job-functions, not
// the legacy catalog. Both routes are stubbed here because the drawer and the sheet still read the legacy one.
const TAXONOMY = {
  ok: true,
  categories: [
    {
      category: "Software/Internet/AI",
      jobs: 100,
      sections: [{ section: "Backend Engineering", jobs: 90, pills: [{ pill: "Backend Engineer", jobs: 50 }, { pill: "Full Stack Engineer", jobs: 40 }] }],
    },
    { category: "Healthcare", jobs: 50, sections: [{ section: "Clinical & Regulatory", jobs: 40, pills: [{ pill: "Clinical Research Associate", jobs: 12 }] }] },
    { category: "Education", jobs: 20, sections: [] },
    { category: "Construction/Trades", jobs: 10, sections: [] },
  ],
};
const taxonomyBody = () => TAXONOMY;
beforeEach(() => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (url: any) =>
      String(url).includes("/api/jobs/job-functions/count")
        ? new Response(JSON.stringify({ ok: true, count: 42 }), { status: 200 })
        : String(url).includes("/api/jobs/job-functions")
          ? new Response(JSON.stringify(taxonomyBody()), { status: 200 })
          : new Response(JSON.stringify(catalogBody()), { status: 200 })
    )
  );
});
afterEach(() => { cleanup(); vi.unstubAllGlobals(); });

describe("the section tree is a feature, not a silent fallback", () => {
  const stubRoutes = (treeResponse: () => Response) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any) => {
        if (String(url).includes("/api/jobs/job-functions")) return treeResponse();
        return new Response(JSON.stringify(catalogBody()), { status: 200 });
      })
    );
  };

  it("tells the reader when the tree degraded, and keeps the flat list usable", async () => {
    // The flag is on (no 404) and the read failed - the live shape on 22 Dec: 503 at 15.3s while the sheet silently
    // showed 23 flat pills, so a reader read "there are no sections" as the product.
    stubRoutes(() => new Response(JSON.stringify({ ok: false, error: "timeout" }), { status: 503 }));

    openDrawer();

    await waitFor(() => expect(screen.getByTestId("af-job-category-tree-degraded")).toBeTruthy());
    expect(screen.getByRole("listbox", { name: "Job function categories" })).toBeTruthy();
  });

  it("says nothing when the flag is off, because a flat list is then the product", async () => {
    stubRoutes(() => new Response(JSON.stringify({ ok: false, error: "job function filter is off" }), { status: 404 }));

    openDrawer();

    await waitFor(() => expect(screen.getByRole("listbox", { name: "Job function categories" })).toBeTruthy());
    expect(screen.queryByTestId("af-job-category-tree-degraded")).toBeNull();
  });
});

describe("every category the data can return has a label in the map", () => {
  it("no id in the picker's own value sets renders as a bare slug", () => {
    const ids = [...JOB_FUNCTION_VALUES, ...EXTRA_CATEGORY_VALUES];
    const slugs = ids.filter((id) => jobFunctionLabel(id) === id);
    expect(slugs).toEqual([]);
  });

  it("carries Writing, the id the map was missing (13 Dec)", () => {
    expect(jobFunctionLabel("writing")).toBe("Writing & Content Creation");
  });
});

describe("a selected category is labelled by the catalog, not by the hand-kept map", () => {
  const withCategory = (id: string, label: string) => () => ({
    degraded: false, approximate: false,
    categories: [{ id, label, count: 10 }, { id: "engineering", label: "Engineering & Software", count: 20 }, { id: "other", label: "Other", count: 1 }],
  });

  it("shows the catalog label for a value the hand-kept map does not carry (Writing, 13 Dec)", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(withCategory("writing", "Writing & Content Creation")()), { status: 200 })));
    openDrawer(vi.fn(), { category: "writing" });
    await waitFor(() => expect(screen.getAllByText("Writing & Content Creation").length).toBeGreaterThan(0));
    const picker = document.querySelector('[data-testid$="-picker"]') as HTMLElement;
    expect(within(picker).queryByText("writing")).toBeNull();
  });

  it("carries a category nobody has labelled yet, rather than rendering its slug", async () => {
    // The guard for the day the data introduces a category: the catalog names it, so the chip must too.
    vi.stubGlobal("fetch", vi.fn(async () => new Response(JSON.stringify(withCategory("quantum-computing", "Quantum Computing")()), { status: 200 })));
    openDrawer(vi.fn(), { category: "quantum-computing" });
    await waitFor(() => expect(screen.getAllByText("Quantum Computing").length).toBeGreaterThan(0));
    const picker = document.querySelector('[data-testid$="-picker"]') as HTMLElement;
    expect(within(picker).queryByText("quantum-computing")).toBeNull();
  });

  it("falls back to the old label when the catalog is unavailable, never to the slug", async () => {
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
    openDrawer(vi.fn(), { category: "engineering" });
    await waitFor(() => expect(screen.getAllByText("Engineering & Software").length).toBeGreaterThan(0));
  });
});

describe("canonical Job Function taxonomy", () => {
  it("every pane and group comes from the onboarding taxonomy, and every pickable value has a display label", () => {
    expect(JOB_FUNCTION_PANES.length).toBeGreaterThan(0);
    const catIds = new Set(ONBOARDING_CATEGORIES.map((c) => c.id));
    const subgroupNames = new Set(ONBOARDING_CATEGORIES.flatMap((c) => c.subgroups.map((s) => s.name)));
    for (const pane of JOB_FUNCTION_PANES) {
      expect(catIds.has(pane.id)).toBe(true);
      for (const g of pane.groups) {
        expect(subgroupNames.has(g.title)).toBe(true);
        expect(g.roles.length).toBeGreaterThan(0);
        expect(JOB_FUNCTION_VALUE_LABELS[g.value]).toBeTruthy();
      }
    }
  });

  it("subgroups with no resolvable category id are listed as unmapped and never offered", () => {
    const unmapped = UNMAPPED_JOB_FUNCTION_GROUPS.map((u) => u.subgroup).sort();
    expect(unmapped).toEqual([
      "Client Success",
      "Executive and Administrative",
      "Hardware & Embedded Systems",
      "Power & Systems",
      "Strategy & Management",
      "Technology Consulting",
    ]);
    const offeredGroups = new Set(JOB_FUNCTION_PANES.flatMap((p) => p.groups.map((g) => g.title)));
    for (const u of unmapped) expect(offeredGroups.has(u)).toBe(false);
  });

  it("labels cover every canonical value and unknown values fall back to the raw string", () => {
    for (const v of JOB_FUNCTION_VALUES) expect(jobFunctionLabel(v)).not.toBe(v);
    expect(jobFunctionLabel("engineering")).toBe("Engineering & Software");
    expect(jobFunctionLabel("something-custom")).toBe("something-custom");
  });
});

describe("JobFilterBar Job Function picker", () => {
  // Rewritten 24 Dec 2026 with the owner's design call. The bar's control was the legacy catalog writing `category`;
  // it is now the taxonomy's categories writing `job_function_category`, so the row is a taxonomy category and the
  // submitted value is that category - the column the feed actually filters on.
  it("category popover offers one row per taxonomy category; a row plus Confirm submits that category", async () => {
    const { onChange } = renderBar();
    fireEvent.click(screen.getByLabelText(/job category filter/i));
    expect(screen.getByRole("listbox", { name: "Job function categories" })).toBeTruthy();
    await waitFor(() => expect(screen.getByRole("option", { name: "Software/Internet/AI" })).toBeTruthy());
    fireEvent.click(screen.getByRole("option", { name: "Software/Internet/AI" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(onChange).toHaveBeenCalledWith(
      expect.objectContaining({ jobFunctionCategory: "Software/Internet/AI", jobFunctionSection: "", jobFunctionPill: "", category: "" })
    );
  });

  it("the sub-role panel is gone: no role pills and no second pane (owner, 9 Dec)", async () => {
    renderBar();
    fireEvent.click(screen.getByLabelText(/job category filter/i));
    expect(screen.queryByLabelText(/sub-roles/i)).toBeNull();
    expect(screen.queryByRole("button", { name: "Backend Engineer" })).toBeNull();
    await waitFor(() => expect(screen.getAllByRole("option").length).toBeGreaterThan(0));
    // One row per taxonomy category, and nothing else: the bar is category-only, so no section row and no pill row can
    // appear here. Pills live in All Filters (owner, 24 Dec 2026).
    const rows = screen.getAllByRole("option").map((o) => o.textContent);
    expect(rows).toEqual(TAXONOMY.categories.map((c) => c.category));
    // Picker-only values are still a concept the drawer carries, not the bar: pinned so the two cannot drift.
    expect(EXTRA_CATEGORY_VALUES.length).toBe(2);
    for (const v of EXTRA_CATEGORY_VALUES) expect(JOB_FUNCTION_VALUES.includes(v)).toBe(false);
  });

  it("a category row outside the big four still submits itself, and the trigger shows what is applied", async () => {
    const { onChange } = renderBar();
    fireEvent.click(screen.getByLabelText(/job category filter/i));
    await waitFor(() => expect(screen.getByRole("option", { name: "Education" })).toBeTruthy());
    fireEvent.click(screen.getByRole("option", { name: "Education" }));
    fireEvent.click(screen.getByRole("button", { name: "Confirm" }));
    expect(onChange).toHaveBeenCalledWith(expect.objectContaining({ jobFunctionCategory: "Education", category: "" }));
    cleanup();
    // The trigger reads the applied taxonomy category. `category` is no longer what the bar writes, so a legacy value
    // sitting there must not be what the trigger shows.
    renderBar(vi.fn(), { jobFunctionCategory: "Construction/Trades" } as Partial<JobFilterValues>);
    expect(screen.getByLabelText(/job category filter/i).textContent).toContain("Construction/Trades");
  });

  it("trigger and Active row chip show the canonical label, not the raw slug", () => {
    renderBar(vi.fn(), { category: "engineering" });
    expect(screen.getByLabelText(/job category filter/i).textContent).toContain("Engineering & Software");
    expect(screen.getByText("Engineering & Software")).toBeTruthy();
    expect(screen.queryByText("engineering")).toBeNull();
  });

  it("Level popover offers the full canonical list including Director / Executive", () => {
    renderBar();
    fireEvent.click(screen.getByLabelText(/level filter/i));
    expect(screen.getByText("Director / Executive")).toBeTruthy();
  });
});

describe("All Filters drawer Job Function picker and Experience band", () => {
  it("with the flag on the drawer opens the flyout, and a pill pick leaves as the pill", async () => {
    // The LIVE path. GET /api/jobs/job-functions answers 200 with the taxonomy on both production hosts, so the drawer
    // renders the two-pane flyout rather than the flat catalog list, and nothing pinned it until now - the cell below
    // covers the flag-off fallback, which production does not serve.
    //
    // A pill is the only selectable unit in the flyout, and the pick leaves as `jobFunctionPill` with no category and
    // no section: the drawer's onSelect writes what the flyout hands it, and the flyout hands it pills.
    const { onApply } = openDrawer();
    fireEvent.click(await screen.findByTestId("af-job-category-field-trigger"));
    const flyout = await screen.findByRole("dialog", { name: "Select job functions" });
    fireEvent.click(within(flyout).getByRole("button", { name: "Backend Engineer" }));
    fireEvent.click(within(flyout).getByTestId("af-job-category-confirm"));
    fireEvent.click(screen.getByText("Confirm"));
    expect(onApply).toHaveBeenCalledWith(
      expect.objectContaining({ category: "", jobFunctionCategory: "", jobFunctionSection: "", jobFunctionPill: "Backend Engineer" })
    );
  });

  it("with the flag off the picker replaces the old category select and submits the catalog's canonical id", async () => {
    // The flag-off contract, which is what this cell has always pinned: GET /api/jobs/job-functions answers 404 and
    // the drawer shows the one-level catalog list it has always shown, submitting `category`. It used to pass without
    // stubbing anything because the global stub answered that route with a legacy catalog body, which reads to the
    // hook as "no taxonomy" - so the cell was pinning the fallback by accident. Now the tree is stubbed ON for the
    // top bar's cells, this one asks for 404 explicitly and says so.
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: any) =>
        String(url).includes("/api/jobs/job-functions")
          ? new Response("", { status: 404 })
          : new Response(JSON.stringify(catalogBody()), { status: 200 })
      )
    );
    const { onApply } = openDrawer();
    expect(screen.queryByLabelText("Select job category")).toBeNull();
    await waitFor(() => expect(screen.getByRole("option", { name: "Engineering & Software" })).toBeTruthy());
    fireEvent.click(screen.getByRole("option", { name: "Engineering & Software" }));
    fireEvent.click(screen.getByText("Confirm"));
    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ category: "engineering" }));
  });

  it("category chip uses the canonical label and clears the value", () => {
    openDrawer(vi.fn(), { category: "marketing" });
    // The chips row shows the canonical label (the picker chip shows it too) and removes by name.
    expect(screen.getAllByText("Marketing & Growth").length).toBeGreaterThan(0);
    fireEvent.click(screen.getByRole("button", { name: "Remove Marketing & Growth" }));
    expect(screen.queryByRole("button", { name: "Remove Marketing & Growth" })).toBeNull();
  });

  it("Experience band sets a removable chip and Confirm carries it, matching the bar", () => {
    const { onApply } = openDrawer();
    fireEvent.click(screen.getByRole("button", { name: "3-5 Years" }));
    expect(screen.getByRole("button", { name: "Remove 3-5 Years" })).toBeTruthy();
    fireEvent.click(screen.getByText("Confirm"));
    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ experience: "3-5 Years" }));
  });

  it("Reset All returns sort to the default, matching the bar's Clear all scope", () => {
    const { onApply } = openDrawer(vi.fn(), { sort: "newest", jobType: "contract" });
    fireEvent.click(screen.getByText("Reset All"));
    fireEvent.click(screen.getByText("Confirm"));
    expect(onApply).toHaveBeenCalledWith(expect.objectContaining({ sort: "match", jobType: "" }));
  });
});
