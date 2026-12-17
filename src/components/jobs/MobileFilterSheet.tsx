"use client";

import { useSheetPresence } from "./hooks/useSheetPresence";
import "./sheet-motion.css";
import React, { useState, useEffect, useRef } from "react";
import {
  X,
  ChevronDown,
  ChevronUp,
  Check,
  Search,
  Lock,
  RotateCcw,
  SlidersHorizontal,
  Building,
} from "lucide-react";
import { JobFilterValues } from "./JobFilterBar";
import { useCategoryCatalog } from "./useCategoryCatalog";
import { filtersLocked } from "@/lib/jobs/filterLock";
import { readerSalaryCurrency, salaryFloorBands, salaryFloorOptionLabel } from "@/lib/salary/bands";

interface MobileFilterSheetProps {
  isOpen: boolean;
  onClose: () => void;
  filters: JobFilterValues;
  onApply: (updated: JobFilterValues) => void;
  onResetAll: () => void;
  activeCount: number;
  hiddenCount: number;
  hideHiddenJobs?: boolean;
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
  /** Paid account. Everything but the job category is locked for a guest or Free reader (owner, 14 Dec). */
  isPro?: boolean;
  /** The plan answer is not known yet: nothing is drawn locked while it is unknown (a lock that unlocks is a wrong claim). */
  planUnknown?: boolean;
  /** A tap on a locked field calls this with the field's name; the page opens the paywall. Absent = nothing locked. */
  onLockedFilterTap?: (label: string) => void;
  /** The currency the reader's salary floor is kept in (their saved salaryCurrency). Null = take the country default. */
  salaryCurrency?: string | null;
  /** The reader's saved country, so a reader who never picked a currency still gets their own bands rather than dollars. */
  readerCountryCode?: string | null;
}

