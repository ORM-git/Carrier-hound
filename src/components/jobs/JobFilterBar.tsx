"use client";

import { jobFunctionChips } from "@/lib/jobs/jobFunctionChips";
import React, { useState, useEffect, useRef, useCallback, useId } from "react";
import { SUPPORTED_COUNTRIES } from "@/lib/countries";
import type { CountryOptionWithCount } from "@/lib/jobs/countryCatalog";
import { TRUSTED_CITIES } from "@/lib/geo/cities";
import { normaliseLocationInput } from "@/lib/jobs/locationFilter";
import type { ExplicitYears } from "@/lib/jobs/requiredYears";
import {
  MapPin,
  Briefcase,
  TrendingUp,
  Clock,
  Globe,
  Calendar,
  Building,
  Award,
  Lock,
  SlidersHorizontal,
  ArrowUpDown,
  ChevronDown,
  X,
  Check,
  Search,
  RotateCcw,
  Sparkles,
} from "lucide-react";
import JobFunctionPicker, { type CategoryTier } from "@/components/jobs/JobFunctionPicker";
import { filtersLocked } from "@/lib/jobs/filterLock";
import { categoryPickLabel } from "@/lib/jobs/jobFunctions";
import { salaryFloorLadder } from "@/lib/jobs/filterValueLabels";
import { EXPERIENCE_LEVEL_LABELS } from "@/lib/jobs/experienceLevels";
import {
  DATE_POSTED_FILTER_LABELS,
  JOB_TYPE_FILTER_LABELS,
  SOURCE_TYPE_FILTER_LABELS,
  WORK_MODEL_FILTER_LABELS,
  filterValueLabel,
  filterValuesLabel,
  salaryFloorLabel,
} from "@/lib/jobs/filterValueLabels";

export interface JobFilterValues {
  countryCode?: string; // ISO 2-letter country code (US, GB, CA, DE, IN)
  location: string; // City or area text search
  category: string; // Job Category
  /**
   * Jobright job function (18 Dec structure: category, section, pill). Optional and defaulting to empty, so a URL
   * written before this existed carries none of them and behaves exactly as it did. A URL carrying a pill that no
   * longer exists degrades to its section: the API applies pill and section together, and the relaxation ladder's
   * next rung drops the pill and keeps the section, so the reader never lands on an empty list.
   */
  jobFunctionCategory?: string;
  jobFunctionSection?: string;
  jobFunctionPill?: string;
  level: string; // Seniority Level heuristic (multi-select, comma-separated)
  jobType: string; // Job Type (multi-select, comma-separated)
  workModel: string; // Work Model heuristic (Remote, Hybrid, Onsite)
  datePosted: string; // Any time, 24h, 7d, 30d
  salaryMin?: string | number;
  sourceType?: string;
  company?: string;
  experience?: string; // GAP: unindexed in DB; omitted from active search predicates
  // Repeatable list filters (excludeTitle / includeCompany / excludeCompany). Sent only when the owner
  // flag NEXT_PUBLIC_ENFORCE_SAVED_FEED_CONSTRAINTS is on (see feedConstraints.ts).
  excludedTitles?: string[];
  includedCompanies?: string[];
  excludedCompanies?: string[];
  /** Explicit required-years choice (inherit | any | range). Adapter in jobs/page + service; control owned by the drawer. */
  requiredYears?: ExplicitYears;
  /** Set by a sheet's own Clear all, for that Apply only: the reader takes the saved values off too, seen or not. */
  clearedAll?: boolean;
  sort: "match" | "newest";
}

interface JobFilterBarProps {
  filters: JobFilterValues;
  /** The keyword in the search box. Not part of JobFilterValues because it is applied by the feed query,
   *  not by a filter control, but it is a filter the user set and the strip has to show it. */
  search?: string;
  /** Clears the search box from the strip's chip. Kept separate from onChange so the keyword never
   *  becomes part of the filter payload. */
  onClearSearch?: () => void;
  onChange: (updated: Partial<JobFilterValues>) => void;
  /**
   * The filters the rows on screen were actually fetched with, set only while the reader's newest filter is still
   * loading. The strip names THESE, so old rows are never labelled with a filter they were not fetched with, and a
   * trailing "Updating results..." pill says what is happening. Absent means the strip is in step and reads `filters`.
   */
  appliedFilters?: JobFilterValues | null;
  onClearAll: () => void;
  activeCount: number;
  onOpenAllFilters: () => void;
  onOpenMobileFilters: () => void;
  isMobileFiltersOpen: boolean;
  mobileFiltersTriggerRef: React.Ref<HTMLButtonElement>;
  allFiltersTriggerRef?: React.Ref<HTMLButtonElement>;
  hasConfirmedResume: boolean;
  /** Owner, 6 Dec: the company filter is paid-only (it unmasks a locked employer). False shows a lock. */
  isPro?: boolean;
  /** The plan answer is not known yet: a Pro-only control is silent rather than shown locked. */
  planUnknown?: boolean;
  /**
   * Owner, 14 Dec: a guest or Free reader may use the category filter and nothing else. Supplied by the page, which
   * owns the paywall: a tap on any other filter calls this with the filter's name and the paywall opens. Absent means
   * nothing is locked, so the bar never draws a lock it cannot act on - a locked control that ignores a tap is the
   * bug this replaces.
   */
  onLockedFilterTap?: (label: string) => void;
  /**
   * Onboarding/saved values shown as pre-selected on these controls only. They are NOT in `filters`: they are
   * not sent as hard filters, not counted, and not listed as active filter pills. Saved values rank the
   * Recommended feed; selecting here and confirming makes it an explicit strict filter.
   *
   * Row 205: `datePosted` is the exception, and it is why the type carries it. The saved window does not rank - the
   * request applies the STRICTER of the bar's window and the saved one (service.ts:828) - so the page supplies the
   * window the request actually applies, the same value its Current filters panel prints, and supplies nothing when
   * the request applies none. The control cannot derive that from `filters`, which is the session's own value.
   */
  savedDisplay?: Partial<Pick<JobFilterValues, "countryCode" | "jobType" | "workModel" | "datePosted">>;
  /**
   * The saved preferences the Current filters panel lists, in the panel's own words (`["Country (saved)", "IN"]`).
   * Live walk, 23 Dec: with saved Country, Job type and Work model narrowing the feed beside one search term, the
   * Active row named only `Search: zzqqxxv` - three filters were narrowing the list and the bar a reader looks at
   * did not name them. Supplied by the page from the same derivation the panel uses, so the two surfaces cannot
   * disagree again. They are read-only here: a saved preference is not a session filter and is not cleared by
   * clearing the session.
   */
  savedFilterRows?: Array<[string, string]>;
  /** The reader's tier as the page resolved it, carried onto category_selected so the funnel can split the step. */
  categoryTier?: CategoryTier;
  /**
   * The currency the salary floor is read in, resolved by the page (request, then profile, then country, then USD).
   * Owner-reported 18 Dec 2026: an INR profile was shown a USD slider and the number was sent as dollars.
   */
  salaryCurrency?: string | null;
}

// Format multi-select label with (+N) extra count
function formatMultiLabel(val: string, defaultLabel: string, labels?: Record<string, string>): { label: string; extra: number } {
  if (!val || val === "all") return { label: defaultLabel, extra: 0 };
  const items = val.split(",").map((s) => s.trim()).filter(Boolean);
  if (items.length === 0) return { label: defaultLabel, extra: 0 };
  const first = labels ? filterValueLabel(labels, items[0]) : items[0];
  const extra = items.length - 1;
  return { label: first, extra };
}

