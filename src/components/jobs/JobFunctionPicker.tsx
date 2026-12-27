"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, Search, X } from "lucide-react";
import { jobFunctionLabel } from "@/lib/jobs/jobFunctions";
import { JOB_FUNCTION_LIST_SEPARATOR, MAX_JOB_FUNCTION_VALUES, parseJobFunctionNames } from "@/lib/jobs/jobFunctionFilterV3";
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
 * A selection in the job-function taxonomy: the pills the reader picked, and - for an older one-level pick - the
 * category or section it came from.
 *
 * `pill` carries the pick list joined with JOB_FUNCTION_LIST_SEPARATOR ("|"), because twelve pill names contain a
 * comma and a comma-joined list could not carry them. The search API parses the same separator, so what this control
 * emits is exactly what the feed filters on.
 */
export type JobFunctionSelection = { category: string; section?: string | null; pill?: string | null };

/**
 * The pick list as the one param value the feed reads.
 *
 * Joined with the pipe, never a comma: twelve pill names contain a comma ("Machine Learning, Deep Learning"), so a
 * comma-joined list cannot carry them. A SINGLE pick that contains a comma still needs the pipe to be present, or the
 * parser would fall back to splitting it on its own comma and look for two pills that do not exist - so that one case
 * carries a trailing separator, which parses back to the one name.
 */
export function jobFunctionPickParam(pills: string[]): string {
  if (!pills.length) return "";
  const joined = pills.join(JOB_FUNCTION_LIST_SEPARATOR);
  return pills.length === 1 && pills[0].includes(",") ? `${joined}${JOB_FUNCTION_LIST_SEPARATOR}` : joined;
}

/** Pills as the pick list this control edits: the joined `pill` value, parsed. */
export function selectionPills(selection?: JobFunctionSelection | null): string[] {
  return selection?.pill ? parseJobFunctionNames(selection.pill) : [];
}

/**
 * The coarse bucket the reference shows on its confirm button: 700+, 1,000+, 2,000+. Never an exact figure, so a
 * count that is a second old cannot look like a promise. Below 100 the number is small enough to be honest as-is.
 */
export function coarseCountLabel(count: number | null | undefined): string | null {
  if (count === null || count === undefined || !Number.isFinite(count) || count < 0) return null;
  if (count < 100) return String(count);
  if (count < 1000) return `${(Math.floor(count / 100) * 100).toLocaleString()}+`;
  return `${(Math.floor(count / 1000) * 1000).toLocaleString()}+`;
}

/** One row of the flat, cross-category list the control shows while the reader types. */
type FlatPill = { pill: string; category: string; section: string };