export default function MobileFilterSheet({
  isOpen,
  onClose,
  filters,
  onApply,
  onResetAll,
  activeCount,
  hiddenCount,
  hideHiddenJobs = false,
  triggerRef,
  isPro = true,
  planUnknown = false,
  onLockedFilterTap,
  salaryCurrency = null,
  readerCountryCode = null,
}: MobileFilterSheetProps) {
  // The floor this reader picks is a number in THEIR money, and that number is stored and sent in the same currency
  // the label says. The six buttons used to be dollars for everyone, so an Indian reader's cheapest floor was $50k+
  // (about 42 lakh rupees) and every Indian listing left the page the moment they used it.
  const salaryBands = salaryFloorBands(readerSalaryCurrency({ salaryCurrency, countryCode: readerCountryCode }));
  const { present, exiting } = useSheetPresence(isOpen);
  const locked = filtersLocked(isPro, planUnknown) && Boolean(onLockedFilterTap);
  // The same locked row the other sheets draw: the field's own label, a lock, and a tap that opens the paywall.
  const lockedField = (label: string) => (
    <div className="space-y-2" key={label}>
      <label className="text-xs font-bold text-[#0F172A] block">{label}</label>
      <button
        type="button"
        onClick={() => onLockedFilterTap?.(label)}
        aria-label={`${label}: Pro feature`}
        className="flex w-full items-center gap-2 text-left text-[13px] text-[#94A3B8] cursor-pointer min-h-[44px]"
      >
        <Lock className="w-3.5 h-3.5 shrink-0" />
        <span>Pro feature</span>
      </button>
    </div>
  );
  const [draft, setDraft] = useState<JobFilterValues>(filters);
  // One list for every surface, read for the set this reader is looking at. The hook's contract is that the list
  // describes what the current filters would return, so it takes the same country and job type the phone panel passes.
  // A bare call offers categories that may have nothing behind the country already chosen, which is a chip landing on
  // an empty page - the defect this line of work exists to remove. The hook answers empty while it loads and when the
  // count cannot be read, and the select then offers only "All Categories" rather than a hand-kept set.
  const categoryCatalog = useCategoryCatalog({ countryCode: draft.countryCode, jobType: draft.jobType });
  const [basicExpanded, setBasicExpanded] = useState(true);

  const sheetRef = useRef<HTMLDivElement | null>(null);
  const onCloseRef = useRef(onClose);
  onCloseRef.current = onClose;
  const close = () => {
    onCloseRef.current();
    const activeDialog = Array.from(document.querySelectorAll<HTMLElement>('[role="dialog"]')).find(dialog => dialog !== sheetRef.current && !dialog.closest('[aria-hidden="true"]'));
    if (!activeDialog) triggerRef?.current?.focus();
  };

  useEffect(() => {
    if (isOpen) {
      setDraft({ ...filters, hidden: hideHiddenJobs ? false : filters.hidden });
    }
  }, [isOpen, filters, hideHiddenJobs]);

  // Trap focus, handle Escape key, and lock body overflow
  useEffect(() => {
    if (!isOpen) return;

    // Move keyboard focus into the newly opened sheet before its first Tab.
    const initial = sheetRef.current?.querySelector<HTMLElement>('button, input, select, textarea');
    initial?.focus();
    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        close();
        return;
      }
      if (e.key === "Tab" && sheetRef.current) {
        const focusable = sheetRef.current.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];

        if (e.shiftKey) {
          if (document.activeElement === first || !sheetRef.current.contains(document.activeElement)) {
            e.preventDefault();
            last?.focus();
          }
        } else {
          if (document.activeElement === last || !sheetRef.current.contains(document.activeElement)) {
            e.preventDefault();
            first?.focus();
          }
        }
      }
    };

    document.addEventListener("keydown", handleKeyDown);

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
    };
  // The latest callback is read through its ref; filter draft changes must not refocus the header.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  if (!present) return null;

  const toggleMulti = (key: "level" | "jobType" | "workModel", item: string) => {
    setDraft((prev) => {
      const current = prev[key] ? prev[key].split(",").map((s) => s.trim()).filter(Boolean) : [];
      const lower = item.toLowerCase();
      const existingIdx = current.findIndex((c) => c.toLowerCase() === lower);
      let updated: string[];
      if (existingIdx >= 0) {
        updated = current.filter((_, idx) => idx !== existingIdx);
      } else {
        updated = [...current, item];
      }
      return { ...prev, [key]: updated.join(", ") };
    });
  };

  const isSelected = (key: "level" | "jobType" | "workModel", item: string): boolean => {
    if (!draft[key]) return false;
    const current = draft[key].split(",").map((s) => s.trim().toLowerCase());
    return current.includes(item.toLowerCase());
  };

  const draftActiveCount = [
    draft.countryCode,
    draft.location,
    draft.category,
    draft.level,
    draft.jobType,
    draft.workModel,
    draft.datePosted,
    draft.salaryMin,
    draft.sourceType,
    draft.company,
    !hideHiddenJobs && draft.hidden,
  ].filter((v) => Boolean(v && v !== "all")).length;

  const handleApply = () => {
    onApply({ ...draft, hidden: hideHiddenJobs ? false : draft.hidden });
    close();
  };

  const handleResetDraft = () => {
    setDraft({
      countryCode: "",
      location: "",
      category: "",
      level: "",
      jobType: "",
      workModel: "",
      datePosted: "",
      experience: "",
      salaryMin: "",
      sourceType: "",
      company: "",
      hidden: false,
      sort: filters.sort,
    });
  };

  return (
    <div data-sheet-state={exiting ? "closing" : "open"} ref={(element) => { if (element) element.inert = exiting; }} aria-hidden={exiting || undefined}>
      {/* Backdrop */}
      <div
        className="cm-sheet-backdrop fixed inset-0 bg-[#0F172A]/60 z-[70] backdrop-blur-xs transition-opacity"
        onClick={close}
        aria-hidden="true"
      />

      {/* Bottom Sheet */}
      <div
        ref={sheetRef}
        role="dialog"
        aria-modal="true"
        aria-label="Filter positions"
        className="cm-sheet-panel fixed inset-x-0 bottom-0 max-h-[88vh] bg-white rounded-t-3xl shadow-2xl z-[71] flex flex-col font-sans"
      >
        {/* Handle bar indicator */}
        <div className="w-12 h-1.5 bg-slate-300 rounded-full mx-auto mt-3 mb-1 shrink-0" />

        {/* Sheet Header */}
        <div className="flex items-center justify-between px-5 py-3 border-b border-[#E2E8F0] shrink-0">
          <div className="flex items-center gap-2">
            <h2 className="text-base font-bold text-[#0F172A]">Filters</h2>
            {draftActiveCount > 0 && (
              <span className="px-2 py-0.5 rounded-full bg-[#2563EB] text-white text-[11px] font-bold">
                {draftActiveCount}
              </span>
            )}
          </div>

          <div className="flex items-center gap-2">
            <button
              type="button"
              onClick={handleResetDraft}
              className="text-xs font-semibold text-[#64748B] hover:text-[#0F172A] px-2 py-1 min-h-[44px] flex items-center cursor-pointer"
            >
              Reset
            </button>
            <button
              type="button"
              onClick={handleApply}
              className="h-9 px-5 rounded-full bg-[#2563EB] hover:bg-[#1D4ED8] active:bg-[#1E40AF] text-white text-xs font-bold shadow-sm transition min-h-[44px] flex items-center justify-center cursor-pointer"
            >
              Apply
            </button>
            <button
              type="button"
              onClick={close}
              aria-label="Close filter settings"
              className="w-9 h-9 min-h-[44px] min-w-[44px] rounded-full flex items-center justify-center text-[#475569] hover:text-[#0F172A] hover:bg-slate-100 transition cursor-pointer"
            >
              <X className="w-4 h-4" />
            </button>
          </div>
        </div>

        {/* Active Chips Strip */}
        {draftActiveCount > 0 && (
          <div className="flex flex-wrap items-center gap-1.5 px-5 py-2.5 bg-[#F8FAFC] border-b border-[#E2E8F0] shrink-0 text-xs">
            {draft.countryCode && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white border border-[#CBD5E1] text-[#0F172A] font-medium text-[11px]">
                <span>Country: {draft.countryCode}</span>
                <button
                  type="button"
                  onClick={() => setDraft((p) => ({ ...p, countryCode: "" }))}
                  aria-label={`Remove country ${draft.countryCode}`}
                  className="hover:text-rose-600 transition"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            {draft.category && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white border border-[#CBD5E1] text-[#0F172A] font-medium text-[11px]">
                <span>Category: {draft.category}</span>
                <button
                  type="button"
                  onClick={() => setDraft((p) => ({ ...p, category: "" }))}
                  aria-label={`Remove category ${draft.category}`}
                  className="hover:text-rose-600 transition"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            {draft.location && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white border border-[#CBD5E1] text-[#0F172A] font-medium text-[11px]">
                <span>{draft.location}</span>
                <button
                  type="button"
                  onClick={() => setDraft((p) => ({ ...p, location: "" }))}
                  aria-label={`Remove location ${draft.location}`}
                  className="hover:text-rose-600 transition"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            {draft.level &&
              draft.level.split(",").map((lvl) => (
                <span
                  key={lvl.trim()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white border border-[#CBD5E1] text-[#0F172A] font-medium text-[11px]">
                  <span>{lvl.trim()}</span>
                  <button
                    type="button"
                    onClick={() => toggleMulti("level", lvl.trim())}
                    aria-label={`Remove level ${lvl.trim()}`}
                    className="hover:text-rose-600 transition"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            {draft.jobType &&
              draft.jobType.split(",").map((jt) => (
                <span
                  key={jt.trim()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white border border-[#CBD5E1] text-[#0F172A] font-medium text-[11px]">
                  <span>{jt.trim()}</span>
                  <button
                    type="button"
                    onClick={() => toggleMulti("jobType", jt.trim())}
                    aria-label={`Remove job type ${jt.trim()}`}
                    className="hover:text-rose-600 transition"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            {draft.workModel &&
              draft.workModel.split(",").map((wm) => (
                <span
                  key={wm.trim()}
                  className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white border border-[#CBD5E1] text-[#0F172A] font-medium text-[11px]">
                  <span>{wm.trim()}</span>
                  <button
                    type="button"
                    onClick={() => toggleMulti("workModel", wm.trim())}
                    aria-label={`Remove work model ${wm.trim()}`}
                    className="hover:text-rose-600 transition"
                  >
                    <X className="w-3 h-3" />
                  </button>
                </span>
              ))}
            {draft.datePosted && draft.datePosted !== "all" && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white border border-[#CBD5E1] text-[#0F172A] font-medium text-[11px]">
                <span>{draft.datePosted}</span>
                <button
                  type="button"
                  onClick={() => setDraft((p) => ({ ...p, datePosted: "" }))}
                  aria-label="Remove date posted"
                  className="hover:text-rose-600 transition"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
            {!hideHiddenJobs && draft.hidden && (
              <span className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-white border border-[#CBD5E1] text-[#0F172A] font-medium text-[11px]">
                <span>Hidden Jobs</span>
                <button
                  type="button"
                  onClick={() => setDraft((p) => ({ ...p, hidden: false }))}
                  aria-label="Remove hidden jobs filter"
                  className="hover:text-rose-600 transition"
                >
                  <X className="w-3 h-3" />
                </button>
              </span>
            )}
          </div>
        )}

        {/* Scrollable Form Content */}
        <div className="overflow-y-auto p-5 space-y-6">
          {/* Section 1: Basic Job Criteria (Accordion) */}
          <div className="space-y-4">
            <button
              type="button"
              onClick={() => setBasicExpanded(!basicExpanded)}
              className="w-full flex items-center justify-between text-left py-2 border-b border-[#E2E8F0] cursor-pointer"
            >
              <div>
                <h3 className="text-sm font-bold text-[#0F172A]">Basic Job Criteria</h3>
                <p className="text-[11px] text-[#64748B]">Type, Model, Location, Level</p>
              </div>
              {basicExpanded ? <ChevronUp className="w-4 h-4 text-[#64748B]" /> : <ChevronDown className="w-4 h-4 text-[#64748B]" />}
            </button>

            {basicExpanded && (
              <div className="space-y-5 pt-1">
                {/* Job Type 2-column */}
                {locked ? lockedField('Job Type') : (
                <div className="space-y-2">
                  <label className="text-xs font-bold text-[#0F172A] block">Job Type</label>
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      { id: "full-time", label: "Full-time" },
                      { id: "contract", label: "Contract" },
                      { id: "part-time", label: "Part-time" },
                      { id: "internship", label: "Internship" },
                    ].map((item) => (
                      <label
                        key={item.id}
                        className={`flex items-center gap-2.5 p-3 rounded-xl border cursor-pointer transition text-xs font-semibold min-h-[44px] ${
                          isSelected("jobType", item.id)
                            ? "bg-[#EFF6FF] border-[#BFDBFE] text-[#1D4ED8]"
                            : "bg-[#F8FAFC] border-[#E2E8F0] text-[#0F172A]"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isSelected("jobType", item.id)}
                          onChange={() => toggleMulti("jobType", item.id)}
                          className="w-4 h-4 rounded text-[#2563EB] focus:ring-[#93C5FD]"
                        />
                        <span>{item.label}</span>
                      </label>
                    ))}
                  </div>
                </div>
                )}

                {/* Work Model 2-column */}
                {locked ? lockedField('Work Model') : (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-[#0F172A] block">Work Model</label>
                    <span className="text-[10px] text-[#64748B] italic">Heuristic match</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      { id: "remote", label: "Remote" },
                      { id: "hybrid", label: "Hybrid" },
                      { id: "onsite", label: "Onsite" },
                    ].map((item) => (
                      <label
                        key={item.id}
                        className={`flex items-center gap-2.5 p-3 rounded-xl border cursor-pointer transition text-xs font-semibold min-h-[44px] ${
                          isSelected("workModel", item.id)
                            ? "bg-[#EFF6FF] border-[#BFDBFE] text-[#1D4ED8]"
                            : "bg-[#F8FAFC] border-[#E2E8F0] text-[#0F172A]"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isSelected("workModel", item.id)}
                          onChange={() => toggleMulti("workModel", item.id)}
                          className="w-4 h-4 rounded text-[#2563EB] focus:ring-[#93C5FD]"
                        />
                        <span>{item.label}</span>
                      </label>
                    ))}
                  </div>
                </div>
                )}

                {/* Job Category */}
                <div className="space-y-2">
                  <label className="text-xs font-bold text-[#0F172A] block">Job Category</label>
                  <select
                    value={draft.category}
                    onChange={(e) => setDraft((p) => ({ ...p, category: e.target.value }))}
                    aria-label="Select Job Category"
                    className="w-full h-11 px-3 rounded-xl border border-[#CBD5E1] bg-white text-xs font-medium text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#93C5FD] min-h-[44px]"
                  >
                    <option value="">All Categories</option>
                    {/* The same list the desktop drawer, the popover and the phone panel read: the categories the data
                        has, with the data's own labels. This select used to carry nine hand-kept options, so the same
                        product offered one category set on a desktop and a different one on this sheet - a reader
                        here could not filter to devops, healthcare, logistics or legal at all, and five labels read
                        differently from the catalog's. A category exists when the data says it does. */}
                    {categoryCatalog.options.map((option) => (
                      <option key={option.id} value={option.id}>{option.label}</option>
                    ))}
                    {/* A filter already applied stays visible even when the catalog has not answered yet or does not
                        offer it under the current filters, so opening this sheet never silently blanks a choice. */}
                    {filters.category && !categoryCatalog.options.some((option) => option.id === filters.category) && (
                      <option value={filters.category}>{filters.category}</option>
                    )}
                  </select>
                </div>

                {/* Country & Location */}
                {locked ? lockedField('Country') : (
                <div className="space-y-2">
                  <label className="text-xs font-bold text-[#0F172A] block">Country (Indexed Filter)</label>
                  <p className="text-[11px] text-[#64748B]">Direct database country filter</p>
                  <div className="grid grid-cols-3 gap-2">
                    {[
                      { code: "", label: "Worldwide" },
                      { code: "US", label: "US" },
                      { code: "GB", label: "UK" },
                      { code: "CA", label: "Canada" },
                      { code: "DE", label: "Germany" },
                      { code: "IN", label: "India" },
                    ].map((item) => (
                      <button
                        key={item.code || "worldwide"}
                        type="button"
                        onClick={() => setDraft((p) => ({ ...p, countryCode: item.code }))}
                        className={`py-2 px-1 text-center rounded-xl border text-xs font-semibold transition cursor-pointer min-h-[44px] ${
                          (draft.countryCode || "") === item.code
                            ? "bg-[#EFF6FF] border-[#BFDBFE] text-[#1D4ED8]"
                            : "bg-[#F8FAFC] border-[#E2E8F0] text-[#0F172A]"
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                  <div className="pt-1">
                    <label className="text-xs font-semibold text-[#475569] block mb-1">City or Specific Area (Text Search)</label>
                    <div className="relative">
                      <Search className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        aria-label="City or specific area"
                        type="text"
                        placeholder="Search city or specific area..."
                        value={draft.location}
                        onChange={(e) => setDraft((p) => ({ ...p, location: e.target.value }))}
                        className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-[#CBD5E1] text-xs focus:outline-none focus:ring-2 focus:ring-[#93C5FD] min-h-[44px]"
                      />
                    </div>
                  </div>
                </div>
                )}

                {/* Experience Level 2-column */}
                {locked ? lockedField('Experience Level') : (
                <div className="space-y-2">
                  <div className="flex items-center justify-between">
                    <label className="text-xs font-bold text-[#0F172A] block">Experience Level</label>
                    <span className="text-[10px] text-[#64748B] italic">Heuristic match</span>
                  </div>
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      { id: "intern", label: "Intern / Grad" },
                      { id: "entry", label: "Entry Level" },
                      { id: "mid", label: "Mid Level" },
                      { id: "senior", label: "Senior Level" },
                      { id: "lead", label: "Staff / Lead" },
                    ].map((item) => (
                      <label
                        key={item.id}
                        className={`flex items-center gap-2.5 p-3 rounded-xl border cursor-pointer transition text-xs font-semibold min-h-[44px] ${
                          isSelected("level", item.id)
                            ? "bg-[#EFF6FF] border-[#BFDBFE] text-[#1D4ED8]"
                            : "bg-[#F8FAFC] border-[#E2E8F0] text-[#0F172A]"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isSelected("level", item.id)}
                          onChange={() => toggleMulti("level", item.id)}
                          className="w-4 h-4 rounded text-[#2563EB] focus:ring-[#93C5FD]"
                        />
                        <span>{item.label}</span>
                      </label>
                    ))}
                  </div>
                </div>
                )}

                {/* Date Posted */}
                {locked ? lockedField('Date Posted') : (
                <div className="space-y-2">
                  <label className="text-xs font-bold text-[#0F172A] block">Date Posted</label>
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      { id: "", label: "Any time" },
                      { id: "24h", label: "Past 24 hours" },
                      { id: "3d", label: "Past 3 days" },
                      { id: "7d", label: "Past week" },
                      { id: "30d", label: "Past month" },
                    ].map((item) => (
                      <button
                        key={item.id || "any"}
                        type="button"
                        onClick={() => setDraft((p) => ({ ...p, datePosted: item.id }))}
                        className={`p-3 rounded-xl border text-xs font-semibold transition text-center cursor-pointer min-h-[44px] ${
                          draft.datePosted === item.id
                            ? "bg-[#EFF6FF] border-[#BFDBFE] text-[#1D4ED8]"
                            : "bg-[#F8FAFC] border-[#E2E8F0] text-[#0F172A]"
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>
                )}

                {/* Minimum Base Salary */}
                {locked ? lockedField('Minimum Base Salary') : (
                <div className="space-y-2">
                  <label className="text-xs font-bold text-[#0F172A] block">Minimum Base Salary</label>
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      { val: "", label: "Any" },
                      ...salaryBands.amounts.map((amount) => ({
                        val: String(amount),
                        label: salaryFloorOptionLabel(amount, salaryBands.currency),
                      })),
                    ].map((item) => (
                      <button
                        key={item.val || "any-salary"}
                        type="button"
                        onClick={() => setDraft((p) => ({ ...p, salaryMin: item.val }))}
                        className={`p-2.5 rounded-xl border text-xs font-semibold transition text-center cursor-pointer min-h-[44px] ${
                          (draft.salaryMin || "") === item.val
                            ? "bg-[#EFF6FF] border-[#BFDBFE] text-[#1D4ED8]"
                            : "bg-[#F8FAFC] border-[#E2E8F0] text-[#0F172A]"
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>
                )}

                {/* Source Type */}
                {locked ? lockedField('Source Type') : (
                <div className="space-y-2">
                  <label className="text-xs font-bold text-[#0F172A] block">Source Type</label>
                  <div className="grid grid-cols-2 gap-2">
                    {[
                      { val: "", label: "All sources" },
                      { val: "ats", label: "Direct Portals" },
                      { val: "direct", label: "Employer" },
                      { val: "aggregator", label: "Aggregator" },
                    ].map((item) => (
                      <button
                        key={item.val || "all-sources"}
                        type="button"
                        onClick={() => setDraft((p) => ({ ...p, sourceType: item.val }))}
                        className={`p-2.5 rounded-xl border text-xs font-semibold transition text-center cursor-pointer min-h-[44px] ${
                          (draft.sourceType || "") === item.val
                            ? "bg-[#EFF6FF] border-[#BFDBFE] text-[#1D4ED8]"
                            : "bg-[#F8FAFC] border-[#E2E8F0] text-[#0F172A]"
                        }`}
                      >
                        {item.label}
                      </button>
                    ))}
                  </div>
                </div>
                )}

                {/* Company Filter */}
                {locked ? lockedField('Company') : (
                <div className="space-y-2">
                  <label className="text-xs font-bold text-[#0F172A] block">Company</label>
                  <div className="relative">
                    <Building className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                    <input
                      aria-label="Company"
                      type="text"
                      placeholder="e.g. Stripe, OpenAI, Linear..."
                      value={draft.company || ""}
                      onChange={(e) => setDraft((p) => ({ ...p, company: e.target.value }))}
                      className="w-full pl-9 pr-3 py-2.5 rounded-xl border border-[#CBD5E1] text-xs focus:outline-none focus:ring-2 focus:ring-[#93C5FD] min-h-[44px]"
                    />
                  </div>
                </div>
                )}
              </div>
            )}
          </div>



          {/* Section 3: Hidden Positions Toggle (Pro-only: locked for a guest or Free reader, owner 14 Dec) */}
          {!hideHiddenJobs && (locked ? lockedField("View Hidden Positions") : <div className="p-4 rounded-2xl border border-[#E2E8F0] bg-[#F8FAFC] flex items-center justify-between">
            <div>
              <p className="text-xs font-bold text-[#0F172A]">View Hidden Positions</p>
              <p className="text-[10px] text-[#64748B]">
                {hiddenCount > 0 ? `${hiddenCount} jobs currently hidden` : "No jobs hidden yet"}
              </p>
            </div>
            <button
              type="button"
              onClick={() => setDraft((p) => ({ ...p, hidden: !p.hidden }))}
              role="switch"
              aria-checked={draft.hidden}
              aria-label="View Hidden Positions"
              className={`w-12 h-6 rounded-full transition-colors relative cursor-pointer min-h-[24px] ${
                draft.hidden ? "bg-[#2563EB]" : "bg-slate-300"
              }`}
            >
              <span
                className={`block w-5 h-5 rounded-full bg-white shadow-xs transition-transform transform ${
                  draft.hidden ? "translate-x-6" : "translate-x-1"
                }`}
              />
            </button>
          </div>)}
        </div>
      </div>
    </div>
  );
}
