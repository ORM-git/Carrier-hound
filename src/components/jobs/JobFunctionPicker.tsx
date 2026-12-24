"use client";

import React, { useMemo, useState } from "react";
import { ChevronDown, ChevronRight, Search, X } from "lucide-react";
import { jobFunctionLabel } from "@/lib/jobs/jobFunctions";
import { useCategoryCatalog } from "./useCategoryCatalog";
import { useJobFunctionCatalog } from "./useJobFunctionCatalog";
import { SETTLE_BOUND_MS } from "@/lib/jobs/feedBootstrapGate";
import { useSettlesAfter } from "@/lib/ui/useSettlesAfter";
import { phCapture } from "@/lib/analytics/posthog";

/**
 * Who the reader is, as the page resolved it from the server's own answer. "unknown" is its own state on purpose: a
 * plan read that failed is not evidence that the reader is Free, and the two must not be counted together.
 */
export type CategoryTier = "guest" | "free" | "paid" | "unknown";

/**
 * Which surface the picker is sitting on. The demo route re-exports the feed's page, so the path is the only thing
 * that says which one the reader is looking at; deriving it here means every surface that mounts the picker reports
 * itself, including the ones added later, without each having to remember to pass a prop.
 */
function pickerSurface(): "demo" | "feed" {
  return typeof window !== "undefined" && window.location.pathname.startsWith("/demo") ? "demo" : "feed";
}

/**
 * The number beside a category, section or pill. The route serves the definition with no counts when its snapshot row
 * cannot be read, and an unknown count shows nothing: a "0" would tell the reader the option is empty.
 */
function JobCount({ jobs }: { jobs?: number }) {
  if (typeof jobs !== "number") return null;
  return <span className="ml-1 text-[11px] text-[#94A3B8]">{jobs.toLocaleString()}</span>;
}

/**
 * Canonical Job Function picker (owner, 5 Dec; PC surfaces): selected chip with x, a search input,
 * and a single-select category list.
 *
 * Owner, 9 Dec ("ye wala part hata do"): the right-hand sub-role panel is gone. The list now offers
 * one row per category the search API can actually filter on, labelled with the same canonical names
 * the trigger and chips use. Every value the old right pane could submit is still reachable: the
 * onboarding panes that carried two values (Software/Internet/AI -> engineering + ai, Product ->
 * product + design, Human Resource/Administrative/Legal -> hr + legal) appear as separate rows
 * instead of needing a second pane to choose between them. Role names are no longer hardcoded here;
 * the taxonomy in src/lib/jobs/jobFunctions.ts stays the single source of the values.
 *
 * Single-select: the search API takes one job-function value, so picking a row replaces the current
 * pick (multi-select needs backend support and is deliberately not faked).
 * CM blue instead of the reference's teal.
 */
/** A selection in the job-function taxonomy: category, and the section or pill under it when one was picked. */
export type JobFunctionSelection = { category: string; section?: string | null; pill?: string | null };