export default function JobFunctionPicker({
  value,
  onChange,
  idPrefix = "job-function",
  tier = "unknown",
  onSelect,
  selection,
  surface = "inline",
  categoryOnly = false,
}: {
  /** Currently submitted category value ("" = all). */
  value: string;
  onChange: (value: string) => void;
  idPrefix?: string;
  tier?: CategoryTier;
  /**
   * Called with the full selection when the reader confirms picks, and with the category alone on the one-level
   * path. When this is absent the picker behaves exactly as it did before the sheet existed: one level, onChange
   * with the category id.
   */
  onSelect?: (selection: JobFunctionSelection | null) => void;
  /** The selection currently applied, so the control opens on it. Ignored without onSelect. */
  selection?: JobFunctionSelection | null;
  /**
   * Where the picker is mounted. "sheet" is the filter surface the owner asked to behave like the reference - the PC
   * All Filters drawer and the phone sheet, which share this control - and is the only surface that renders the
   * two-pane flyout. "inline" (the default) keeps every other host exactly as it was: the filter bar's popover and the
   * signup demo's "Pick a category" step are category steps, not the job-function sheet, and turning them into a
   * pill flyout would change two surfaces the owner did not ask about.
   */
  surface?: "sheet" | "inline";
  /**
   * The top bar's control: categories only, one level, no sections and no pills (owner, 24 Dec 2026 - "In /jobs just
   * keep category, no pills. For pills you would have to select in All Filters").
   *
   * Two things make this a mode rather than a prop on the existing list. The list is the TAXONOMY's categories, not
   * `GET /api/jobs/categories`: the pick has to write `job_function_category`, and the old catalog's ids are a different
   * vocabulary, so a pick from it filtered on a column the feed no longer reads. And the click goes through `onSelect`
   * with a category and nothing else, which is the one path that writes the taxonomy.
   *
   * A pill is unreachable here on purpose: it needs the join the flyout does, and the owner put the pills in All Filters.
   */
  categoryOnly?: boolean;
}) {
  const [query, setQuery] = useState("");

  // One row per category the data actually has, labelled by the data (GET /api/jobs/categories).
  const { options, loading, degraded, retry } = useCategoryCatalog();
  // Sections and pills. `enabled` is false unless the server flag is on.
  const tree = useJobFunctionCatalog();
  const loadingSettled = useSettlesAfter(Boolean(loading), SETTLE_BOUND_MS);

  const q = query.trim().toLowerCase();
  const visible = q
    ? options.filter((o) => o.label.toLowerCase().includes(q) || o.id.toLowerCase().includes(q))
    : options;

  const selectedLabel = value ? (options.find((o) => o.id === value)?.label ?? jobFunctionLabel(value)) : "";

  // The top bar: one flat list of taxonomy categories, and a pick that writes the category and nothing else.
  if (categoryOnly && onSelect) {
    const pickedCategory = selection?.category || "";
    const taxonomyCategories = tree.categories;
    const visibleCategories = q
      ? taxonomyCategories.filter((c) => c.category.toLowerCase().includes(q))
      : taxonomyCategories;
    return (
      <div className="space-y-2" data-testid={`${idPrefix}-picker`}>
        {pickedCategory && (
          <div className="flex flex-wrap items-center gap-1.5">
            <span className="inline-flex items-center gap-1.5 pl-3 pr-1.5 py-1 rounded-lg bg-[#DBEAFE] text-[#1D4ED8] text-[13px] font-semibold">
              {pickedCategory}
              <button
                type="button"
                onClick={() => onSelect(null)}
                aria-label={`Clear job function ${pickedCategory}`}
                className="w-6 h-6 inline-flex items-center justify-center rounded-md hover:bg-[#BFDBFE] transition cursor-pointer"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            </span>
          </div>
        )}
        <div className="relative">
          <Search className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
          <input
            id={`${idPrefix}-search`}
            aria-label="Search job functions"
            type="text"
            placeholder="Please select/enter your expected job function"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            className="w-full pl-9 pr-3 py-2.5 rounded-lg bg-[#F1F5F9] text-[13px] text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus-visible:ring-[#93C5FD]"
          />
        </div>
        <div className="rounded-xl border border-[#E2E8F0] bg-white overflow-hidden min-h-[280px] max-h-[340px] flex flex-col">
          <div className="flex-1 overflow-y-auto py-1.5" role="listbox" aria-label="Job function categories">
            {visibleCategories.length === 0 && (
              <p className="px-3 py-2 text-[12px] text-[#64748B]" data-testid={`${idPrefix}-empty`}>
                {tree.degraded || (tree.loading && loadingSettled) ? "Categories are unavailable right now." : tree.loading ? "Loading categories..." : "No matching job functions."}
              </p>
            )}
            {visibleCategories.map((c) => {
              const active = pickedCategory === c.category;
              return (
                <button
                  key={c.category}
                  type="button"
                  role="option"
                  aria-selected={active}
                  onClick={() => {
                    if (active) {
                      onSelect(null);
                      return;
                    }
                    phCapture("category_selected", { category: c.category, surface: pickerSurface(), tier });
                    // Category and nothing else: no section, no pill. Those live in All Filters.
                    onSelect({ category: c.category, section: "", pill: "" });
                  }}
                  className={`w-full px-3 py-2.5 text-left text-[13px] transition cursor-pointer ${
                    active ? "bg-[#DBEAFE] text-[#1D4ED8] font-semibold" : "text-[#0F172A] hover:bg-[#F1F5F9]"
                  }`}
                >
                  <span className="truncate">{c.category}</span>
                </button>
              );
            })}
          </div>
        </div>
      </div>
    );
  }

  return (
    <div className="space-y-2" data-testid={`${idPrefix}-picker`}>
      {/* The flag is on but the read failed: the flat list below is a fallback, not the feature. */}
      {tree.degraded && (
        <p className="px-1 text-[11px] text-[#B45309]" data-testid={`${idPrefix}-tree-degraded`}>
          Sections and pills aren&apos;t available right now. Categories still work.
        </p>
      )}

      {onSelect && tree.enabled && surface === "sheet" ? (
        <JobFunctionFlyout
          idPrefix={idPrefix}
          tier={tier}
          onSelect={onSelect}
          selection={selection}
          categories={tree.categories}
          loading={tree.loading}
        />
      ) : (
        <>
          {/* One-level fallback (flag off): selected value chip with x, a search input and the category list. */}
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

          <div className="rounded-xl border border-[#E2E8F0] bg-white overflow-hidden min-h-[280px] max-h-[340px] flex flex-col">
            <div className="flex-1 overflow-y-auto py-1.5" role="listbox" aria-label="Job function categories">
              {visible.length === 0 && (
                <p className="px-3 py-2 text-[12px] text-[#64748B]" data-testid={`${idPrefix}-empty`}>
                  {degraded || (loading && loadingSettled) ? (
                    <>
                      Categories are unavailable right now.{" "}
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
                      if (active) {
                        onChange("");
                        return;
                      }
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
        </>
      )}
    </div>
  );
}

/**
 * The Jobright-shaped Job Function control (owner, 24 Dec 2026): a field carrying chips, and a two-column flyout.
 *
 * Behaviour it copies, and why each part is the way it is:
 * - The LEFT column is the fixed category list. Hovering or clicking a category only switches the right pane; it
 *   selects nothing, so a reader can browse the taxonomy without accumulating filters.
 * - The RIGHT column is that category's sections, each a plain heading with its pills under it. A section is a
 *   label, not a control: clicking it does nothing, because a section is not what the feed filters on.
 * - The PILL is the only selectable unit, and pills from different categories accumulate: the search API matches the
 *   list with `= ANY(...)`, so two pills are a union at the database, not a page filtered in the browser.
 * - A chip carries the pill NAME only. The reference does the same, and the name is what the filter submits.
 * - No row shows a count. The only number is on Confirm, coarse, previewed on every change.
 * - Job function is required to CONFIRM once the reader has changed something in the flyout. A reader who opens it,
 *   changes nothing and closes it keeps the feed they arrived with: their product makes the function step one of its
 *   funnel, ours does not, and trapping a reader in a sheet is worse than a loose filter.
 */
function JobFunctionFlyout({
  idPrefix,
  tier,
  onSelect,
  selection,
  categories,
  loading,
}: {
  idPrefix: string;
  tier: CategoryTier;
  onSelect: (selection: JobFunctionSelection | null) => void;
  selection?: JobFunctionSelection | null;
  categories: { category: string; jobs: number; sections: { section: string; jobs: number; pills: { pill: string; jobs: number }[] }[] }[];
  loading: boolean;
}) {
  const applied = useMemo(() => selectionPills(selection), [selection]);
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState<string[]>(applied);
  const [touched, setTouched] = useState(false);
  const [query, setQuery] = useState("");
  const [activeCategory, setActiveCategory] = useState<string>(categories[0]?.category ?? "");
  const [count, setCount] = useState<number | null>(null);
  const [countLoading, setCountLoading] = useState(false);
  const rootRef = useRef<HTMLDivElement | null>(null);
  /** The latest commit, for the outside-click listener, which must not close over a stale draft. */
  const commitRef = useRef<() => void>(() => {});

  // A pick applied elsewhere (a shared link, the phone sheet) is what the field must show.
  // The key is extracted rather than joined inside the array so the dependency is a plain variable the lint rule can
  // check: the array identity of `applied` changes on every render, and the joined key is what actually matters.
  const appliedKey = applied.join("|");
  // The latest selection, read through a ref so the effect depends only on the joined key: the array identity of
  // `applied` changes on every render, and the key is what actually changes when a pick arrives from elsewhere.
  const appliedRef = useRef(applied);
  appliedRef.current = applied;
  useEffect(() => {
    setDraft(appliedRef.current);
    setTouched(false);
  }, [appliedKey]);

  useEffect(() => {
    if (!activeCategory && categories.length) setActiveCategory(categories[0].category);
  }, [activeCategory, categories]);

  // Closing by clicking away COMMITS what was picked (24 Dec 2026, main's catch): the chips are already in the field,
  // so a reader who picks two pills and then reaches for the sheet's own Confirm must not lose them. Cancel is the one
  // way to discard, and it is a button the reader has to mean.
  useEffect(() => {
    if (!open) return;
    const onDown = (event: MouseEvent) => {
      if (rootRef.current && !rootRef.current.contains(event.target as Node)) {
        commitRef.current();
        setOpen(false);
      }
    };
    document.addEventListener("mousedown", onDown);
    return () => document.removeEventListener("mousedown", onDown);
  }, [open]);

  const q = query.trim().toLowerCase();

  // The flat list the field shows while the reader types: every pill across every category, with its path, so a
  // reader who half-remembers a name does not have to guess which category holds it.
  const flat = useMemo<FlatPill[]>(() => {
    if (!q) return [];
    const rows: FlatPill[] = [];
    for (const cat of categories) {
      for (const sec of cat.sections) {
        for (const pill of sec.pills) {
          if (pill.pill.toLowerCase().includes(q)) rows.push({ pill: pill.pill, category: cat.category, section: sec.section });
        }
      }
    }
    return rows;
  }, [categories, q]);

  const toggle = useCallback((pill: string) => {
    setTouched(true);
    setDraft((prev) => {
      if (prev.includes(pill)) return prev.filter((p) => p !== pill);
      // The parser keeps twelve names and drops the rest silently (jobFunctionFilterV3.ts MAX_VALUES). A control that
      // accepted a thirteenth showed a pick the request never carried - silent truncation, one surface later. The cap
      // is the parser's own number, and the field says so when it is reached.
      if (prev.length >= MAX_JOB_FUNCTION_VALUES) return prev;
      return [...prev, pill];
    });
  }, []);

  // The coarse count, asked for on every change to the pick list. No filter chosen means no number; a count that
  // cannot answer means no number either - never a stale or partial one.
  const picksKey = draft.join("|");
  useEffect(() => {
    let cancelled = false;
    if (!draft.length) {
      setCount(null);
      setCountLoading(false);
      return;
    }
    setCountLoading(true);
    const timer = setTimeout(async () => {
      try {
        const res = await fetch(`/api/jobs/job-functions/count?jobFunctionPill=${encodeURIComponent(picksKey)}`);
        const json = (await res.json()) as { ok?: boolean; count?: number | null };
        if (!cancelled) setCount(json?.ok && typeof json.count === "number" ? json.count : null);
      } catch {
        if (!cancelled) setCount(null);
      } finally {
        if (!cancelled) setCountLoading(false);
      }
    }, 220);
    return () => {
      cancelled = true;
      clearTimeout(timer);
    };
  }, [picksKey, draft.length]);

  const active = categories.find((c) => c.category === activeCategory) ?? categories[0];
  const countLabel = coarseCountLabel(count);
  const emptyRefusal = touched && draft.length === 0;

  const confirm = () => {
    if (!draft.length) {
      setTouched(true);
      return;
    }
    phCapture("job_function_confirmed", { pills: draft.length, surface: pickerSurface(), tier });
    onSelect({ category: "", section: "", pill: jobFunctionPickParam(draft) });
    setOpen(false);
  };
  commitRef.current = confirm;

  return (
    <div className="relative" ref={rootRef} data-testid={`${idPrefix}-field`}>
      {/* The field: chips and a placeholder. Chips carry the pill name only, each removable.
          A div with a button role rather than a <button>: the chips' remove controls are buttons themselves, and a
          button inside a button is markup no browser agrees on - the inner click was reaching the outer one. */}
      <div
        role="button"
        tabIndex={0}
        onClick={() => setOpen((v) => !v)}
        onKeyDown={(event) => {
          if (event.key === "Enter" || event.key === " ") {
            event.preventDefault();
            setOpen((v) => !v);
          }
        }}
        aria-haspopup="dialog"
        aria-expanded={open}
        data-testid={`${idPrefix}-field-trigger`}
        className="w-full min-h-[46px] flex items-center gap-1.5 flex-wrap rounded-lg border border-[#E2E6EE] bg-white px-3 py-2 text-left cursor-pointer hover:border-[#BFCBF3] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
      >
        {draft.length === 0 && <span className="text-[13px] text-[#8A94AE]">Select job functions</span>}
        {draft.length >= MAX_JOB_FUNCTION_VALUES && (
          <span data-testid={`${idPrefix}-cap-note`} className="text-[12px] text-[#8A94AE]">
            {MAX_JOB_FUNCTION_VALUES} job functions at most. Remove one to add another.
          </span>
        )}
        {draft.map((pill) => (
          <span
            key={pill}
            data-testid={`${idPrefix}-chip`}
            className="inline-flex items-center gap-1 pl-2.5 pr-1 py-0.5 rounded-md bg-[#DCE5FF] text-[#1C41BA] text-[12.5px] font-semibold"
          >
            {pill}
            <button
              type="button"
              aria-label={`Remove ${pill}`}
              data-testid={`${idPrefix}-chip-remove`}
              onClick={(event) => {
                event.stopPropagation();
                setTouched(true);
                setDraft((prev) => prev.filter((p) => p !== pill));
              }}
              className="w-5 h-5 inline-flex items-center justify-center rounded hover:bg-[#BFCBF3] cursor-pointer"
            >
              <X className="w-3 h-3" />
            </button>
          </span>
        ))}
        <ChevronDown className={`w-4 h-4 text-[#8A94AE] ml-auto transition-transform ${open ? "rotate-180" : ""}`} />
      </div>

      {open && (
        <div
          role="dialog"
          aria-label="Select job functions"
          data-testid={`${idPrefix}-flyout`}
          className="absolute z-30 mt-1.5 left-0 right-0 rounded-xl border border-[#E2E6EE] bg-white shadow-[0_12px_40px_rgba(11,20,55,0.14)] overflow-hidden"
        >
          <div className="p-2.5 border-b border-[#E2E6EE]">
            <div className="relative">
              <Search className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
              <input
                id={`${idPrefix}-search`}
                aria-label="Search job functions"
                type="text"
                placeholder="Search job functions"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                className="w-full pl-9 pr-3 py-2 rounded-lg bg-[#F1F5F9] text-[13px] text-[#0F172A] placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#93C5FD]"
              />
            </div>
          </div>

          <div className="flex h-[290px]" data-testid={`${idPrefix}-tree`}>
            {/* LEFT: the fixed category list. A category switches the right pane and selects nothing. */}
            <div
              className={`w-[44%] max-w-[212px] shrink-0 overflow-y-auto overflow-x-hidden border-r border-[#E2E6EE] py-1 ${q ? "opacity-60 pointer-events-none" : ""}`}
              role="listbox"
              aria-label="Job function categories"
            >
              {categories.length === 0 && <p className="px-3 py-2 text-[12px] text-[#64748B]">{loading ? "Loading job functions..." : "No job functions."}</p>}
              {categories.map((cat) => {
                const on = cat.category === active?.category;
                return (
                  <button
                    key={cat.category}
                    type="button"
                    role="option"
                    aria-selected={on}
                    onMouseEnter={() => setActiveCategory(cat.category)}
                    onClick={() => setActiveCategory(cat.category)}
                    className={`w-full text-left px-3 py-2 text-[12.5px] leading-snug break-words transition cursor-pointer ${
                      on ? "bg-[#F3F5FA] text-[#1C41BA] font-semibold" : "text-[#0B1437] hover:bg-[#F7F8FB]"
                    }`}
                  >
                    {/* A zero-width space after each slash: "Human Resource/Administrative/Legal" then breaks at a
                        slash instead of mid-word, which is what a narrow column did to it at rest. */}
                    {cat.category.split("/").join("/\u200b")}
                  </button>
                );
              })}
            </div>

            {/* RIGHT: the active category's sections and their pills. A section heading is a label, not a control. */}
            <div className="relative flex-1 min-w-0">
            <div className="absolute inset-x-0 bottom-0 h-6 bg-gradient-to-t from-white to-transparent pointer-events-none z-10" aria-hidden="true" />
            <div className="h-full overflow-y-auto overflow-x-hidden pt-1.5 pb-5" data-testid={`${idPrefix}-pane`}>
              {q ? (
                flat.length === 0 ? (
                  <p className="px-3 py-2 text-[12px] text-[#64748B]">No matching job functions.</p>
                ) : (
                  flat.map((row) => {
                    const on = draft.includes(row.pill);
                    return (
                      <button
                        key={`${row.category}|${row.section}|${row.pill}`}
                        type="button"
                        aria-pressed={on}
                        onClick={() => toggle(row.pill)}
                        className={`w-full text-left px-3 py-2 transition cursor-pointer ${
                          on ? "bg-[#DCE5FF] text-[#1C41BA]" : "text-[#0B1437] hover:bg-[#F3F5FA]"
                        }`}
                      >
                        <span className="block text-[12.5px] font-medium truncate">{row.pill}</span>
                        <span className="block text-[11px] text-[#8A94AE] truncate">
                          {row.category} &gt; {row.section}
                        </span>
                      </button>
                    );
                  })
                )
              ) : (
                (active?.sections ?? []).map((sec) => (
                  <div key={`${active?.category}|${sec.section}`} className="px-3 pt-1.5 pb-1">
                    <p className="text-[11px] font-semibold uppercase tracking-wide text-[#8A94AE] pb-1" data-testid={`${idPrefix}-section`}>
                      {sec.section}
                    </p>
                    <div className="flex flex-wrap gap-1.5">
                      {sec.pills.map((pill) => {
                        const on = draft.includes(pill.pill);
                        return (
                          <button
                            key={`${sec.section}|${pill.pill}`}
                            type="button"
                            aria-pressed={on}
                            data-testid={`${idPrefix}-pill`}
                            onClick={() => toggle(pill.pill)}
                            className={`px-2.5 py-1 rounded-full border text-[12px] transition cursor-pointer ${
                              on
                                ? "bg-[#DCE5FF] border-[#BFCBF3] text-[#1C41BA] font-semibold"
                                : "bg-white border-[#E2E6EE] text-[#0B1437] hover:border-[#BFCBF3] hover:bg-[#F7F8FB]"
                            }`}
                          >
                            {pill.pill}
                          </button>
                        );
                      })}
                    </div>
                  </div>
                ))
              )}
            </div>
            </div>
          </div>

          <div className="flex items-center justify-between gap-2 px-3 py-2.5 border-t border-[#E2E6EE] bg-[#FBFCFE]">
            <span className="text-[11.5px] text-[#C02626]" data-testid={`${idPrefix}-required`} aria-live="polite">
              {emptyRefusal ? "Please select at least one job function" : ""}
            </span>
            <div className="flex items-center gap-2">
              <button
                type="button"
                onClick={() => setOpen(false)}
                className="px-3 py-1.5 rounded-lg text-[12.5px] text-[#0B1437] hover:bg-[#F1F3F7] cursor-pointer"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={confirm}
                disabled={draft.length === 0}
                data-testid={`${idPrefix}-confirm`}
                className={`px-3.5 py-1.5 rounded-lg text-[12.5px] font-semibold transition ${
                  draft.length === 0
                    ? "bg-[#E2E6EE] text-[#8A94AE] cursor-not-allowed"
                    : "bg-[#1C41BA] text-white hover:bg-[#16328F] cursor-pointer"
                }`}
              >
                {countLabel ? `Confirm (${countLabel})` : countLoading ? "Confirm (...)" : "Confirm"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
