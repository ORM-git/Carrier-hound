"use client";

import React, { useMemo, useState } from "react";
import { Search, X } from "lucide-react";
import { EXTRA_CATEGORY_VALUES, JOB_FUNCTION_PANES, jobFunctionLabel } from "@/lib/jobs/jobFunctions";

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
export default function JobFunctionPicker({
  value,
  onChange,
  idPrefix = "job-function",
}: {
  /** Currently submitted category value ("" = all). */
  value: string;
  onChange: (value: string) => void;
  idPrefix?: string;
}) {
  const [query, setQuery] = useState("");

  // One row per distinct filter value: taxonomy order first (first pane/group that offers it), then the
  // owner's six extra categories (8 Dec "option a"), which the taxonomy does not carry as subgroups.
  const options = useMemo(() => {
    const seen = new Set<string>();
    const out: Array<{ value: string; label: string }> = [];
    for (const pane of JOB_FUNCTION_PANES) {
      for (const g of pane.groups) {
        if (seen.has(g.value)) continue;
        seen.add(g.value);
        out.push({ value: g.value, label: jobFunctionLabel(g.value) });
      }
    }
    for (const v of EXTRA_CATEGORY_VALUES) {
      if (seen.has(v)) continue;
      seen.add(v);
      out.push({ value: v, label: jobFunctionLabel(v) });
    }
    return out;
  }, []);

  const q = query.trim().toLowerCase();
  const visible = q
    ? options.filter((o) => o.label.toLowerCase().includes(q) || o.value.toLowerCase().includes(q))
    : options;

  const selectedLabel = value ? jobFunctionLabel(value) : "";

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

      {/* Single category list */}
      <div className="rounded-xl border border-[#E2E8F0] bg-white overflow-hidden min-h-[280px] max-h-[340px] flex flex-col">
        <div className="flex-1 overflow-y-auto py-1.5" role="listbox" aria-label="Job function categories">
          {visible.length === 0 && (
            <p className="px-3 py-2 text-[12px] text-[#64748B]">No matching job functions.</p>
          )}
          {visible.map((opt) => {
            const active = value === opt.value;
            return (
              <button
                key={opt.value}
                type="button"
                role="option"
                aria-selected={active}
                onClick={() => onChange(active ? "" : opt.value)}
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
    </div>
  );
}