export default function JobFunctionPicker({
  value,
  onChange,
  idPrefix = "job-function",
  tier = "unknown",
  onSelect,
  selection,
}: {
  /** Currently submitted category value ("" = all). */
  value: string;
  onChange: (value: string) => void;
  idPrefix?: string;
  /**
   * Owner, 18 Dec 2026: choosing a category produced no event at all, so a pageview funnel read the chooser as zero -
   * the pageview effect keys on pathname and ignores query-only churn, by design. The pick is the funnel's first
   * interactive step, so it is captured where the selection commits, which is here, and not at each call site.
   */
  tier?: CategoryTier;
  /**
   * Called with the full selection when the reader picks a section or a pill, and with the category alone when they
   * pick a category. When this is absent the picker behaves exactly as it did before the sheet existed: one level,
   * onChange with the category id. That keeps every existing call site and test honest while the flag is off.
   */
  onSelect?: (selection: JobFunctionSelection | null) => void;
  /** The selection currently applied, so the tree opens on it. Ignored without onSelect. */
  selection?: JobFunctionSelection | null;
}) {
  const [query, setQuery] = useState("");

  // One row per category the data actually has, labelled by the data (GET /api/jobs/categories). Owner report,
  // 12 Dec: the drawer offered 18 categories and none was Data, while the feed's top card was tagged Data, and the
  // phone panel offered a different 18. The taxonomy-derived list is gone from this component on purpose: two
  // hand-kept lists had already drifted from the data and from each other.
  const { options, loading, degraded, retry } = useCategoryCatalog();
  // Sections and pills. `enabled` is false unless the server flag is on, and then this picker renders the taxonomy
  // tree instead of the one-level category list: 18 Dec, "same sections, labels, order, pills" on both surfaces.
  const tree = useJobFunctionCatalog();
  const [openCategory, setOpenCategory] = useState<string | null>(selection?.category ?? null);
  const [openSection, setOpenSection] = useState<string | null>(selection?.section ?? null);
  // A catalog read that never answers must not leave the list saying "Loading categories..." for ever.
  const loadingSettled = useSettlesAfter(Boolean(loading), SETTLE_BOUND_MS);

  const q = query.trim().toLowerCase();
  // A reader types "data" and expects "Data & Analytics" back, so the label is what the search reads; the id is
  // matched too, because the id is what the filter submits.
  const visible = q
    ? options.filter((o) => o.label.toLowerCase().includes(q) || o.id.toLowerCase().includes(q))
    : options;

  // The selected value's label comes from the catalog first: the catalog is what the data says the category is
  // called, and jobFunctionLabel only knows the values the UI has labelled by hand. Owner-visible symptom, 13 Dec:
  // selecting Writing showed the raw slug "writing" in the chip while the list beside it said "Writing & Content
  // Creation". The fallback direction matters - a failed catalog fetch degrades to the old labels, never to a slug.
  const selectedLabel = value ? (options.find((o) => o.id === value)?.label ?? jobFunctionLabel(value)) : "";

  return (
    <div className="space-y-2" data-testid={`${idPrefix}-picker`}>
      {/* Selected value chip with x (same pattern as the reference) */}
      {value && (
        <div className="flex flex-wrap items-center gap-1.5">
          <span className="inline-flex items-center gap-1.5 pl-3 pr-1.5 py-1 rounded-lg bg-[#DBEAFE] text-[#1D4ED8] text-[13px] font-semibold">
            {selectedLabel}
            <button
              type="button"
              onClick={() => onChange("")}
              aria-label={`Clear job function ${selectedLabel}`}
              className="w-6 h-6 inline-flex items-center justify-center rounded-md hover:bg-[#BFDBFE] transition cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </span>
        </div>
      )}

      {/* Search input */}
      <div className="relative">
        <Search className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
        <input
          id={`${idPrefix}-search`}
          aria-label="Search job functions"
          type="text"
          placeholder="Please select/enter your expected job function"
          value={query}
          onChange={(e) => setQuery(e.target.value)}
          className="w-full pl-9 pr-3 py-2.5 rounded-lg bg-[#F1F5F9] text-[13px] text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#93C5FD]"
        />
      </div>

      {/* The flag is on but the read failed: the flat list below is a fallback, not the feature, and a reader must not
          read "no sections anywhere" as the product. Flag off answers 404 and says nothing. */}
      {tree.degraded && (
        <p className="px-1 text-[11px] text-[#B45309]" data-testid={`${idPrefix}-tree-degraded`}>
          Sections and pills aren&apos;t available right now. Categories still work.
        </p>
      )}

      {/* The taxonomy tree: category, then its sections, then their pills. Rendered only when the server flag is on and
          the caller asked for the full selection; otherwise the one-level list below is exactly what shipped before. */}
      {onSelect && tree.enabled ? (
        <div
          className="rounded-xl border border-[#E2E8F0] bg-white overflow-hidden min-h-[280px] max-h-[340px] flex flex-col"
          data-testid={`${idPrefix}-tree`}
        >
          <div className="flex-1 overflow-y-auto py-1.5" role="tree" aria-label="Job function sections and pills">
            {tree.categories.length === 0 && (
              <p className="px-3 py-2 text-[12px] text-[#64748B]">Loading job functions...</p>
            )}
            {tree.categories
              .filter((cat) => {
                if (!q) return true;
                if (cat.category.toLowerCase().includes(q)) return true;
                return cat.sections.some(
                  (sec) =>
                    sec.section.toLowerCase().includes(q) ||
                    sec.pills.some((pill) => pill.pill.toLowerCase().includes(q))
                );
              })
              .map((cat) => {
                const catOpen = openCategory === cat.category || Boolean(q);
                const catActive = selection?.category === cat.category && !selection?.section;
                return (
                  <div key={cat.category}>
                    <div className={`flex items-center ${catActive ? "bg-[#DBEAFE]" : ""}`}>
                      <button
                        type="button"
                        onClick={() => {
                          setOpenCategory(catOpen ? null : cat.category);
                          setOpenSection(null);
                        }}
                        aria-label={catOpen ? `Collapse ${cat.category}` : `Expand ${cat.category}`}
                        aria-expanded={catOpen}
                        className="px-2 py-2.5 text-[#64748B] hover:text-[#0F172A] cursor-pointer"
                      >
                        {catOpen ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
                      </button>
                      <button
                        type="button"
                        onClick={() => {
                          phCapture("category_selected", { category: cat.category, surface: pickerSurface(), tier });
                          onSelect({ category: cat.category, section: null, pill: null });
                        }}
                        className={`flex-1 px-1 py-2.5 text-left text-[13px] transition cursor-pointer ${
                          catActive ? "text-[#1D4ED8] font-semibold" : "text-[#0F172A] hover:bg-[#F1F5F9]"
                        }`}
                      >
                        <span className="truncate">{cat.category}</span>
                        <JobCount jobs={cat.jobs} />
                      </button>
                    </div>

                    {catOpen &&
                      cat.sections
                        .filter((sec) => {
                          if (!q) return true;
                          // A search narrows to what matched: the category by name, the section by name, or the pill by
                          // name. A section that matches by name keeps all its pills, so picking a sibling is still one
                          // click; a section reached only through a pill shows only the pills that matched.
                          return (
                            cat.category.toLowerCase().includes(q) ||
                            sec.section.toLowerCase().includes(q) ||
                            sec.pills.some((pill) => pill.pill.toLowerCase().includes(q))
                          );
                        })
                        .map((sec) => {
                        const catMatchesByName = cat.category.toLowerCase().includes(q);
                        const secMatchesByName = sec.section.toLowerCase().includes(q);
                        const visiblePills =
                          !q || catMatchesByName || secMatchesByName
                            ? sec.pills
                            : sec.pills.filter((pill) => pill.pill.toLowerCase().includes(q));
                        const secOpen = openSection === sec.section || Boolean(q);
                        const secActive = selection?.category === cat.category && selection?.section === sec.section && !selection?.pill;
                        return (
                          <div key={`${cat.category}|${sec.section}`}>
                            <div className={`flex items-center pl-6 ${secActive ? "bg-[#DBEAFE]" : ""}`}>
                              <button
                                type="button"
                                onClick={() => setOpenSection(secOpen ? null : sec.section)}
                                aria-label={secOpen ? `Collapse ${sec.section}` : `Expand ${sec.section}`}
                                aria-expanded={secOpen}
                                disabled={sec.pills.length === 0}
                                className="px-2 py-2 text-[#64748B] hover:text-[#0F172A] cursor-pointer disabled:opacity-30 disabled:cursor-default"
                              >
                                {secOpen ? <ChevronDown className="w-3 h-3" /> : <ChevronRight className="w-3 h-3" />}
                              </button>
                              <button
                                type="button"
                                onClick={() => onSelect({ category: cat.category, section: sec.section, pill: null })}
                                className={`flex-1 px-1 py-2 text-left text-[12.5px] transition cursor-pointer ${
                                  secActive ? "text-[#1D4ED8] font-semibold" : "text-[#334155] hover:bg-[#F1F5F9]"
                                }`}
                              >
                                <span className="truncate">{sec.section}</span>
                                <JobCount jobs={sec.jobs} />
                              </button>
                            </div>
                            {secOpen &&
                              visiblePills.map((pill) => {
                                const pillActive =
                                  selection?.category === cat.category &&
                                  selection?.section === sec.section &&
                                  selection?.pill === pill.pill;
                                return (
                                  <button
                                    key={`${cat.category}|${sec.section}|${pill.pill}`}
                                    type="button"
                                    role="treeitem"
                                    aria-selected={pillActive}
                                    onClick={() => onSelect({ category: cat.category, section: sec.section, pill: pill.pill })}
                                    className={`w-full pl-12 pr-3 py-2 text-left text-[12.5px] transition cursor-pointer ${
                                      pillActive ? "bg-[#DBEAFE] text-[#1D4ED8] font-semibold" : "text-[#0F172A] hover:bg-[#F1F5F9]"
                                    }`}
                                  >
                                    <span className="truncate">{pill.pill}</span>
                                    <JobCount jobs={pill.jobs} />
                                  </button>
                                );
                              })}
                          </div>
                        );
                      })}
                  </div>
                );
              })}
          </div>
        </div>
      ) : (
      <div className="rounded-xl border border-[#E2E8F0] bg-white overflow-hidden min-h-[280px] max-h-[340px] flex flex-col">
        <div className="flex-1 overflow-y-auto py-1.5" role="listbox" aria-label="Job function categories">
          {visible.length === 0 && (
            <p className="px-3 py-2 text-[12px] text-[#64748B]" data-testid={`${idPrefix}-empty`}>
              {degraded || (loading && loadingSettled) ? (
                <>
                  Categories are unavailable right now.{" "}
                  {/* Owner's screenshot, 20 Dec: this sentence on the funnel's first step with nothing to press. The
                      read that produced it is a moment (a failed count), so the reader gets the one action that costs
                      nothing - ask again - instead of a reload. */}
                  <button
                    type="button"
                    data-testid={`${idPrefix}-categories-retry`}
                    onClick={retry}
                    className="font-semibold text-[#2563EB] underline underline-offset-2 hover:text-[#1D4ED8] cursor-pointer rounded focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
                  >
                    Try again
                  </button>
                </>
              ) : loading ? (
                "Loading categories..."
              ) : (
                "No matching job functions."
              )}
            </p>
          )}
          {visible.map((opt) => {
            const active = value === opt.id;
            return (
              <button
                key={opt.id}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => {
                  // Clearing the pick is not a selection: it takes the reader back to "all", which is the absence of
                  // this step rather than a category chosen.
                  if (active) {
                    onChange("");
                    return;
                  }
                  // The id, never the label: the label is display text and can change, the id is what the filter
                  // submits. No free text and nothing about the reader beyond the tier the page already resolved.
                  phCapture("category_selected", { category: opt.id, surface: pickerSurface(), tier });
                  onChange(opt.id);
                }}
                className={`w-full px-3 py-2.5 text-left text-[13px] transition cursor-pointer ${
                  active ? "bg-[#DBEAFE] text-[#1D4ED8] font-semibold" : "text-[#0F172A] hover:bg-[#F1F5F9]"
                }`}
              >
                <span className="truncate">{opt.label}</span>
              </button>
            );
          })}
        </div>
      </div>
      )}
    </div>
  );
}