export default function JobFilterBar({
  filters,
  appliedFilters = null,
  search,
  onClearSearch,
  onChange,
  onClearAll,
  activeCount,
  onOpenAllFilters,
  onOpenMobileFilters,
  isMobileFiltersOpen,
  mobileFiltersTriggerRef,
  allFiltersTriggerRef,
  hasConfirmedResume,
  isPro = true,
  planUnknown = false,
  onLockedFilterTap,
  savedDisplay,
  savedFilterRows = [],
  categoryTier,
  salaryCurrency,
}: JobFilterBarProps) {
  // Every filter except the Function/Role chip is locked for a guest or a Free reader (owner, 14 Dec). The locked
  // chips keep the lock look they already had and become buttons, so the tap lands on the paywall instead of nowhere.
  const locked = filtersLocked(isPro, planUnknown) && Boolean(onLockedFilterTap);
  // The strip reads the applied filters while a newer pick is loading. The controls above keep reading `filters`,
  // so the pick the reader just made is visible where they made it and the strip stays honest about the rows.
  const chipFilters = appliedFilters ?? filters;
  // One ladder for the slider, the chip and the aria text, so the range a reader sees is the range they can pick in.
  const salaryLadder = salaryFloorLadder(salaryCurrency);
  // `tourAnchor` marks the one locked chip the tour points at. The filters step used to anchor on the All Filters
  // BUTTON, and a free reader never gets that button - the lock replaces it with this chip - so the step silently
  // dropped out at desktop width while the phone, whose Filters button is never locked, kept five steps. Owner, 14 Dec:
  // "filters ko chor diya tumne wo filters bhi dikhao". The anchor now follows the control wherever it renders.
  const lockedChip = (label: string, ariaLabel: string, tourAnchor = false) => (
    <button
      type="button"
      onClick={() => onLockedFilterTap?.(label)}
      aria-label={ariaLabel}
      {...(tourAnchor ? { "data-tour": "tour-filters" } : {})}
      title={`${label} is a Pro feature`}
      className="h-8 px-2 relative before:absolute before:content-[''] [@media(pointer:coarse)]:before:-inset-y-[6px] [@media(pointer:coarse)]:before:-inset-x-1 lg:px-2.5 rounded-lg border text-[13px] font-medium inline-flex items-center gap-1 sm:gap-1.5 shadow-2xs shrink-0 whitespace-nowrap bg-white border-[#CBD5E1] text-[#94A3B8] cursor-pointer hover:bg-[#F1F5F9] active:scale-95 transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
    >
      <Lock className="w-3.5 h-3.5 text-[#94A3B8] shrink-0" />
      <span className="whitespace-nowrap">{label}</span>
    </button>
  );
  // The sort trigger names the sort that is ON (audit, 13 Dec: it kept reading "Recommended" after Most recent was
  // chosen, while its aria-label read "Sort by Recommended: Most recent" - the control disagreed with itself).
  const sortTriggerLabel = filters.sort === "newest" ? "Most recent" : "Recommended";

  // The country list comes from the data (owner, 14 Dec): /api/jobs/countries returns every country that has
  // active jobs, most first, with its count. Until it answers - or if it fails - the static list keeps the control
  // working exactly as before, without counts.
  const [liveCountries, setLiveCountries] = useState<CountryOptionWithCount[] | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch("/api/jobs/countries")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!cancelled && Array.isArray(d?.countries) && d.countries.length) setLiveCountries(d.countries); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, []);
  const countryChoices: CountryOptionWithCount[] = liveCountries && liveCountries.length
    ? liveCountries
    : SUPPORTED_COUNTRIES.filter((c) => c.code).map((c) => ({ code: c.code, name: c.name, count: null }));

  // Popover state
  const [activePopover, setActivePopover] = useState<string | null>(null);

  /**
   * What the category trigger prints, and what makes it look applied.
   *
   * The bar's control is category-only since 24 Dec 2026 and writes `jobFunctionCategory`, the taxonomy's own
   * category string - which is also the label the flyout's left column prints, so it is shown verbatim rather than
   * through `categoryPickLabel`. A value still sitting in `category` is the older vocabulary and is only read when no
   * taxonomy category is applied, so a filter the bar no longer writes cannot decide what the trigger says.
   */
  const appliedCategoryLabel = filters.jobFunctionCategory || (filters.category ? categoryPickLabel(filters.category) : "");
  const [draftFilters, setDraftFilters] = useState<JobFilterValues>(filters);
  const cityInputId = useId();
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const triggerRefs = useRef<Record<string, HTMLButtonElement | null>>({});

  // Sync draft whenever opening a popover
  const handleOpenPopover = (id: string) => {
    if (activePopover === id) {
      setActivePopover(null);
    } else {
      setDraftFilters({ ...shown });
      setActivePopover(id);
    }
  };

  // Row 120: the saved floor can arrive while Min Salary is open. The draft was copied before it, so the control read
  // "Any salary" and Confirm wrote that over the saved floor. A floor the reader already picked in the draft stays.
  useEffect(() => {
    setDraftFilters((prev) => (prev.salaryMin || !filters.salaryMin ? prev : { ...prev, salaryMin: filters.salaryMin }));
  }, [filters.salaryMin]);

  const handleClosePopover = useCallback(() => {
    const prev = activePopover;
    setActivePopover(null);
    if (prev && triggerRefs.current[prev]) {
      triggerRefs.current[prev]?.focus();
    }
  }, [activePopover]);

  // Handle outside click and Escape key for popovers
  useEffect(() => {
    if (!activePopover) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        handleClosePopover();
      }
    };

    const handleClickOutside = (e: MouseEvent) => {
      if (popoverRef.current && !popoverRef.current.contains(e.target as Node)) {
        // Check if click was on the trigger button
        const isTrigger = Object.values(triggerRefs.current).some(
          (btn) => btn && btn.contains(e.target as Node)
        );
        if (!isTrigger) {
          handleClosePopover();
        }
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("mousedown", handleClickOutside);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("mousedown", handleClickOutside);
    };
  }, [activePopover, handleClosePopover]);

  // Popover Confirm / Reset handlers
  const handleConfirm = (patch: Partial<JobFilterValues>) => {
    onChange(patch);
    handleClosePopover();
  };

  const handleReset = (key: keyof JobFilterValues, defaultValue: any) => {
    setDraftFilters((prev) => ({ ...prev, [key]: defaultValue }));
  };

  // Helper for multi-select array in draft state
  const toggleMultiSelect = (key: "level" | "jobType" | "workModel", item: string) => {
    setDraftFilters((prev) => {
      const current = prev[key] ? prev[key].split(",").map((s) => s.trim()).filter(Boolean) : [];
      const lowerItem = item.toLowerCase();
      const existingIdx = current.findIndex((c) => c.toLowerCase() === lowerItem);
      let updated: string[];
      if (existingIdx >= 0) {
        updated = current.filter((_, idx) => idx !== existingIdx);
      } else {
        updated = [...current, item];
      }
      return { ...prev, [key]: updated.join(", ") };
    });
  };

  const isSelectedInMulti = (key: "level" | "jobType" | "workModel", item: string): boolean => {
    if (!draftFilters[key]) return false;
    const current = draftFilters[key].split(",").map((s) => s.trim().toLowerCase());
    return current.includes(item.toLowerCase());
  };

  // Job Function values come from the canonical picker taxonomy (src/lib/jobs/jobFunctions.ts),
  // shared with the All Filters drawer so both surfaces submit and label the same values.

  // Controls show an explicit (manual/URL) value first, else the saved preference. An explicit location text also
  // wins over the saved country (otherwise opening/Confirm would submit both and make the saved country strict).
  const savedKeys = (["countryCode", "jobType", "workModel", "datePosted"] as const).filter((k) => !filters[k] && savedDisplay?.[k] && !(k === "countryCode" && filters.location));
  const shown: JobFilterValues = { ...filters };
  for (const k of savedKeys) shown[k] = savedDisplay![k] as string;
  const isSaved = (k: "countryCode" | "jobType" | "workModel" | "datePosted") => savedKeys.includes(k);
  const savedTitle = "From your saved preferences. It ranks your results; confirm it to filter strictly.";
  // Row 205: the saved date window is not a ranking hint - it narrows the list - so the control does not borrow the
  // sentence above, whose second clause would be false on it. This is the first clause of that same sentence.
  const savedAppliedTitle = "From your saved preferences.";

  const cityText = normaliseLocationInput(draftFilters.location);
  // Only new, recognizable prefixes need completion. Keep existing and unlisted free-text places valid.
  const citySuggestions = activePopover === "location" && cityText.length >= 3 && !cityText.includes(",") &&
    cityText !== normaliseLocationInput(filters.location) &&
    !TRUSTED_CITIES.some((city) => [city.name, ...(city.aliases ?? [])].some((name) => normaliseLocationInput(name) === cityText))
    ? TRUSTED_CITIES.flatMap((city) => {
        const match = [city.name, ...(city.aliases ?? [])].find((name) => normaliseLocationInput(name).startsWith(cityText));
        if (!match) return [];
        const label = match === city.name ? match : match.replace(/(^|\s)\p{L}/gu, (letter) => letter.toUpperCase());
        return [{ id: city.id, label, country: city.countryCode }];
      }).slice(0, 5)
    : [];
  const incompleteCity = citySuggestions.length > 0;

  // Formatted labels for chips
  const levelInfo = formatMultiLabel(filters.level, "Level", EXPERIENCE_LEVEL_LABELS);
  const jobTypeInfo = formatMultiLabel(shown.jobType, "Job type", JOB_TYPE_FILTER_LABELS);
  const workModelInfo = formatMultiLabel(shown.workModel, "Work model", WORK_MODEL_FILTER_LABELS);

  return (
    <div className="sticky top-[56px] z-tk-sticky py-1.5 sm:py-0 bg-[#F8FAFC]/95 lg:bg-slate-100/95 backdrop-blur-xs space-y-2">
      {/* =================================================================== */}
      {/* 1. MOBILE FILTER ROW (< 768px)                                      */}
      {/* =================================================================== */}
      <div data-testid="mobile-reference-filters" className="flex md:hidden items-center justify-between w-full gap-2 px-1">
        <button
          ref={mobileFiltersTriggerRef}
          type="button"
          data-tour="tour-filters"
          onClick={onOpenMobileFilters}
          aria-expanded={isMobileFiltersOpen}
          aria-label="Open filter settings"
          className="inline-flex items-center gap-2 px-3.5 py-2 min-h-[44px] rounded-full border border-[#CBD5E1] bg-white text-[#0F172A] text-xs font-bold transition hover:bg-[#F1F5F9] active:scale-95 cursor-pointer focus:outline-none focus:ring-2 focus:ring-[#93C5FD] shadow-2xs"
        >
          <SlidersHorizontal className="w-3.5 h-3.5 text-[#2563EB]" />
          <span>Filters</span>
          {activeCount > 0 && (
            <span className="w-5 h-5 rounded-full bg-[#2563EB] text-white text-[11px] font-bold flex items-center justify-center">
              {activeCount}
            </span>
          )}
        </button>

        {/* Mobile Sort Dropdown */}
        <div className="relative">
          <button
            type="button"
            ref={(el) => { triggerRefs.current["sort_mobile"] = el; }}
            onClick={() => handleOpenPopover("sort_mobile")}
            aria-label={`Sort by: ${sortTriggerLabel}`}
            className="inline-flex items-center gap-1.5 px-3 py-2 min-h-[44px] rounded-full border border-[#CBD5E1] bg-white text-[#0F172A] text-xs font-semibold hover:bg-[#F1F5F9] transition cursor-pointer shadow-2xs"
          >
            <ArrowUpDown className="w-3.5 h-3.5 text-[#475569]" />
            <span>{sortTriggerLabel}</span>
            <ChevronDown className="w-3 h-3 text-[#475569]" />
          </button>
          {activePopover === "sort_mobile" && (
            <div
              ref={popoverRef}
              className="absolute right-0 mt-1.5 w-44 bg-white border border-[#E2E8F0] rounded-2xl shadow-xl p-1.5 z-50 space-y-0.5 text-xs"
            >
              <button
                type="button"
                onClick={() => {
                  onChange({ sort: "newest" });
                  handleClosePopover();
                }}
                className={`w-full text-left px-3 py-2 min-h-[36px] rounded-lg font-medium transition cursor-pointer ${
                  filters.sort === "newest" ? "bg-[#EFF6FF] text-[#1D4ED8] font-bold" : "text-slate-700 hover:bg-slate-50"
                }`}
              >
                Most recent
              </button>
              <button
                type="button"
                onClick={() => {
                  onChange({ sort: "match" });
                  handleClosePopover();
                }}
                className={`w-full text-left px-3 py-2 min-h-[36px] rounded-lg font-medium transition cursor-pointer ${
                  filters.sort === "match" ? "bg-[#EFF6FF] text-[#1D4ED8] font-bold" : "text-slate-700 hover:bg-slate-50"
                }`}
              >
                Top matched
              </button>
            </div>
          )}
        </div>
      </div>

      {/* =================================================================== */}
      {/* 2. DESKTOP FILTER BAR (md and up) - Compact Open Chip Rows          */}
      {/* =================================================================== */}
      <div className="hidden md:flex flex-col gap-2 job-filter-bar-container">
        {/* ROW 1: Location, Category, Level, Job Type, Sort */}
        {/* Pin Sort on the primary row top-right (shrink-0); the chip group absorbs width deficits
            via flex-1 min-w-0 flex-wrap instead of pushing Sort to a separate orphan row. */}
        <div className="flex items-start justify-between gap-1.5 lg:gap-2">
          <div className="flex items-center gap-1.5 lg:gap-2 min-w-0 flex-wrap flex-1">
            {/* 1. LOCATION CHIP & POPOVER */}
            {locked ? lockedChip('Country', 'Country filter: Pro feature') : (
            <div className="relative">
              <button
                ref={(el) => { triggerRefs.current["location"] = el; }}
                type="button"
                onClick={() => handleOpenPopover("location")}
                aria-expanded={activePopover === "location"}
                aria-label={`Location filter: ${shown.countryCode ? `Country: ${shown.countryCode}` : (filters.location || "All")}`}
                data-saved-preference={isSaved("countryCode") ? "true" : undefined}
                title={isSaved("countryCode") ? savedTitle : undefined}
                className={`h-8 px-2 relative before:absolute before:content-[''] [@media(pointer:coarse)]:before:-inset-y-[6px] [@media(pointer:coarse)]:before:-inset-x-1 lg:px-2.5 rounded-lg border text-[13px] font-medium transition inline-flex items-center gap-1 sm:gap-1.5 cursor-pointer shadow-2xs shrink-0 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] ${
                  filters.location || shown.countryCode
                    ? `bg-[#EFF6FF] border-[#BFDBFE] text-[#1D4ED8] font-semibold ${isSaved("countryCode") ? "border-dashed" : ""}`
                    : "bg-white border-[#CBD5E1] text-[#0F172A] hover:bg-[#F8FAFC]"
                }`}
              >
                <span className="whitespace-nowrap">{shown.countryCode ? `Country: ${shown.countryCode}` : (filters.location || (<><span className="chip-location-label-long">Location / Country</span><span className="chip-location-label-short">Location</span></>))}</span>
                <ChevronDown className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
              </button>

              {activePopover === "location" && (
                <div
                  ref={popoverRef}
                  role="dialog"
                  aria-label="Filter by Location"
                  className="absolute left-0 mt-1.5 w-[640px] max-w-[calc(100vw-32px)] bg-white border border-[#E2E8F0] rounded-2xl shadow-xl p-4 z-50 text-xs space-y-3"
                >
                  <div className="flex items-center justify-between pb-2 border-b border-[#E2E8F0]">
                    <span className="font-bold text-[13px] text-[#0F172A]">Country / Region</span>
                    <button
                      type="button"
                      onClick={() => setDraftFilters((prev) => ({ ...prev, countryCode: "", location: "" }))}
                      className="text-[11px] text-[#2563EB] hover:underline font-semibold"
                    >
                      Clear
                    </button>
                  </div>

                  {/* Real Country Selection (Filtering genuine country_code column) */}
                  <div className="space-y-1.5 max-h-48 overflow-y-auto pr-1">
                    <span className="text-[11px] font-semibold text-[#64748B] block mb-1">Country (Filters country_code):</span>
                    {countryChoices.map((c) => (
                      <label
                        key={c.code || "all"}
                        className={`flex items-center gap-2 px-2.5 py-1.5 rounded-lg cursor-pointer transition text-[13px] ${
                          (draftFilters.countryCode || "") === c.code
                            ? "bg-[#EFF6FF] text-[#1D4ED8] font-semibold"
                            : "text-[#334155] hover:bg-slate-50"
                        }`}
                      >
                        <input
                          type="radio"
                          name="country_code_preset"
                          checked={(draftFilters.countryCode || "") === c.code}
                          onChange={() => setDraftFilters((prev) => ({ ...prev, countryCode: c.code }))}
                          className="w-3.5 h-3.5 text-[#2563EB] focus:ring-[#93C5FD]"
                        />
                        <span>
                          {c.name}
                          {typeof c.count === "number" ? <span className="text-[#64748B]"> ({c.count.toLocaleString("en-IN")})</span> : null}
                        </span>
                      </label>
                    ))}
                  </div>

                  {/* City or Area Input */}
                  <div className="pt-2 border-t border-[#E2E8F0] space-y-1">
                    <label htmlFor={cityInputId} className="text-[11px] font-semibold text-[#475569]">Or search specific city / area</label>
                    <div className="relative">
                      <Search className="w-3.5 h-3.5 text-[#94A3B8] absolute left-2.5 top-1/2 -translate-y-1/2" />
                      <input
                        id={cityInputId}
                        aria-label="Search city or area"
                        type="text"
                        placeholder="e.g. San Francisco, London, Berlin"
                        value={draftFilters.location}
                        onChange={(e) => setDraftFilters((prev) => ({ ...prev, location: e.target.value }))}
                        className="w-full pl-8 pr-2.5 py-1.5 rounded-lg border border-[#CBD5E1] text-[12px] focus:outline-none focus:ring-2 focus:ring-[#93C5FD]"
                      />
                    </div>
                    {incompleteCity && (
                      <div role="group" aria-label="City suggestions" className="space-y-1">
                        <p className="text-[#475569]">Choose a suggestion or finish typing the city or area.</p>
                        <ul className="space-y-1">
                          {citySuggestions.map(({ id, label, country }) => (
                            <li key={id}>
                              <button type="button" onClick={() => setDraftFilters((prev) => ({ ...prev, location: label }))}
                                className="w-full text-left px-2 py-1 rounded-lg hover:bg-[#EFF6FF] focus-visible:ring-2 focus-visible:ring-[#93C5FD]">
                                {label} <span className="text-[#475569]">({country})</span>
                              </button>
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}
                  </div>

                  {/* Popover Footer Actions */}
                  <div className="flex items-center justify-between pt-2 border-t border-[#E2E8F0]">
                    <button
                      type="button"
                      onClick={() => setDraftFilters((prev) => ({ ...prev, countryCode: "", location: "" }))}
                      className="px-3 py-1.5 rounded-lg text-xs font-semibold text-[#64748B] hover:text-[#0F172A] hover:bg-slate-100 transition"
                    >
                      Reset
                    </button>
                    <button
                      type="button"
                      disabled={incompleteCity}
                      onClick={() => handleConfirm({ countryCode: draftFilters.countryCode || "", location: draftFilters.location.trim() })}
                      className="px-4 py-1.5 rounded-lg text-xs font-bold bg-[#2563EB] text-white hover:bg-[#1D4ED8] transition shadow-xs disabled:opacity-50 disabled:cursor-not-allowed"
                    >
                      Confirm
                    </button>
                  </div>
                </div>
              )}
            </div>
            )}

            {/* 2. FUNCTION / ROLE CHIP & POPOVER */}
            <div className="relative">
              <button
                ref={(el) => { triggerRefs.current["role"] = el; }}
                type="button"
                onClick={() => handleOpenPopover("role")}
                aria-expanded={activePopover === "role"}
                aria-label={`Job category filter: ${appliedCategoryLabel || "All"}`}
                className={`h-8 px-2 relative before:absolute before:content-[''] [@media(pointer:coarse)]:before:-inset-y-[6px] [@media(pointer:coarse)]:before:-inset-x-1 lg:px-2.5 rounded-lg border text-[13px] font-medium transition inline-flex items-center gap-1 sm:gap-1.5 cursor-pointer shadow-2xs shrink-0 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] ${
                  appliedCategoryLabel
                    ? "bg-[#EFF6FF] border-[#BFDBFE] text-[#1D4ED8] font-semibold"
                    : "bg-white border-[#CBD5E1] text-[#0F172A] hover:bg-[#F8FAFC]"
                }`}
              >
                <span className="whitespace-nowrap">{appliedCategoryLabel || "Category"}</span>
                <ChevronDown className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
              </button>

              {activePopover === "role" && (
                <div
                  ref={popoverRef}
                  role="dialog"
                  aria-label="Filter by Job Category"
                  className="absolute left-0 mt-1.5 w-80 max-w-[calc(100vw-32px)] bg-white border border-[#E2E8F0] rounded-2xl shadow-xl p-4 z-50 text-xs space-y-3"
                >
                  <div className="flex items-center justify-between pb-2 border-b border-[#E2E8F0]">
                    <span className="font-bold text-[13px] text-[#0F172A]">Job Category</span>
                    <button
                      type="button"
                      onClick={() => {
                        setDraftFilters((prev) => ({
                          ...prev,
                          category: "",
                          jobFunctionCategory: "",
                          jobFunctionSection: "",
                          jobFunctionPill: "",
                        }));
                      }}
                      className="text-[11px] text-[#2563EB] hover:underline font-semibold"
                    >
                      Clear
                    </button>
                  </div>

                  <JobFunctionPicker
                    value={draftFilters.category}
                    onChange={() =>
                      // The top bar is category-only (owner, 24 Dec 2026): a pick writes `job_function_category` and
                      // nothing else, so the legacy one-level clear path has nothing of its own to clear. Clearing the
                      // taxonomy is what the reader means by clearing here.
                      setDraftFilters((prev) => ({
                        ...prev,
                        category: "",
                        jobFunctionCategory: "",
                        jobFunctionSection: "",
                        jobFunctionPill: "",
                      }))
                    }
                    idPrefix="bar-job-function"
                    tier={categoryTier}
                    categoryOnly
                    selection={{
                      category: draftFilters.jobFunctionCategory || "",
                      section: draftFilters.jobFunctionSection || "",
                      pill: draftFilters.jobFunctionPill || "",
                    }}
                    onSelect={(sel) =>
                      setDraftFilters((prev) => ({
                        ...prev,
                        // The two taxonomies are alternatives, never both: a Jobright pick clears the old category,
                        // because sending both would AND two different vocabularies and return nothing.
                        category: "",
                        jobFunctionCategory: sel?.category ?? "",
                        jobFunctionSection: sel?.section ?? "",
                        jobFunctionPill: sel?.pill ?? "",
                      }))
                    }
                  />

                  {/* Footer */}
                  <div className="flex items-center justify-between pt-2 border-t border-[#E2E8F0]">
                    <button
                      type="button"
                      onClick={() => handleReset("category", "")}
                      className="px-3 py-1.5 rounded-lg text-xs font-semibold text-[#64748B] hover:text-[#0F172A] hover:bg-slate-100 transition"
                    >
                      Reset
                    </button>
                    <button
                      type="button"
                      onClick={() =>
                        handleConfirm({
                          category: draftFilters.category,
                          jobFunctionCategory: draftFilters.jobFunctionCategory || "",
                          jobFunctionSection: draftFilters.jobFunctionSection || "",
                          jobFunctionPill: draftFilters.jobFunctionPill || "",
                        })
                      }
                      className="px-4 py-1.5 rounded-lg text-xs font-bold bg-[#2563EB] text-white hover:bg-[#1D4ED8] transition shadow-xs"
                    >
                      Confirm
                    </button>
                  </div>
                </div>
              )}
            </div>

            {/* 3. LEVEL CHIP & POPOVER (Multi-select) */}
            {locked ? lockedChip('Level', 'Level filter: Pro feature') : (
            <div className={`relative chip-level ${filters.level ? "chip-active" : ""}`}>
              <button
                ref={(el) => { triggerRefs.current["level"] = el; }}
                type="button"
                onClick={() => handleOpenPopover("level")}
                aria-expanded={activePopover === "level"}
                aria-label={`Level filter: ${filters.level || "All"}`}
                className={`h-8 px-2 relative before:absolute before:content-[''] [@media(pointer:coarse)]:before:-inset-y-[6px] [@media(pointer:coarse)]:before:-inset-x-1 lg:px-2.5 rounded-lg border text-[13px] font-medium transition inline-flex items-center gap-1 sm:gap-1.5 cursor-pointer shadow-2xs shrink-0 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] ${
                  filters.level
                    ? "bg-[#EFF6FF] border-[#BFDBFE] text-[#1D4ED8] font-semibold"
                    : "bg-white border-[#CBD5E1] text-[#0F172A] hover:bg-[#F8FAFC]"
                }`}
              >
                <span className="whitespace-nowrap">
                  {levelInfo.extra > 0
                    ? `${levelInfo.label} (+${levelInfo.extra})`
                    : levelInfo.label}
                </span>
                <ChevronDown className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
              </button>

              {activePopover === "level" && (
                <div
                  ref={popoverRef}
                  role="dialog"
                  aria-label="Filter by Experience Level"
                  className="absolute left-0 mt-1.5 w-64 max-w-[calc(100vw-32px)] bg-white border border-[#E2E8F0] rounded-2xl shadow-xl p-4 z-50 text-xs space-y-3"
                >
                  <div className="flex items-center justify-between pb-2 border-b border-[#E2E8F0]">
                    <div><span className="font-bold text-[13px] text-[#0F172A] block">Seniority Level</span><span className="text-[10px] text-[#64748B]">Heuristic match on title keywords</span></div>
                    <button
                      type="button"
                      onClick={() => handleReset("level", "")}
                      className="text-[11px] text-[#2563EB] hover:underline font-semibold"
                    >
                      Clear
                    </button>
                  </div>

                  <div className="space-y-1.5 max-h-56 overflow-y-auto">
                    {[
                      { id: "intern", label: "Intern / New Grad" },
                      { id: "entry", label: "Entry Level" },
                      { id: "mid", label: "Mid Level" },
                      { id: "senior", label: "Senior Level" },
                      { id: "lead", label: "Staff / Principal / Lead" },
                      { id: "director", label: "Director / Executive" },
                    ].map((item) => (
                      <label
                        key={item.id}
                        className={`flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg cursor-pointer transition text-[13px] ${
                          isSelectedInMulti("level", item.id)
                            ? "bg-[#EFF6FF] text-[#1D4ED8] font-semibold"
                            : "text-[#334155] hover:bg-slate-50"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isSelectedInMulti("level", item.id)}
                          onChange={() => toggleMultiSelect("level", item.id)}
                          className="w-4 h-4 rounded text-[#2563EB] focus:ring-[#93C5FD]"
                        />
                        <span>{item.label}</span>
                      </label>
                    ))}
                  </div>

                  <div className="flex items-center justify-between pt-2 border-t border-[#E2E8F0]">
                    <button
                      type="button"
                      onClick={() => handleReset("level", "")}
                      className="px-3 py-1.5 rounded-lg text-xs font-semibold text-[#64748B] hover:text-[#0F172A] hover:bg-slate-100 transition"
                    >
                      Reset
                    </button>
                    <button
                      type="button"
                      onClick={() => handleConfirm({ level: draftFilters.level })}
                      className="px-4 py-1.5 rounded-lg text-xs font-bold bg-[#2563EB] text-white hover:bg-[#1D4ED8] transition shadow-xs"
                    >
                      Confirm
                    </button>
                  </div>
                </div>
              )}
            </div>
            )}

            {/* 4. JOB TYPE CHIP & POPOVER (Multi-select) */}
            {locked ? lockedChip('Job type', 'Job type filter: Pro feature') : (
            <div className={`relative chip-jobtype ${shown.jobType ? "chip-active" : ""}`}>
              <button
                ref={(el) => { triggerRefs.current["jobType"] = el; }}
                type="button"
                onClick={() => handleOpenPopover("jobType")}
                aria-expanded={activePopover === "jobType"}
                aria-label={`Job type filter: ${shown.jobType || "All"}`}
                data-saved-preference={isSaved("jobType") ? "true" : undefined}
                title={isSaved("jobType") ? savedTitle : undefined}
                className={`h-8 px-2 relative before:absolute before:content-[''] [@media(pointer:coarse)]:before:-inset-y-[6px] [@media(pointer:coarse)]:before:-inset-x-1 lg:px-2.5 rounded-lg border text-[13px] font-medium transition inline-flex items-center gap-1 sm:gap-1.5 cursor-pointer shadow-2xs shrink-0 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] ${
                  shown.jobType
                    ? `bg-[#EFF6FF] border-[#BFDBFE] text-[#1D4ED8] font-semibold ${isSaved("jobType") ? "border-dashed" : ""}`
                    : "bg-white border-[#CBD5E1] text-[#0F172A] hover:bg-[#F8FAFC]"
                }`}
              >
                <span className="whitespace-nowrap">
                  {jobTypeInfo.extra > 0
                    ? `${jobTypeInfo.label} (+${jobTypeInfo.extra})`
                    : jobTypeInfo.label}
                </span>
                <ChevronDown className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
              </button>

              {activePopover === "jobType" && (
                <div
                  ref={popoverRef}
                  role="dialog"
                  aria-label="Filter by Job Type"
                  className="absolute left-0 mt-1.5 w-64 max-w-[calc(100vw-32px)] bg-white border border-[#E2E8F0] rounded-2xl shadow-xl p-4 z-50 text-xs space-y-3"
                >
                  <div className="flex items-center justify-between pb-2 border-b border-[#E2E8F0]">
                    <span className="font-bold text-[13px] text-[#0F172A]">Job Type</span>
                    <button
                      type="button"
                      onClick={() => handleReset("jobType", "")}
                      className="text-[11px] text-[#2563EB] hover:underline font-semibold"
                    >
                      Clear
                    </button>
                  </div>

                  <div className="space-y-1.5">
                    {[
                      { id: "full-time", label: "Full-time" },
                      { id: "contract", label: "Contract" },
                      { id: "part-time", label: "Part-time" },
                      { id: "internship", label: "Internship" },
                    ].map((item) => (
                      <label
                        key={item.id}
                        className={`flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg cursor-pointer transition text-[13px] ${
                          isSelectedInMulti("jobType", item.id)
                            ? "bg-[#EFF6FF] text-[#1D4ED8] font-semibold"
                            : "text-[#334155] hover:bg-slate-50"
                        }`}
                      >
                        <input
                          type="checkbox"
                          checked={isSelectedInMulti("jobType", item.id)}
                          onChange={() => toggleMultiSelect("jobType", item.id)}
                          className="w-4 h-4 rounded text-[#2563EB] focus:ring-[#93C5FD]"
                        />
                        <span>{item.label}</span>
                      </label>
                    ))}
                  </div>

                  <div className="flex items-center justify-between pt-2 border-t border-[#E2E8F0]">
                    <button
                      type="button"
                      onClick={() => handleReset("jobType", "")}
                      className="px-3 py-1.5 rounded-lg text-xs font-semibold text-[#64748B] hover:text-[#0F172A] hover:bg-slate-100 transition"
                    >
                      Reset
                    </button>
                    <button
                      type="button"
                      onClick={() => handleConfirm({ jobType: draftFilters.jobType })}
                      className="px-4 py-1.5 rounded-lg text-xs font-bold bg-[#2563EB] text-white hover:bg-[#1D4ED8] transition shadow-xs"
                    >
                      Confirm
                    </button>
                  </div>
                </div>
              )}
            </div>
            )}
          </div>

          {/* FAR RIGHT: SORT DROPDOWN */}
          <div className="relative shrink-0">
            <button
              ref={(el) => { triggerRefs.current["sort"] = el; }}
              type="button"
              onClick={() => handleOpenPopover("sort")}
              aria-expanded={activePopover === "sort"}
              aria-label={`Sort by: ${sortTriggerLabel}`}
              className="h-8 px-2 relative before:absolute before:content-[''] [@media(pointer:coarse)]:before:-inset-y-[6px] [@media(pointer:coarse)]:before:-inset-x-1 lg:px-2.5 rounded-lg border border-[#CBD5E1] bg-white text-[#0F172A] text-[13px] font-medium transition inline-flex items-center gap-1 sm:gap-1.5 hover:bg-[#F8FAFC] cursor-pointer shadow-2xs shrink-0 whitespace-nowrap"
            >
              <ArrowUpDown className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
              <span className="truncate max-w-[90px] sm:max-w-[130px]">{sortTriggerLabel}</span>
              <ChevronDown className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
            </button>

            {activePopover === "sort" && (
              <div
                ref={popoverRef}
                className="absolute right-0 mt-1.5 w-56 bg-white border border-[#E2E8F0] rounded-2xl shadow-xl p-2 z-50 text-xs space-y-1"
              >
                <button
                  type="button"
                  onClick={() => {
                    onChange({ sort: "match" });
                    handleClosePopover();
                  }}
                  className={`w-full text-left p-2 rounded-lg transition ${
                    filters.sort === "match" ? "bg-[#EFF6FF] text-[#1D4ED8] font-bold" : "text-[#334155] hover:bg-slate-50"
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <Sparkles className="w-3.5 h-3.5 text-[#2563EB]" />
                    <span className="font-semibold text-[13px]">Top matched</span>
                  </div>
                  {!hasConfirmedResume && (
                    <p className="text-[10px] text-[#64748B] mt-0.5 pl-5">Upload resume to activate tailored ranking</p>
                  )}
                </button>
                <button
                  type="button"
                  onClick={() => {
                    onChange({ sort: "newest" });
                    handleClosePopover();
                  }}
                  className={`w-full text-left p-2 rounded-lg transition ${
                    filters.sort === "newest" ? "bg-[#EFF6FF] text-[#1D4ED8] font-bold" : "text-[#334155] hover:bg-slate-50"
                  }`}
                >
                  <div className="flex items-center gap-1.5">
                    <Clock className="w-3.5 h-3.5 text-[#64748B]" />
                    <span className="font-semibold text-[13px]">Most recent</span>
                  </div>
                  <p className="text-[10px] text-[#64748B] mt-0.5 pl-5">Chronological date posted</p>
                </button>
              </div>
            )}
          </div>
        </div>

        {/* ROW 2: Work Model, Date Posted, Years of Experience, Min Salary, Source, Company, All Filters */}
        {/* The container keeps its shape - flex flex-wrap items-center - and the chip group inside it does the work
            ROW 1 already does for Sort: it takes flex-1 min-w-0 flex-wrap so it absorbs the width deficit, and All
            Filters stays pinned beside it with shrink-0. Owner, 16 Dec 2026 ("Extra space mat lagao uss all filters
            me"): as one flat wrapping line, All Filters fell onto a row of its own whenever the chips before it filled
            the width, leaving a gap above it and empty space around it. No chip is added, removed or reordered. */}
        <div className="flex flex-wrap items-center gap-1.5 lg:gap-2">
          <div className="flex items-center gap-1 lg:gap-1.5 min-w-0 flex-wrap flex-1">
          {/* WORK MODEL CHIP & POPOVER (Multi-select) */}
          {locked ? lockedChip('Work model', 'Work model filter: Pro feature') : (
          <div className={`relative chip-workmodel ${shown.workModel ? "chip-active" : ""}`}>
            <button
              ref={(el) => { triggerRefs.current["workModel"] = el; }}
              type="button"
              onClick={() => handleOpenPopover("workModel")}
              aria-expanded={activePopover === "workModel"}
              aria-label={`Work model filter: ${shown.workModel || "All"}`}
                data-saved-preference={isSaved("workModel") ? "true" : undefined}
                title={isSaved("workModel") ? savedTitle : undefined}
              className={`h-8 px-2 relative before:absolute before:content-[''] [@media(pointer:coarse)]:before:-inset-y-[6px] [@media(pointer:coarse)]:before:-inset-x-1 lg:px-2.5 rounded-lg border text-[13px] font-medium transition inline-flex items-center gap-1 sm:gap-1.5 cursor-pointer shadow-2xs shrink-0 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] ${
                shown.workModel
                  ? `bg-[#EFF6FF] border-[#BFDBFE] text-[#1D4ED8] font-semibold ${isSaved("workModel") ? "border-dashed" : ""}`
                  : "bg-white border-[#CBD5E1] text-[#0F172A] hover:bg-[#F8FAFC]"
              }`}
            >
              <span className="whitespace-nowrap">
                {workModelInfo.extra > 0
                  ? `${workModelInfo.label} (+${workModelInfo.extra})`
                  : workModelInfo.label}
              </span>
              <ChevronDown className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
            </button>

            {activePopover === "workModel" && (
              <div
                ref={popoverRef}
                role="dialog"
                aria-label="Filter by Work Model"
                className="absolute left-0 mt-1.5 w-64 max-w-[calc(100vw-32px)] bg-white border border-[#E2E8F0] rounded-2xl shadow-xl p-4 z-50 text-xs space-y-3"
              >
                <div className="flex items-center justify-between pb-2 border-b border-[#E2E8F0]">
                  <div><span className="font-bold text-[13px] text-[#0F172A] block">Work Model</span><span className="text-[10px] text-[#64748B]">Heuristic match on remote flag & location</span></div>
                  <button
                    type="button"
                    onClick={() => handleReset("workModel", "")}
                    className="text-[11px] text-[#2563EB] hover:underline font-semibold"
                  >
                    Clear
                  </button>
                </div>

                <div className="space-y-1.5">
                  {[
                    { id: "remote", label: "Remote anywhere" },
                    { id: "hybrid", label: "Hybrid" },
                    { id: "onsite", label: "Onsite" },
                  ].map((item) => (
                    <label
                      key={item.id}
                      className={`flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg cursor-pointer transition text-[13px] ${
                        isSelectedInMulti("workModel", item.id)
                          ? "bg-[#EFF6FF] text-[#1D4ED8] font-semibold"
                          : "text-[#334155] hover:bg-slate-50"
                      }`}
                    >
                      <input
                        type="checkbox"
                        checked={isSelectedInMulti("workModel", item.id)}
                        onChange={() => toggleMultiSelect("workModel", item.id)}
                        className="w-4 h-4 rounded text-[#2563EB] focus:ring-[#93C5FD]"
                      />
                      <span>{item.label}</span>
                    </label>
                  ))}
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-[#E2E8F0]">
                  <button
                    type="button"
                    onClick={() => handleReset("workModel", "")}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold text-[#64748B] hover:text-[#0F172A] hover:bg-slate-100 transition"
                  >
                    Reset
                  </button>
                  <button
                    type="button"
                    onClick={() => handleConfirm({ workModel: draftFilters.workModel })}
                    className="px-4 py-1.5 rounded-lg text-xs font-bold bg-[#2563EB] text-white hover:bg-[#1D4ED8] transition shadow-xs"
                  >
                    Confirm
                  </button>
                </div>
              </div>
            )}
          </div>
          )}
          {/* 6. DATE POSTED CHIP & POPOVER */}
          {/* Row 205: this chip read `filters.datePosted` - the session's own value - so a saved window the request was
              applying never reached it and the control said "Any time" over a filtered list. It reads `shown`, the same
              value the Current filters panel prints, and says so when that value came from the saved row. */}
          {locked ? lockedChip('Date posted', 'Date posted filter: Pro feature') : (
          <div className={`relative chip-date ${shown.datePosted && shown.datePosted !== "all" ? "chip-active" : ""}`}>
            <button
              ref={(el) => { triggerRefs.current["date"] = el; }}
              type="button"
              onClick={() => handleOpenPopover("date")}
              aria-expanded={activePopover === "date"}
              aria-label={`Date posted filter: ${shown.datePosted ? filterValueLabel(DATE_POSTED_FILTER_LABELS, shown.datePosted) : "Any time"}`}
              data-saved-preference={isSaved("datePosted") ? "true" : undefined}
              title={isSaved("datePosted") ? savedAppliedTitle : undefined}
              className={`h-8 px-2 relative before:absolute before:content-[''] [@media(pointer:coarse)]:before:-inset-y-[6px] [@media(pointer:coarse)]:before:-inset-x-1 lg:px-2.5 rounded-lg border text-[13px] font-medium transition inline-flex items-center gap-1 sm:gap-1.5 cursor-pointer shadow-2xs shrink-0 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] ${
                shown.datePosted && shown.datePosted !== "all"
                  ? `bg-[#EFF6FF] border-[#BFDBFE] text-[#1D4ED8] font-semibold ${isSaved("datePosted") ? "border-dashed" : ""}`
                  : "bg-white border-[#CBD5E1] text-[#0F172A] hover:bg-[#F8FAFC]"
              }`}
            >
              <span className="whitespace-nowrap">{shown.datePosted && shown.datePosted !== "all" ? filterValueLabel(DATE_POSTED_FILTER_LABELS, shown.datePosted) : "Date Posted"}</span>
              <ChevronDown className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
            </button>

            {activePopover === "date" && (
              <div
                ref={popoverRef}
                role="dialog"
                aria-label="Filter by Date Posted"
                className="absolute left-0 mt-1.5 w-60 max-w-[calc(100vw-32px)] bg-white border border-[#E2E8F0] rounded-2xl shadow-xl p-4 z-50 text-xs space-y-3"
              >
                <div className="flex items-center justify-between pb-2 border-b border-[#E2E8F0]">
                  <span className="font-bold text-[13px] text-[#0F172A]">Date Posted</span>
                  <button
                    type="button"
                    onClick={() => handleReset("datePosted", "all")}
                    className="text-[11px] text-[#2563EB] hover:underline font-semibold"
                  >
                    Clear
                  </button>
                </div>

                <div className="space-y-1.5">
                  {[
                    // The explicit "no window" value (main, 28 Dec 2026): "" is what the session holds before the reader
                    // touches this control, so the two cannot share a spelling any more.
                    { id: "all", label: "Any time" },
                    { id: "24h", label: "Past 24 hours" },
                    { id: "3d", label: "Past 3 days" },
                    { id: "7d", label: "Past week" },
                    { id: "30d", label: "Past month" },
                  ].map((item) => (
                    <label
                      key={item.id || "any"}
                      className={`flex items-center gap-2.5 px-2.5 py-1.5 rounded-lg cursor-pointer transition text-[13px] ${
                        (draftFilters.datePosted || "all") === item.id
                          ? "bg-[#EFF6FF] text-[#1D4ED8] font-semibold"
                          : "text-[#334155] hover:bg-slate-50"
                      }`}
                    >
                      <input
                        type="radio"
                        name="date_posted_preset"
                        checked={(draftFilters.datePosted || "all") === item.id}
                        onChange={() => setDraftFilters((prev) => ({ ...prev, datePosted: item.id }))}
                        className="w-3.5 h-3.5 text-[#2563EB] focus:ring-[#93C5FD]"
                      />
                      <span>{item.label}</span>
                    </label>
                  ))}
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-[#E2E8F0]">
                  <button
                    type="button"
                    onClick={() => handleReset("datePosted", "all")}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold text-[#64748B] hover:text-[#0F172A] hover:bg-slate-100 transition"
                  >
                    Reset
                  </button>
                  <button
                    type="button"
                    onClick={() => handleConfirm({ datePosted: draftFilters.datePosted })}
                    className="px-4 py-1.5 rounded-lg text-xs font-bold bg-[#2563EB] text-white hover:bg-[#1D4ED8] transition shadow-xs"
                  >
                    Confirm
                  </button>
                </div>
              </div>
            )}
          </div>
          )}

          {/* 7. Years of Experience Chip & Popover */}
          {locked ? lockedChip('Experience', 'Experience filter: Pro feature') : (
          <div className={`relative chip-experience ${filters.experience ? "chip-active" : ""}`}>
            <button
              ref={(el) => { triggerRefs.current["experience"] = el; }}
              type="button"
              onClick={() => handleOpenPopover("experience")}
              aria-expanded={activePopover === "experience"}
              aria-label={`Experience filter: ${filters.experience || "All"}`}
              className={`h-8 px-2 relative before:absolute before:content-[''] [@media(pointer:coarse)]:before:-inset-y-[6px] [@media(pointer:coarse)]:before:-inset-x-1 lg:px-2.5 rounded-lg border text-[13px] font-medium transition inline-flex items-center gap-1 sm:gap-1.5 cursor-pointer shadow-2xs shrink-0 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] ${
                filters.experience && filters.experience !== "all"
                  ? "bg-[#EFF6FF] border-[#BFDBFE] text-[#1D4ED8] font-semibold"
                  : "bg-white border-[#CBD5E1] text-[#0F172A] hover:bg-[#F8FAFC]"
              }`}
            >
              <span className="whitespace-nowrap">{filters.experience && filters.experience !== "all" ? filters.experience : "Experience"}</span>
              <ChevronDown className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
            </button>

            {activePopover === "experience" && (
              <div
                ref={popoverRef}
                role="dialog"
                aria-label="Filter by Experience"
                className="absolute left-0 mt-1.5 w-64 max-w-[calc(100vw-32px)] bg-white border border-[#E2E8F0] rounded-2xl shadow-xl p-4 z-50 text-xs space-y-3"
              >
                <div className="flex items-center justify-between pb-2 border-b border-[#E2E8F0]">
                  <span className="font-bold text-[13px] text-[#0F172A]">Experience Range</span>
                  <button
                    type="button"
                    onClick={() => handleReset("experience", "")}
                    className="text-[11px] text-[#2563EB] hover:underline font-semibold"
                  >
                    Clear
                  </button>
                </div>

                <div className="space-y-1">
                  {["All Experience", "1-3 Years", "3-5 Years", "5+ Years", "8+ Years"].map((e) => (
                    <button
                      key={e}
                      type="button"
                      onClick={() => setDraftFilters((prev) => ({ ...prev, experience: e === "All Experience" ? "" : e }))}
                      className={`w-full text-left px-2.5 py-1.5 rounded-lg transition text-[13px] ${
                        (e === "All Experience" && !draftFilters.experience) || draftFilters.experience === e
                          ? "bg-[#EFF6FF] text-[#1D4ED8] font-bold"
                          : "text-[#334155] hover:bg-slate-50"
                      }`}
                    >
                      {e}
                    </button>
                  ))}
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-[#E2E8F0]">
                  <button
                    type="button"
                    onClick={() => handleReset("experience", "")}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold text-[#64748B] hover:text-[#0F172A] hover:bg-slate-100 transition"
                  >
                    Reset
                  </button>
                  <button
                    type="button"
                    onClick={() => handleConfirm({ experience: draftFilters.experience })}
                    className="px-4 py-1.5 rounded-lg text-xs font-bold bg-[#2563EB] text-white hover:bg-[#1D4ED8] transition shadow-xs"
                  >
                    Confirm
                  </button>
                </div>
              </div>
            )}
          </div>
          )}

          {/* 8. Min Salary Chip & Popover */}
          {locked ? lockedChip('Min Salary', 'Min Salary filter: Pro feature') : (
          <div className={`relative chip-salary ${filters.salaryMin ? "chip-active" : ""}`}>
            <button
              ref={(el) => { triggerRefs.current["salaryMin"] = el; }}
              type="button"
              onClick={() => handleOpenPopover("salaryMin")}
              aria-expanded={activePopover === "salaryMin"}
              aria-label={`Min Salary filter: ${filters.salaryMin ? salaryFloorLabel(filters.salaryMin, salaryCurrency).replace("/year", "") : "All"}`}
              className={`h-8 px-2 relative before:absolute before:content-[''] [@media(pointer:coarse)]:before:-inset-y-[6px] [@media(pointer:coarse)]:before:-inset-x-1 lg:px-2.5 rounded-lg border text-[13px] font-medium transition inline-flex items-center gap-1 sm:gap-1.5 cursor-pointer shadow-2xs shrink-0 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] ${
                filters.salaryMin
                  ? "bg-[#EFF6FF] border-[#BFDBFE] text-[#1D4ED8] font-semibold"
                  : "bg-white border-[#CBD5E1] text-[#0F172A] hover:bg-[#F8FAFC]"
              }`}
            >
              <span className="whitespace-nowrap">{filters.salaryMin ? salaryFloorLabel(filters.salaryMin, salaryCurrency).replace("/year", "") : "Min Salary"}</span>
              <ChevronDown className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
            </button>

            {activePopover === "salaryMin" && (
              <div
                ref={popoverRef}
                role="dialog"
                aria-label="Filter by Minimum Salary"
                className="absolute left-0 mt-1.5 w-60 max-w-[calc(100vw-32px)] bg-white border border-[#E2E8F0] rounded-2xl shadow-xl p-4 z-50 text-xs space-y-3"
              >
                <div className="flex items-center justify-between pb-2 border-b border-[#E2E8F0]">
                  <span className="font-bold text-[13px] text-[#0F172A]">Min Salary</span>
                  <button
                    type="button"
                    onClick={() => handleReset("salaryMin", "")}
                    className="text-[11px] text-[#2563EB] hover:underline font-semibold"
                  >
                    Clear
                  </button>
                </div>

                <div className="space-y-2 px-1">
                  <div className="flex items-center justify-between">
                    <span className="text-[13px] text-[#0F172A]">
                      {draftFilters.salaryMin ? salaryFloorLabel(draftFilters.salaryMin, salaryCurrency) : "Any salary"}
                    </span>
                    <div className="inline-flex items-center gap-2 text-[13px] text-[#0F172A]">
                      Open to all
                      <button
                        type="button"
                        role="switch"
                        aria-checked={!draftFilters.salaryMin}
                        aria-label="Open to all salaries"
                        onClick={() => setDraftFilters((prev) => ({ ...prev, salaryMin: prev.salaryMin ? "" : String(salaryLadder.step * 5) }))}
                        className={`w-10 h-[22px] rounded-full transition-colors relative cursor-pointer ${!draftFilters.salaryMin ? "bg-[#2563EB]" : "bg-[#CBD5E1]"}`}
                      >
                        <span className={`block w-[18px] h-[18px] rounded-full bg-white shadow-xs transition-transform ${!draftFilters.salaryMin ? "translate-x-[20px]" : "translate-x-[2px]"}`} />
                      </button>
                    </div>
                  </div>
                  <input
                    type="range"
                    min={salaryLadder.min}
                    max={salaryLadder.max}
                    step={salaryLadder.step}
                    value={Number(draftFilters.salaryMin) || 0}
                    aria-label="Minimum annual salary"
                    aria-valuetext={draftFilters.salaryMin ? `${salaryFloorLabel(draftFilters.salaryMin, salaryCurrency).replace("/year", "")} or more per year` : "Any salary"}
                    onChange={(e) => {
                      const v = Number(e.target.value);
                      setDraftFilters((prev) => ({ ...prev, salaryMin: v > 0 ? String(v) : "" }));
                    }}
                    className="w-full accent-[#2563EB] cursor-pointer"
                  />
                  <div className="flex justify-between text-[11px] text-[#64748B]" aria-hidden="true">
                    <span>Any</span>
                    <span>{salaryLadder.topLabel}</span>
                  </div>
                  {/* Owner, 30 Dec 2026: "Han usko line kardo". The floor compares the figure a listing states, and
                      listings quote hourly, monthly and yearly pay, so the comparison cannot be exact. He was told that
                      and asked for it to be said on screen rather than for the comparison to be fixed. His words, not
                      a paraphrase, and no behaviour changes with it. */}
                  <p className="text-[11px] text-[#64748B]">Approximate: some listings quote hourly or monthly pay.</p>
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-[#E2E8F0]">
                  <button
                    type="button"
                    onClick={() => handleReset("salaryMin", "")}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold text-[#64748B] hover:text-[#0F172A] hover:bg-slate-100 transition"
                  >
                    Reset
                  </button>
                  <button
                    type="button"
                    onClick={() => handleConfirm({ salaryMin: draftFilters.salaryMin })}
                    className="px-4 py-1.5 rounded-lg text-xs font-bold bg-[#2563EB] text-white hover:bg-[#1D4ED8] transition shadow-xs"
                  >
                    Confirm
                  </button>
                </div>
              </div>
            )}
          </div>
          )}

          {/* 9. Source Type Chip & Popover */}
          {locked ? lockedChip('Source', 'Source filter: Pro feature') : (
          <div className={`relative chip-source ${filters.sourceType ? "chip-active" : ""}`}>
            <button
              ref={(el) => { triggerRefs.current["sourceType"] = el; }}
              type="button"
              onClick={() => handleOpenPopover("sourceType")}
              aria-expanded={activePopover === "sourceType"}
              aria-label={`Source filter: ${filters.sourceType ? filterValueLabel(SOURCE_TYPE_FILTER_LABELS, filters.sourceType) : "All"}`}
              className={`h-8 px-2 relative before:absolute before:content-[''] [@media(pointer:coarse)]:before:-inset-y-[6px] [@media(pointer:coarse)]:before:-inset-x-1 lg:px-2.5 rounded-lg border text-[13px] font-medium transition inline-flex items-center gap-1 sm:gap-1.5 cursor-pointer shadow-2xs shrink-0 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] ${
                filters.sourceType && filters.sourceType !== "all"
                  ? "bg-[#EFF6FF] border-[#BFDBFE] text-[#1D4ED8] font-semibold"
                  : "bg-white border-[#CBD5E1] text-[#0F172A] hover:bg-[#F8FAFC]"
              }`}
            >
              <span className="whitespace-nowrap">{filters.sourceType && filters.sourceType !== "all" ? filterValueLabel(SOURCE_TYPE_FILTER_LABELS, filters.sourceType) : "Source"}</span>
              <ChevronDown className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
            </button>

            {activePopover === "sourceType" && (
              <div
                ref={popoverRef}
                role="dialog"
                aria-label="Filter by Source Type"
                className="absolute left-0 mt-1.5 w-60 max-w-[calc(100vw-32px)] bg-white border border-[#E2E8F0] rounded-2xl shadow-xl p-4 z-50 text-xs space-y-3"
              >
                <div className="flex items-center justify-between pb-2 border-b border-[#E2E8F0]">
                  <span className="font-bold text-[13px] text-[#0F172A]">Source Type</span>
                  <button
                    type="button"
                    onClick={() => handleReset("sourceType", "")}
                    className="text-[11px] text-[#2563EB] hover:underline font-semibold"
                  >
                    Clear
                  </button>
                </div>

                <div className="space-y-1">
                  {[
                    { val: "", label: "All sources" },
                    { val: "ats", label: "Direct Portals" },
                    { val: "direct", label: "Employer Career Pages" },
                    { val: "aggregator", label: "Aggregated Feeds" },
                  ].map((s) => (
                    <button
                      key={s.val || "all"}
                      type="button"
                      onClick={() => setDraftFilters((prev) => ({ ...prev, sourceType: s.val }))}
                      className={`w-full text-left px-2.5 py-1.5 rounded-lg transition text-[13px] ${
                        (!draftFilters.sourceType && !s.val) || draftFilters.sourceType === s.val
                          ? "bg-[#EFF6FF] text-[#1D4ED8] font-bold"
                          : "text-[#334155] hover:bg-slate-50"
                      }`}
                    >
                      {s.label}
                    </button>
                  ))}
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-[#E2E8F0]">
                  <button
                    type="button"
                    onClick={() => handleReset("sourceType", "")}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold text-[#64748B] hover:text-[#0F172A] hover:bg-slate-100 transition"
                  >
                    Reset
                  </button>
                  <button
                    type="button"
                    onClick={() => handleConfirm({ sourceType: draftFilters.sourceType })}
                    className="px-4 py-1.5 rounded-lg text-xs font-bold bg-[#2563EB] text-white hover:bg-[#1D4ED8] transition shadow-xs"
                  >
                    Confirm
                  </button>
                </div>
              </div>
            )}
          </div>
          )}

          {/* 10. Company Chip & Popover (paid-only; owner, 6 Dec; the lock is tappable, owner 14 Dec) */}
          {locked ? (
            lockedChip("Company", "Company filter: Pro feature")
          ) : planUnknown && !isPro ? null : !isPro ? (
            <div className="relative chip-company">
              <button
                type="button"
                disabled
                aria-label="Company filter: Pro feature"
                title="Company filter is a Pro feature"
                className="h-8 px-2 relative before:absolute before:content-[''] [@media(pointer:coarse)]:before:-inset-y-[6px] [@media(pointer:coarse)]:before:-inset-x-1 lg:px-2.5 rounded-lg border text-[13px] font-medium inline-flex items-center gap-1 sm:gap-1.5 shadow-2xs shrink-0 whitespace-nowrap bg-white border-[#CBD5E1] text-[#94A3B8] cursor-not-allowed"
              >
                <Lock className="w-3.5 h-3.5 text-[#94A3B8] shrink-0" />
                <span className="whitespace-nowrap">Company</span>
              </button>
            </div>
          ) : (
          <div className={`relative chip-company ${filters.company ? "chip-active" : ""}`}>
            <button
              ref={(el) => { triggerRefs.current["company"] = el; }}
              type="button"
              onClick={() => handleOpenPopover("company")}
              aria-expanded={activePopover === "company"}
              aria-label={`Company filter: ${filters.company || "All"}`}
              className={`h-8 px-2 relative before:absolute before:content-[''] [@media(pointer:coarse)]:before:-inset-y-[6px] [@media(pointer:coarse)]:before:-inset-x-1 lg:px-2.5 rounded-lg border text-[13px] font-medium transition inline-flex items-center gap-1 sm:gap-1.5 cursor-pointer shadow-2xs shrink-0 whitespace-nowrap focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] ${
                filters.company && filters.company !== "all"
                  ? "bg-[#EFF6FF] border-[#BFDBFE] text-[#1D4ED8] font-semibold"
                  : "bg-white border-[#CBD5E1] text-[#0F172A] hover:bg-[#F8FAFC]"
              }`}
            >
              <span className="whitespace-nowrap">{filters.company && filters.company !== "all" ? `Company: ${filters.company}` : "Company"}</span>
              <ChevronDown className="w-3.5 h-3.5 text-[#64748B] shrink-0" />
            </button>

            {activePopover === "company" && (
              <div
                ref={popoverRef}
                role="dialog"
                aria-label="Filter by Company"
                className="absolute left-0 mt-1.5 w-64 max-w-[calc(100vw-32px)] bg-white border border-[#E2E8F0] rounded-2xl shadow-xl p-4 z-50 text-xs space-y-3"
              >
                <div className="flex items-center justify-between pb-2 border-b border-[#E2E8F0]">
                  <span className="font-bold text-[13px] text-[#0F172A]">Company Name</span>
                  <button
                    type="button"
                    onClick={() => handleReset("company", "")}
                    className="text-[11px] text-[#2563EB] hover:underline font-semibold"
                  >
                    Clear
                  </button>
                </div>

                <div className="relative">
                  <input
                    aria-label="Company"
                    type="text"
                    value={draftFilters.company || ""}
                    onChange={(e) => setDraftFilters((prev) => ({ ...prev, company: e.target.value }))}
                    placeholder="e.g. Stripe, OpenAI, Spotify..."
                    className="w-full text-xs px-3 py-2 rounded-lg border border-[#CBD5E1] bg-white text-[#0F172A] focus:outline-none focus:ring-2 focus:ring-[#93C5FD]"
                  />
                </div>

                <div className="flex items-center justify-between pt-2 border-t border-[#E2E8F0]">
                  <button
                    type="button"
                    onClick={() => handleReset("company", "")}
                    className="px-3 py-1.5 rounded-lg text-xs font-semibold text-[#64748B] hover:text-[#0F172A] hover:bg-slate-100 transition"
                  >
                    Reset
                  </button>
                  <button
                    type="button"
                    onClick={() => handleConfirm({ company: draftFilters.company })}
                    className="px-4 py-1.5 rounded-lg text-xs font-bold bg-[#2563EB] text-white hover:bg-[#1D4ED8] transition shadow-xs"
                  >
                    Confirm
                  </button>
                </div>
              </div>
            )}
          </div>
          )}


          </div>
          {/* All Filters Button (locked for a Free reader: the drawer is a Pro surface, owner 14 Dec) */}
          {locked ? (
            lockedChip("All Filters", "All filters: Pro feature", true)
          ) : (
          <button
            ref={allFiltersTriggerRef}
            type="button"
            data-tour="tour-filters"
            onClick={onOpenAllFilters}
            aria-label="Open all filters drawer"
            className="h-8 px-3 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] active:bg-[#1E40AF] text-white text-[13px] font-semibold inline-flex items-center gap-1.5 cursor-pointer shadow-2xs shrink-0 whitespace-nowrap transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] focus-visible:ring-offset-1"
          >
            <SlidersHorizontal className="w-3.5 h-3.5 shrink-0" />
            <span className="whitespace-nowrap">All Filters</span>
            {activeCount > 0 && (
              <span className="ml-0.5 px-1.5 py-0.2 rounded-full bg-white text-[#2563EB] text-[10px] font-bold shrink-0">
                {activeCount}
              </span>
            )}
          </button>
          )}
        </div>
      </div>

      {/* =================================================================== */}
      {/* 3. ACTIVE FILTERS STRIP (When anything is applied, including Search) */}
      {/* =================================================================== */}
      {/* Two counts, two meanings: the badge counts drawer filters (activeCount) and must not include the keyword,
          because the badge labels the drawer; the strip shows everything applied, and Search is a chip on it with its
          own remove button, so a search-only state must not hide the strip that carries it. */}
      {(activeCount > 0 || Boolean(search?.trim()) || savedFilterRows.length > 0 || Boolean(appliedFilters)) && (
        // Real touch targets stay inside each chip, including when rows wrap.
        // Desktop only: on mobile the Filters count badge is the summary (the strip is removed there).
        <div data-testid="active-filters-strip" className="hidden md:flex flex-wrap items-center gap-2 pt-1 border-t border-[#E2E8F0] text-xs">
          <span className="font-bold text-[#64748B]">Active:</span>

          {search && (
            <span className="inline-flex items-center gap-1 pl-2.5 pr-0 py-0 lg:px-2.5 lg:py-1 rounded-full bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8] font-medium text-[11px]">
              <span>Search: {search}</span>
              <button
                type="button"
                onClick={() => onClearSearch?.()}
                aria-label={`Remove search keyword ${search}`}
                className="inline-flex items-center justify-center w-[44px] h-[44px] shrink-0 lg:w-auto lg:h-auto hover:text-rose-600 transition"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          )}

          {chipFilters.countryCode && (
            <span className="inline-flex items-center gap-1 pl-2.5 pr-0 py-0 lg:px-2.5 lg:py-1 rounded-full bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8] font-medium text-[11px]">
              <span>Country: {chipFilters.countryCode}</span>
              <button
                type="button"
                onClick={() => onChange({ countryCode: "" })}
                aria-label={`Remove country filter ${chipFilters.countryCode}`}
                className="inline-flex items-center justify-center w-[44px] h-[44px] shrink-0 lg:w-auto lg:h-auto hover:text-rose-600 transition"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          )}

          {chipFilters.location && (
            <span className="inline-flex items-center gap-1 pl-2.5 pr-0 py-0 lg:px-2.5 lg:py-1 rounded-full bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8] font-medium text-[11px]">
              <span>{chipFilters.location}</span>
              <button
                type="button"
                onClick={() => onChange({ location: "" })}
                aria-label={`Remove location filter ${chipFilters.location}`}
                className="inline-flex items-center justify-center w-[44px] h-[44px] shrink-0 lg:w-auto lg:h-auto hover:text-rose-600 transition"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          )}

          {/* The taxonomy pick, which the bar writes instead of `category` since 24 Dec 2026. Without this chip the
              row was empty for every job-function pick: the filter applied and the request carried it, but the only
              surface that says "these are your filters" showed nothing, so the reader could not see the pick or
              remove it (live, 24 Dec - the deterministic half of the direct-load report; the feed itself came and
              went, the missing chip did not). One chip for the three levels, named by the most specific one set. */}
          {/* One chip per picked role, each with its own remove (26 Dec 2026). The URL packs several roles into one
              jobFunctionPill value joined by "|" (JOB_FUNCTION_LIST_SEPARATOR), and this chip used to print that packed
              value as it stood - "Java Engineer|Full Stack Engineer|Backend Engineer" on the owner's own feed. The pipe
              is URL packing, so the chip splits it with the same parser the request uses. Removing a role keeps the
              others; removing the last one clears the pick at every level, as the single chip's remove always did. */}
          {jobFunctionChips(chipFilters).map((chip) => (
            <span key={`jf-${chip.label}`} data-testid="job-function-chip" className="inline-flex items-center gap-1 pl-2.5 pr-0 py-0 lg:px-2.5 lg:py-1 rounded-full bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8] font-medium text-[11px]">
              <span>{chip.label}</span>
              <button
                type="button"
                onClick={() => onChange(chip.remove)}
                aria-label={`Remove job function filter ${chip.label}`}
                className="inline-flex items-center justify-center w-[44px] h-[44px] shrink-0 lg:w-auto lg:h-auto hover:text-rose-600 transition"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}

          {chipFilters.category && (
            <span className="inline-flex items-center gap-1 pl-2.5 pr-0 py-0 lg:px-2.5 lg:py-1 rounded-full bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8] font-medium text-[11px]">
              <span>{categoryPickLabel(chipFilters.category)}</span>
              <button
                type="button"
                onClick={() => onChange({ category: "" })}
                aria-label={`Remove category filter ${chipFilters.category}`}
                className="inline-flex items-center justify-center w-[44px] h-[44px] shrink-0 lg:w-auto lg:h-auto hover:text-rose-600 transition"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          )}

          {chipFilters.level && (
            <span className="inline-flex items-center gap-1 pl-2.5 pr-0 py-0 lg:px-2.5 lg:py-1 rounded-full bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8] font-medium text-[11px]">
              <span>{filterValuesLabel(EXPERIENCE_LEVEL_LABELS, chipFilters.level)}</span>
              <button
                type="button"
                onClick={() => onChange({ level: "" })}
                aria-label={`Remove level filter ${chipFilters.level}`}
                className="inline-flex items-center justify-center w-[44px] h-[44px] shrink-0 lg:w-auto lg:h-auto hover:text-rose-600 transition"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          )}

          {chipFilters.jobType && (
            <span className="inline-flex items-center gap-1 pl-2.5 pr-0 py-0 lg:px-2.5 lg:py-1 rounded-full bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8] font-medium text-[11px]">
              <span>{filterValuesLabel(JOB_TYPE_FILTER_LABELS, chipFilters.jobType)}</span>
              <button
                type="button"
                onClick={() => onChange({ jobType: "" })}
                aria-label={`Remove job type filter ${chipFilters.jobType}`}
                className="inline-flex items-center justify-center w-[44px] h-[44px] shrink-0 lg:w-auto lg:h-auto hover:text-rose-600 transition"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          )}

          {chipFilters.workModel && (
            <span className="inline-flex items-center gap-1 pl-2.5 pr-0 py-0 lg:px-2.5 lg:py-1 rounded-full bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8] font-medium text-[11px]">
              <span>{filterValuesLabel(WORK_MODEL_FILTER_LABELS, chipFilters.workModel)}</span>
              <button
                type="button"
                onClick={() => onChange({ workModel: "" })}
                aria-label={`Remove work model filter ${chipFilters.workModel}`}
                className="inline-flex items-center justify-center w-[44px] h-[44px] shrink-0 lg:w-auto lg:h-auto hover:text-rose-600 transition"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          )}

          {chipFilters.datePosted && chipFilters.datePosted !== "all" && (
            <span className="inline-flex items-center gap-1 pl-2.5 pr-0 py-0 lg:px-2.5 lg:py-1 rounded-full bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8] font-medium text-[11px]">
              <span>{filterValueLabel(DATE_POSTED_FILTER_LABELS, chipFilters.datePosted)}</span>
              <button
                type="button"
                onClick={() => onChange({ datePosted: "all" })}
                aria-label={`Remove date posted filter ${chipFilters.datePosted}`}
                className="inline-flex items-center justify-center w-[44px] h-[44px] shrink-0 lg:w-auto lg:h-auto hover:text-rose-600 transition"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          )}

          {chipFilters.experience && chipFilters.experience !== "all" && (
            <span className="inline-flex items-center gap-1 pl-2.5 pr-0 py-0 lg:px-2.5 lg:py-1 rounded-full bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8] font-medium text-[11px]">
              <span>{chipFilters.experience}</span>
              <button
                type="button"
                onClick={() => onChange({ experience: "" })}
                aria-label={`Remove experience filter ${chipFilters.experience}`}
                className="inline-flex items-center justify-center w-[44px] h-[44px] shrink-0 lg:w-auto lg:h-auto hover:text-rose-600 transition"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          )}

          {/* Saved preferences narrow the feed (they rank the Recommended tab and, with the constraint flag on, filter
              it), so the row a reader reads for "what is narrowing this list" names them too - read-only, because
              they are not session filters and clearing the session does not clear them. */}
          {/* Labelled as saved (26 Dec 2026). These chips sat in the Active row beside the session chips, under the same
              Clear all, and survived it - so Clear all looked broken (owner's walk: the saved job-type chip stayed and the
              badge stayed at 1). The exemption is right: Clear all clears the session, and a saved preference is the
              reader's account setting, which a session button must not erase. So the chips stay and say what they are. */}
          {savedFilterRows.length > 0 && (
            <span data-testid="active-saved-filter-label" className="text-[11px] font-medium text-[#64748B] whitespace-nowrap">
              Saved preferences (not cleared by Clear all):
            </span>
          )}
          {savedFilterRows.map(([label, value]) => (
            <span
              key={`saved-filter-${label}`}
              data-testid="active-saved-filter"
              aria-label={`Saved filter ${label}: ${value}`}
              title="From your saved preferences. It ranks your results; confirm it on the filter bar to filter strictly."
              className="inline-flex items-center gap-1 px-2.5 py-1 rounded-full bg-[#F8FAFC] border border-dashed border-[#94A3B8] text-[#475569] font-medium text-[11px] whitespace-nowrap"
            >
              <span>{label}: {value}</span>
            </span>
          ))}


                    {chipFilters.salaryMin && (
            <span className="inline-flex items-center gap-1 pl-2.5 pr-0 py-0 lg:px-2.5 lg:py-1 rounded-full bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8] font-medium text-[11px]">
              {/* Rows 196 and 179: this chip printed dollars for every floor - "$1200k+" for a request carrying
                  salaryMin=1200000 with salaryMinCurrency=INR, and "$250k+" beside a Current filters panel reading
                  "2.5L+/year" for the same request. It now names the floor in the currency the request sends, from
                  the same formatter the control above uses, so one screen cannot describe one floor two ways. */}
              <span>Min Salary: {salaryFloorLabel(chipFilters.salaryMin, salaryCurrency).replace("/year", "")}</span>
              <button
                type="button"
                onClick={() => onChange({ salaryMin: "" })}
                aria-label="Remove salary filter"
                className="inline-flex items-center justify-center w-[44px] h-[44px] shrink-0 lg:w-auto lg:h-auto hover:text-rose-600 transition"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          )}

          {chipFilters.sourceType && chipFilters.sourceType !== "all" && (
            <span className="inline-flex items-center gap-1 pl-2.5 pr-0 py-0 lg:px-2.5 lg:py-1 rounded-full bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8] font-medium text-[11px]">
              <span>Source: {filterValueLabel(SOURCE_TYPE_FILTER_LABELS, chipFilters.sourceType)}</span>
              <button
                type="button"
                onClick={() => onChange({ sourceType: "" })}
                aria-label="Remove source type filter"
                className="inline-flex items-center justify-center w-[44px] h-[44px] shrink-0 lg:w-auto lg:h-auto hover:text-rose-600 transition"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          )}

          {chipFilters.company && (
            <span className="inline-flex items-center gap-1 pl-2.5 pr-0 py-0 lg:px-2.5 lg:py-1 rounded-full bg-[#EFF6FF] border border-[#BFDBFE] text-[#1D4ED8] font-medium text-[11px]">
              <span>Company: {chipFilters.company}</span>
              <button
                type="button"
                onClick={() => onChange({ company: "" })}
                aria-label={`Remove company filter ${chipFilters.company}`}
                className="inline-flex items-center justify-center w-[44px] h-[44px] shrink-0 lg:w-auto lg:h-auto hover:text-rose-600 transition"
              >
                <X className="w-3 h-3" />
              </button>
            </span>
          )}

          {appliedFilters && (
            /* The pick is loading: the strip is still describing the rows on screen, and this says so rather than
               letting the reader believe the list in front of them already answers their new filter. */
            <span
              data-testid="active-filters-updating"
              role="status"
              aria-busy="true"
              className="inline-flex items-center gap-1.5 px-2.5 py-1 rounded-full border border-dashed border-[#93C5FD] text-[#1D4ED8] font-medium text-[11px]"
            >
              <span
                className="h-2.5 w-2.5 rounded-full border-2 border-[#BFDBFE] border-t-[#2563EB] animate-spin motion-reduce:animate-none"
                aria-hidden="true"
              />
              Updating results…
            </span>
          )}

          <button
            type="button"
            onClick={onClearAll}
            // Keep Clear all in flow as a real target too, without an overlapping extension.
            className="inline-flex items-center justify-center min-w-[44px] min-h-[44px] lg:min-w-0 lg:min-h-0 text-xs font-bold text-[#2563EB] hover:text-[#1D4ED8] hover:underline ml-1"
          >
            Clear all
          </button>
        </div>
      )}
    </div>
  );
}
