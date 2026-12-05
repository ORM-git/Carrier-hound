"use client";

import React, { useMemo, useState } from "react";
import { Search, X } from "lucide-react";
import { JOB_FUNCTION_PANES, jobFunctionLabel } from "@/lib/jobs/jobFunctions";

/**
 * Canonical Job Function picker (owner, 5 Dec; PC surfaces): selected chip with x, a search input,
 * and a two-pane cascading dropdown — left category list, right pane with grouped sub-role pills.
 * Single-select: the search API takes one job-function value, so picking a pill replaces the
 * current pick (multi-select needs backend support and is deliberately not faked).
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
  const [activePaneId, setActivePaneId] = useState<string>(JOB_FUNCTION_PANES[0]?.id ?? "");
  const [query, setQuery] = useState("");

  const activePane = JOB_FUNCTION_PANES.find((p) => p.id === activePaneId) ?? JOB_FUNCTION_PANES[0];
  const q = query.trim().toLowerCase();
  const groups = useMemo(() => {
    if (!activePane) return [];
    if (!q) return activePane.groups;
    return activePane.groups
      .map((g) => ({ ...g, roles: g.roles.filter((r) => r.toLowerCase().includes(q)) }))
      .filter((g) => g.roles.length > 0 || g.title.toLowerCase().includes(q));
  }, [activePane, q]);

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

      {/* Two-pane cascading dropdown */}
      <div className="flex rounded-xl border border-[#E2E8F0] bg-white overflow-hidden min-h-[280px] max-h-[340px]">
        {/* Left: category list */}
        <div className="w-[190px] shrink-0 border-r border-[#E2E8F0] overflow-y-auto py-1.5" role="listbox" aria-label="Job function categories">
          {JOB_FUNCTION_PANES.map((pane) => {
            const active = pane.id === activePane?.id;
            return (
              <button
                key={pane.id}
                type="button"
                role="option"
                aria-selected={active}
                onMouseEnter={() => setActivePaneId(pane.id)}
                onClick={() => setActivePaneId(pane.id)}
                className={`w-full flex items-center justify-between px-3 py-2.5 text-left text-[13px] transition cursor-pointer ${
                  active ? "bg-[#DBEAFE] text-[#1D4ED8] font-semibold" : "text-[#0F172A] hover:bg-[#F1F5F9]"
                }`}
              >
                <span className="truncate">{pane.label}</span>
                <span aria-hidden="true" className="text-[#94A3B8]">&rsaquo;</span>
              </button>
            );
          })}
        </div>

        {/* Right: grouped sub-role pills */}
        <div className="flex-1 overflow-y-auto p-4 space-y-4" aria-label={`${activePane?.label ?? ""} sub-roles`}>
          {groups.length === 0 && (
            <p className="text-[12px] text-[#64748B]">No matching job functions.</p>
          )}
          {groups.map((g) => (
            <div key={g.title} className="space-y-2">
              <div className="text-[14px] font-bold text-[#0F172A]">{g.title}</div>
              <div className="flex flex-wrap gap-2">
                {g.roles.map((role) => {
                  const selected = value === g.value;
                  return (
                    <button
                      key={role}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => onChange(value === g.value ? "" : g.value)}
                      className={`px-3 py-1.5 rounded-lg text-[13px] transition cursor-pointer ${
                        selected
                          ? "bg-[#DBEAFE] text-[#1D4ED8] font-semibold ring-1 ring-[#93C5FD]"
                          : "bg-[#F1F5F9] text-[#0F172A] hover:bg-[#E8EEF6]"
                      }`}
                    >
                      {role}
                    </button>
                  );
                })}
              </div>
            </div>
          ))}
        </div>
      </div>
    </div>
  );
}
