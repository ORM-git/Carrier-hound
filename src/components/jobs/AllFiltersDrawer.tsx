"use client";

import { normalizeExplicitYears, type ExplicitYears } from "@/lib/jobs/requiredYears";
import React, { useState, useEffect, useLayoutEffect, useRef } from "react";
import SavedPrioritiesNote from "./SavedPrioritiesNote";
import { X, ChevronRight, ChevronDown, Search, Building, Plus, Eraser, Lock } from "lucide-react";
import { JobFilterValues } from "./JobFilterBar";
import { activeFilterGroupCount } from "@/lib/jobs/activeFilterCount";
import { CANONICAL_EXPERIENCE_LEVELS, EXPERIENCE_LEVEL_LABELS } from "@/lib/jobs/experienceLevels";
import JobFunctionPicker, { type CategoryTier } from "@/components/jobs/JobFunctionPicker";
import { SETTLE_BOUND_MS } from "@/lib/jobs/feedBootstrapGate";
import { useSettlesAfter } from "@/lib/ui/useSettlesAfter";
import { jobFunctionLabel } from "@/lib/jobs/jobFunctions";
import {
  DATE_POSTED_FILTER_LABELS,
  JOB_TYPE_FILTER_LABELS,
  SOURCE_TYPE_FILTER_LABELS,
  WORK_MODEL_FILTER_LABELS,
  filterValueLabel,
} from "@/lib/jobs/filterValueLabels";
import { normalizeTextList, savedFeedConstraintsEnforced } from "@/lib/preferences/feedConstraints";
import { COMPANY_CATEGORY_IDS, COMPANY_CATEGORY_LABELS, type CompanyCategoryId } from "@/lib/preferences/advancedFilters";
import { INDUSTRY_IDS, INDUSTRY_LABELS, type IndustryId } from "@/lib/companies/industryTaxonomy";
import { normalizeSkillList } from "@/lib/jobs/skillKey";
import type { UserPreferences } from "@/lib/auth/types";
import { COMPANY_FILTER_REQUIRES_PRO } from "@/lib/jobs/companyFilterGate";
import { salaryFloorLabel } from "@/lib/jobs/filterValueLabels";

type SectionId = "basic" | "interests" | "company" | "hidden";
const SECTIONS: Array<{ id: SectionId; title: string; sub: string }> = [
  { id: "basic", title: "Basic Job Criteria", sub: "Job Function / Job Type / Work Model..." },
  { id: "interests", title: "Areas of Interests", sub: "Industry / Skill / Role(I/C/Manager)..." },
  { id: "company", title: "Company Insights", sub: "Company Search / Job Source..." },
  { id: "hidden", title: "Preferences & Hidden", sub: "Hidden Positions" },
];
// The drawer's salary chip formats the floor itself, so it had the same hardcoded dollar the chip and the Active row
// had. It now uses the shared helper with the request's own currency, so all four surfaces print the same reading.
const salaryLabel = (v: string, currency?: string | null) => (v ? salaryFloorLabel(v, currency).replace("/year", "") : "Any salary");
type ListKey = "excludedTitles" | "includedCompanies" | "excludedCompanies";
const LIST_LABELS: Record<ListKey, string> = { excludedTitles: "Excluded Title", includedCompanies: "Include Company", excludedCompanies: "Exclude Company" };
const LIST_CHIP: Record<ListKey, string> = { excludedTitles: "Not title: ", includedCompanies: "Company: ", excludedCompanies: "Not company: " };

// --- Saved-preference draft -------------------------------------------------------------------------
// Areas of Interests and Company Insights are saved preferences, not transient filters: the same values the
// Preferences sheet edits and the server applies on every tab. The drawer keeps its own copy so Apply can save
// once and cancel cleanly.
const companyTypeIds = (values: readonly string[] | null | undefined): CompanyCategoryId[] =>
  COMPANY_CATEGORY_IDS.filter((id) => (values ?? []).includes(id));
// Sector ids keep the taxonomy's own order so the checkbox grid reads the same on every open.
const sectorIds = (values: readonly string[] | null | undefined): IndustryId[] =>
  INDUSTRY_IDS.filter((id) => (values ?? []).includes(id));
const prefDraftFrom = (p: UserPreferences | null | undefined) => {
  const track = p?.preferenceExclusions?.roleTrack;
  return {
    preferredIndustries: sectorIds(p?.preferredIndustries),
    excludedIndustries: sectorIds(p?.excludedIndustries),
    preferredCompanyTypes: companyTypeIds(p?.preferredCompanyTypes),
    excludedCompanyTypes: companyTypeIds(p?.excludedCompanyTypes),
    preferredSkills: normalizeSkillList(p?.preferredSkills ?? []),
    excludedSkills: normalizeSkillList(p?.excludedSkills ?? []),
    roleTrack: (track === "ic" || track === "manager" ? track : null) as "ic" | "manager" | null,
    excludeStaffingAgencies: p?.preferenceExclusions?.excludeStaffingAgencies === true,
  };
};
type PrefDraft = ReturnType<typeof prefDraftFrom>;
const samePrefDraft = (a: PrefDraft, b: PrefDraft): boolean =>
  a.roleTrack === b.roleTrack &&
  a.excludeStaffingAgencies === b.excludeStaffingAgencies &&
  a.preferredIndustries.join("|") === b.preferredIndustries.join("|") &&
  a.excludedIndustries.join("|") === b.excludedIndustries.join("|") &&
  a.preferredCompanyTypes.join("|") === b.preferredCompanyTypes.join("|") &&
  a.excludedCompanyTypes.join("|") === b.excludedCompanyTypes.join("|") &&
  a.preferredSkills.join("|") === b.preferredSkills.join("|") &&
  a.excludedSkills.join("|") === b.excludedSkills.join("|");

/** Shared look: white field cards on a pale panel, 13px labels, CM blue instead of Jobright green. */
const CARD = "rounded-xl bg-white border border-[#E2E6EE] p-4 space-y-3";
const LABEL = "text-[13px] font-semibold text-[#0B1437] block";
const OPTION_BASE = "flex items-center gap-3 px-3 py-2.5 rounded-lg text-[13px] font-normal text-[#0B1437] bg-[#F3F5FA] hover:bg-[#E2E6EE] transition cursor-pointer";
const CHECK = "w-5 h-5 rounded-[3px] border-[#C5CCDA] accent-[#1C41BA] cursor-pointer";
const PILL = (on: boolean) => `px-3 py-2.5 rounded-full text-[13px] text-center transition cursor-pointer ${on ? "bg-[#DCE5FF] text-[#1C41BA] font-semibold" : "bg-[#F3F5FA] text-[#0B1437] hover:bg-[#E2E6EE]"}`;
const INPUT = "w-full pl-9 pr-3 py-2.5 rounded-lg bg-[#F3F5FA] text-[13px] text-[#0B1437] placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#BFCBF3]";

interface AllFiltersDrawerProps {
  isOpen: boolean;
  onClose: () => void;
  filters: JobFilterValues;
  /** Return false (or a promise of false) to reject the apply: the drawer then stays open and keeps the draft. Anything else, including void, closes it. */
  onApply: (updated: JobFilterValues) => void | boolean | Promise<boolean | void>;
  onResetAll: () => void;
  activeCount: number;
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
  /** Saved-priorities context (display only; never merged into the draft or Apply). */
  savedPriorities?: { summary: string; onEdit: () => void };
  /**
   * Required-years control state, supplied by the page. Absent = unavailable (control disabled, nothing applied).
   * ready: server says the years predicate can run. tabSupported: only the Recommended feed applies it.
   * saved: the user's saved range, display only (shown for the "Saved range" choice).
   */
  yearsControl?: { ready: boolean; tabSupported: boolean; checking?: boolean; saved?: { min: number | null; max: number | null } | null };
  /** Called each time the drawer opens so the page can refresh its (fail-closed) readiness before a years choice is made. */
  onYearsRecheck?: () => void;
  /** Paid account. The company controls read COMPANY_FILTER_REQUIRES_PRO, which is on: company filtering is paid-only. */
  isPro?: boolean;
  /** The plan answer is not known yet: a Pro-only section is silent rather than shown locked. */
  planUnknown?: boolean;
  /**
   * Saved preferences. The Areas of Interests and Company Insights controls write here (one source of truth with the
   * Preferences sheet), and Apply saves them, so they are applied by the server on every tab instead of only in the
   * request this drawer happens to build. Absent = those controls are not shown.
   */
  preferences?: UserPreferences | null;
  /** Persists the merged preferences once; must reject on failure (Apply then keeps the drawer open). */
  onSavePreferences?: (next: UserPreferences) => Promise<void>;
  /** What the server can apply now (GET /api/jobs/capabilities). Fetched when omitted; a failure means false. */
  capabilities?: { industryFilter?: boolean; companyTypeFilter?: boolean; titleExclusions?: boolean; excludedSkillsFilter?: boolean; preferredSkillsRanking?: boolean };
  /** This account's plan, for the one control that only acts for Pro (preferred-skill ordering). */
  accountPlan?: "pro" | "free" | "unknown";
  /**
   * The saved country, used ONLY to fill an empty Country control. Without it, opening All Filters while the feed
   * was narrowed by the saved country showed no country selected, and Confirm wrote that emptiness back: applying
   * a search filter silently cleared a saved preference (owner report, 12 Dec). The saved value becomes an
   * explicit one of the same value, so Apply leaves the feed exactly where it was.
   */
  savedFallback?: { countryCode?: string };
  /** The reader's tier as the page resolved it, carried onto category_selected. */
  categoryTier?: CategoryTier;
  /** The request's salary-floor currency, so the drawer's salary chip prints the same reading as the chip and the row. */
  salaryCurrency?: string | null;
}

export default function AllFiltersDrawer({
  isOpen,
  onClose,
  filters,
  onApply,
  onResetAll,
  activeCount,
  triggerRef,
  savedPriorities,
  yearsControl,
  onYearsRecheck,
  isPro = true,
  planUnknown = false,
  preferences = null,
  onSavePreferences,
  capabilities,
  accountPlan = "unknown",
  savedFallback,
  categoryTier,
  salaryCurrency,
}: AllFiltersDrawerProps) {
  // An explicit choice always wins; the saved country fills the control only when the reader has not set one.
  const seedDraft = (f: JobFilterValues): JobFilterValues => ({
    ...f,
    countryCode: f.countryCode || savedFallback?.countryCode || "",
  });
  // A capability read that never answers must not leave the control saying "checking" for ever. Declared with
  // the other hooks, above the `!isOpen` early return, so the hook order is the same on every render.
  const yearsCheckingSettled = useSettlesAfter(Boolean(yearsControl?.checking), SETTLE_BOUND_MS);
  const [draft, setDraft] = useState<JobFilterValues>(() => seedDraft(filters));
  const [activeSection, setActiveSection] = useState<SectionId>("basic");
  const [openExcl, setOpenExcl] = useState(false);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const lockRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => () => { if (lockRef.current) clearTimeout(lockRef.current); }, []);
  // Scroll room under the last section so every rail item (even a short last one) can reach the top of the panel.
  const [tailRoom, setTailRoom] = useState(0);
  useLayoutEffect(() => {
    if (!isOpen) return;
    const measure = () => {
      const panel = panelRef.current;
      const last = panel?.querySelector<HTMLElement>('[data-section="hidden"]');
      if (!panel || !last) return;
      setTailRoom(Math.max(0, panel.clientHeight - last.offsetHeight - 8));
    };
    measure();
    const panel = panelRef.current;
    let ro: ResizeObserver | undefined;
    if (typeof ResizeObserver !== "undefined" && panel) {
      ro = new ResizeObserver(measure);
      ro.observe(panel);
    }
    window.addEventListener("resize", measure);
    return () => { ro?.disconnect(); window.removeEventListener("resize", measure); };
  }, [isOpen]);
  const listsEnabled = savedFeedConstraintsEnforced();
  const drawerRef = useRef<HTMLDivElement | null>(null);

  // Saved-preference controls: seeded from the committed preferences on every open, saved on Apply.
  const [prefDraft, setPrefDraft] = useState<PrefDraft>(() => prefDraftFrom(preferences));
  const [prefSaveError, setPrefSaveError] = useState<string | null>(null);
  useEffect(() => {
    if (!isOpen) return;
    setPrefDraft(prefDraftFrom(preferences));
    setPrefSaveError(null);
  }, [isOpen, preferences]);

  // What the server can apply right now. Never carried over: closed, a new open, a failed answer all mean false,
  // so a control is only shown when the server would honour it.
  const NO_CAPS = { industryFilter: false, companyTypeFilter: false, titleExclusions: false, excludedSkillsFilter: false, preferredSkillsRanking: false };
  const [fetchedCaps, setFetchedCaps] = useState(NO_CAPS);
  useEffect(() => {
    setFetchedCaps(NO_CAPS);
    if (!isOpen || capabilities || typeof fetch !== "function") return;
    let cancelled = false;
    fetch("/api/jobs/capabilities", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (cancelled) return;
        setFetchedCaps(j ? {
          industryFilter: j.industryFilter === true,
          companyTypeFilter: j.companyTypeFilter === true,
          titleExclusions: j.titleExclusions === true,
          excludedSkillsFilter: j.excludedSkillsFilter === true,
          preferredSkillsRanking: j.preferredSkillsRanking === true,
        } : NO_CAPS);
      })
      .catch(() => { if (!cancelled) setFetchedCaps(NO_CAPS); });
    return () => { cancelled = true; };
  }, [isOpen, capabilities]);
  const caps = {
    industryFilter: capabilities?.industryFilter ?? fetchedCaps.industryFilter,
    companyTypeFilter: capabilities?.companyTypeFilter ?? fetchedCaps.companyTypeFilter,
    titleExclusions: capabilities?.titleExclusions ?? fetchedCaps.titleExclusions,
    excludedSkillsFilter: capabilities?.excludedSkillsFilter ?? fetchedCaps.excludedSkillsFilter,
    preferredSkillsRanking: capabilities?.preferredSkillsRanking ?? fetchedCaps.preferredSkillsRanking,
  };
  // Company filtering: one gate for the whole product (COMPANY_FILTER_REQUIRES_PRO, on: paid-only, as on 6 Dec).
  const companyLocked = COMPANY_FILTER_REQUIRES_PRO && !isPro;
  // Unknown plan: the paid-only section is not drawn at all - a lock that unlocks is its own wrong claim.
  const companySilent = companyLocked && planUnknown;
  // A preference control is only offered when the server would apply it: a visible control that cannot change
  // the feed is the exact thing this change is meant to remove.
  const prefsEditable = Boolean(preferences && onSavePreferences);
  const industryAvailable = prefsEditable && caps.industryFilter;
  const companyTypeAvailable = prefsEditable && caps.companyTypeFilter;
  const exclusionsAvailable = prefsEditable && caps.titleExclusions;
  const preferredSkillsAvailable = prefsEditable && caps.preferredSkillsRanking && accountPlan === "pro";
  const excludedSkillsAvailable = prefsEditable && caps.excludedSkillsFilter;

  const recheckRef = useRef(onYearsRecheck);
  const confirmingRef = useRef(false);
  // One generation per open/close of the drawer (and unmount): a Confirm that settles after the session ended
  // (closed, reopened, unmounted) can neither close nor unlock the newer session.
  const sessionRef = useRef(0);
  useEffect(() => {
    sessionRef.current++;
    confirmingRef.current = false;
    return () => {
      sessionRef.current++;
    };
  }, [isOpen]);
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);
  recheckRef.current = onYearsRecheck;
  useEffect(() => {
    if (isOpen) recheckRef.current?.();
  }, [isOpen]);

  // Initialize draft when drawer opens
  useEffect(() => {
    if (isOpen) {
      setDraft(seedDraft(filters));
    }
  }, [isOpen, filters]);

  // Move focus into the dialog on open; give it back on every close path (confirm, Esc, X, backdrop, parent close).
  useEffect(() => {
    if (!isOpen) return;
    const prev = document.activeElement as HTMLElement | null;
    const trig = triggerRef?.current ?? null;
    const raf = requestAnimationFrame(() => {
      const d = drawerRef.current;
      if (d && !d.contains(document.activeElement)) d.querySelector<HTMLElement>("button")?.focus();
    });
    return () => {
      cancelAnimationFrame(raf);
      const target = trig ?? prev;
      if (target && target.isConnected) target.focus();
    };
  }, [isOpen, triggerRef]);

  // Handle Escape key and focus trap
  useEffect(() => {
    if (!isOpen) return;

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        onClose();
        return;
      }
      if (e.key === "Tab" && drawerRef.current) {
        if (!drawerRef.current.contains(document.activeElement)) {
          e.preventDefault();
          drawerRef.current.querySelector<HTMLElement>("button")?.focus();
          return;
        }
        const focusable = drawerRef.current.querySelectorAll<HTMLElement>(
          'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
        );
        if (focusable.length === 0) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];

        if (e.shiftKey) {
          if (document.activeElement === first) {
            e.preventDefault();
            last?.focus();
          }
        } else {
          if (document.activeElement === last) {
            e.preventDefault();
            first?.focus();
          }
        }
      }
    };

    document.addEventListener("keydown", handleKeyDown);
    const origOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.body.style.overflow = origOverflow;
    };
  }, [isOpen, onClose, triggerRef]);

  if (!isOpen) return null;

  // Multi-select helper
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

  const setList = (key: ListKey, values: string[]) => setDraft((p) => ({ ...p, [key]: values }));

  const yearsOn = Boolean(yearsControl?.ready && yearsControl.tabSupported && !yearsControl.checking);

  const toggleIndustry = (field: "preferredIndustries" | "excludedIndustries", id: IndustryId) =>
    setPrefDraft((p) => ({ ...p, [field]: p[field].includes(id) ? p[field].filter((x) => x !== id) : [...p[field], id] }));

  const toggleCompanyType = (field: "preferredCompanyTypes" | "excludedCompanyTypes", id: CompanyCategoryId) =>
    setPrefDraft((p) => ({ ...p, [field]: p[field].includes(id) ? p[field].filter((x) => x !== id) : [...p[field], id] }));

  // Add/remove a free-text preference list (skills). Values are normalized and capped exactly as the sheet saves them.
  const tagList = (label: string, values: string[], onChange: (v: string[]) => void, help?: string) => (
    <div className="space-y-2">
      <span className={LABEL}>{label}</span>
      {values.length > 0 && (
        <div className="flex flex-wrap gap-2">
          {values.map((v) => (
            <span key={v} className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg bg-[#DCE5FF] text-[12px] text-[#0B1437]">
              {v}
              <button type="button" aria-label={`Remove ${label} ${v}`} onClick={() => onChange(values.filter((x) => x !== v))} className="text-[#3A4566] hover:text-[#0B1437] cursor-pointer">
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const input = e.currentTarget.elements.namedItem("value") as HTMLInputElement;
          onChange(normalizeSkillList([...values, input.value]));
          input.value = "";
        }}
      >
        <input name="value" aria-label={`Add ${label}`} maxLength={100} placeholder={`Add ${label.toLowerCase()}`} className="flex-1 px-3 py-2.5 rounded-lg bg-[#F3F5FA] text-[13px] text-[#0B1437] placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#BFCBF3]" />
        <button type="submit" className="inline-flex items-center gap-1 px-3 rounded-lg bg-[#F3F5FA] hover:bg-[#E2E6EE] text-[13px] text-[#0B1437] cursor-pointer">
          <Plus className="w-3.5 h-3.5" />
          Add
        </button>
      </form>
      {help && <p className="text-[11px] leading-snug text-[#8A94AE] italic">{help}</p>}
    </div>
  );

  const handleConfirm = () => {
    if (confirmingRef.current) return;
    const session = sessionRef.current;
    // Years are applied only when the control was usable; otherwise undefined keeps the page's current choice.
    const settle = (result: boolean | void) => {
      if (session !== sessionRef.current || !mountedRef.current) return; // a stale settle must not touch a newer session
      confirmingRef.current = false;
      // Explicit rejection keeps the drawer open with the draft; success and void close it, as before.
      if (result === false) return;
      onClose();
    };
    const fail = () => {
      if (session === sessionRef.current) confirmingRef.current = false; // rejection: stay open, keep the draft
    };
    confirmingRef.current = true;
    setPrefSaveError(null);
    const applyNow = (): ReturnType<typeof onApply> =>
      onApply({ ...draft, requiredYears: yearsOn ? normalizeExplicitYears(draft.requiredYears) : undefined });
    // The Areas of Interests / Company Insights controls are saved preferences, not request-only filters: save them
    // first, once, and only then apply. A failed save keeps the drawer open with the draft instead of applying a
    // filter whose saved value did not land.
    const prefsDirty = Boolean(preferences && onSavePreferences && !samePrefDraft(prefDraft, prefDraftFrom(preferences)));
    let result: ReturnType<typeof onApply>;
    try {
      result =
        prefsDirty && preferences && onSavePreferences
          ? onSavePreferences({
              ...preferences,
              preferredIndustries: prefDraft.preferredIndustries,
              excludedIndustries: prefDraft.excludedIndustries,
              preferredCompanyTypes: prefDraft.preferredCompanyTypes,
              excludedCompanyTypes: prefDraft.excludedCompanyTypes,
              preferredSkills: prefDraft.preferredSkills,
              excludedSkills: prefDraft.excludedSkills,
              preferenceExclusions: {
                ...(preferences.preferenceExclusions ?? {}),
                roleTrack: prefDraft.roleTrack,
                excludeStaffingAgencies: prefDraft.excludeStaffingAgencies,
              },
            })
              .then(() => applyNow())
              .catch((err) => {
                if (session === sessionRef.current && mountedRef.current) {
                  setPrefSaveError("Your filter changes could not be saved, so nothing was applied. Try again.");
                }
                throw err;
              })
          : applyNow();
    } catch {
      fail();
      return;
    }
    if (result && typeof (result as Promise<unknown>).then === "function") {
      // Async apply: closes only after it settles, so callers that return void keep the synchronous close.
      (result as Promise<boolean | void>).then(settle, fail);
    } else {
      settle(result as boolean | void);
    }
  };

  const handleResetDraft = () => {
    setDraft({
      ...(listsEnabled ? { excludedTitles: [], includedCompanies: [], excludedCompanies: [] } : {}),
      countryCode: "",
      location: "",
      category: "",
      jobFunctionCategory: "",
      jobFunctionSection: "",
      jobFunctionPill: "",
      level: "",
      jobType: "",
      workModel: "",
      datePosted: "",
      experience: "",
      salaryMin: "",
      sourceType: "",
      company: "",
      ...(yearsOn ? { requiredYears: { mode: "inherit" } as ExplicitYears } : {}),
      hidden: false,
      // Same scope as the bar's Clear all: sort goes back to the default ("match") as well.
      sort: "match",
    });
  };

  // Selected-filter chips under the header: first three, then "+N Filters" (same idea as the reference).
  const chips: Array<{ key: string; label: string; remove: () => void }> = [];
  const split = (v: string) => v.split(",").map((x) => x.trim()).filter(Boolean);
  if (draft.countryCode) chips.push({ key: "cc", label: `Country: ${draft.countryCode}`, remove: () => setDraft((p) => ({ ...p, countryCode: "" })) });
  if (draft.location) chips.push({ key: "loc", label: draft.location, remove: () => setDraft((p) => ({ ...p, location: "" })) });
  if (draft.category) chips.push({ key: "cat", label: jobFunctionLabel(draft.category), remove: () => setDraft((p) => ({ ...p, category: "" })) });
  if (draft.jobFunctionCategory) chips.push({ key: "jf", label: draft.jobFunctionPill || draft.jobFunctionSection || draft.jobFunctionCategory, remove: () => setDraft((p) => ({ ...p, jobFunctionCategory: "", jobFunctionSection: "", jobFunctionPill: "" })) });
  for (const l of split(draft.level || "")) chips.push({ key: `lvl-${l}`, label: EXPERIENCE_LEVEL_LABELS[l as keyof typeof EXPERIENCE_LEVEL_LABELS] || l, remove: () => toggleMulti("level", l) });
  for (const t of split(draft.jobType || "")) chips.push({ key: `jt-${t}`, label: filterValueLabel(JOB_TYPE_FILTER_LABELS, t), remove: () => toggleMulti("jobType", t) });
  for (const w of split(draft.workModel || "")) chips.push({ key: `wm-${w}`, label: filterValueLabel(WORK_MODEL_FILTER_LABELS, w), remove: () => toggleMulti("workModel", w) });
  if (draft.datePosted && draft.datePosted !== "all") chips.push({ key: "dp", label: filterValueLabel(DATE_POSTED_FILTER_LABELS, draft.datePosted), remove: () => setDraft((p) => ({ ...p, datePosted: "" })) });
  if (draft.experience && draft.experience !== "all" && draft.experience !== "All Experience") chips.push({ key: "exp", label: draft.experience, remove: () => setDraft((p) => ({ ...p, experience: "" })) });
  if (draft.salaryMin) chips.push({ key: "sal", label: salaryLabel(String(draft.salaryMin), salaryCurrency), remove: () => setDraft((p) => ({ ...p, salaryMin: "" })) });
  if (yearsOn && draft.requiredYears?.mode === "any") chips.push({ key: "yrs", label: "Any years required", remove: () => setDraft((p) => ({ ...p, requiredYears: { mode: "inherit" } })) });
  if (yearsOn && draft.requiredYears?.mode === "range" && (draft.requiredYears.min != null || draft.requiredYears.max != null)) {
    const { min, max } = draft.requiredYears;
    chips.push({ key: "yrs", label: min != null && max != null ? `${min}-${max} yrs required` : min != null ? `${min}+ yrs required` : `Up to ${max} yrs required`, remove: () => setDraft((p) => ({ ...p, requiredYears: { mode: "inherit" } })) });
  }
  if (draft.company) chips.push({ key: "co", label: draft.company, remove: () => setDraft((p) => ({ ...p, company: "" })) });
  if (draft.sourceType) chips.push({ key: "src", label: `Source: ${filterValueLabel(SOURCE_TYPE_FILTER_LABELS, draft.sourceType)}`, remove: () => setDraft((p) => ({ ...p, sourceType: "" })) });
  if (draft.hidden) chips.push({ key: "hid", label: "Hidden Jobs", remove: () => setDraft((p) => ({ ...p, hidden: false })) });

  // Badge rule (one number everywhere): one shared function, so the drawer header and the All Filters button can
  // never disagree (audit, 13 Dec: the button read 1 while this header read 2 for the same state).
  const groupCount = activeFilterGroupCount(draft, { yearsOn });
  if (listsEnabled) {
    for (const k of ["excludedTitles", "includedCompanies", "excludedCompanies"] as const)
      for (const v of draft[k] ?? []) chips.push({ key: `${k}-${v}`, label: LIST_CHIP[k] + v, remove: () => setList(k, (draft[k] ?? []).filter((x) => x !== v)) });
  }
  // Every active filter is shown as a chip, up to eight of them: the reference desktop panel shows eight and
  // counts the rest into one "+N Filters" pill, where this drawer used to stop at three (owner, 18 Dec).
  const chipLimit = 8;

  const goTo = (id: SectionId) => {
    setActiveSection(id);
    // Keep the clicked item highlighted while the smooth scroll settles (a short last section can never reach the top).
    if (lockRef.current) clearTimeout(lockRef.current);
    lockRef.current = setTimeout(() => { lockRef.current = null; }, 900);
    const panel = panelRef.current;
    const el = panel?.querySelector<HTMLElement>(`[data-section="${id}"]`);
    if (panel && el) panel.scrollTo?.({ top: el.offsetTop - panel.offsetTop - 8, behavior: "smooth" });
  };
  const onPanelScroll = () => {
    const panel = panelRef.current;
    if (!panel || lockRef.current) return;
    const edge = panel.scrollTop + 80;
    let current: SectionId = "basic";
    for (const sec of SECTIONS) {
      const el = panel.querySelector<HTMLElement>(`[data-section="${sec.id}"]`);
      if (el && el.offsetTop - panel.offsetTop <= edge) current = sec.id;
    }
    setActiveSection(current);
  };

  const unavailable = (text: string) => (
    <p className="rounded-xl border border-dashed border-[#C5CCDA] bg-[#F1F3F7] px-3 py-2.5 text-xs leading-relaxed text-[#8A94AE]">{text}</p>
  );
  // A requested control with no data source yet: visible, labelled, never saved or counted (same wording as the phone sheet).
  const pending = (label: string, reason: string = "This control isn't enabled yet.") => (
    <div key={label} className="flex items-start gap-2.5 rounded-xl border border-dashed border-[#C5CCDA] bg-[#F8FAFC] px-3 py-2.5" aria-disabled="true">
      <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[#94A3B8]" aria-hidden="true" />
      <div className="min-w-0">
        <p className="text-[13px] font-semibold text-[#3A4566]">
          {label} <span className="ml-1 rounded-full bg-[#E2E6EE] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[#3A4566]">Unavailable</span>
        </p>
        <p className="mt-0.5 text-[12px] leading-snug text-[#8A94AE]">{reason}</p>
      </div>
    </div>
  );
  const sectionHead = (title: string) => <h3 className="text-base font-semibold text-[#0B1437]">{title}</h3>;
  const clearBtn = (label: string, onClick: () => void) => (
    <button type="button" onClick={onClick} aria-label={label} className="inline-flex items-center gap-1 text-[13px] text-[#0B1437] hover:text-[#1C41BA] cursor-pointer">
      <Eraser className="w-4 h-4" aria-hidden="true" />
      Clear All
    </button>
  );
  const checkTiles = (key: "level" | "jobType" | "workModel", items: Array<{ id: string; label: string }>, full?: string) => (
    <div className="grid grid-cols-2 gap-2">
      {items.map((item) => (
        <label key={item.id} className={`${OPTION_BASE} ${full === item.id ? "col-span-2" : ""}`}>
          <input type="checkbox" checked={isSelected(key, item.id)} onChange={() => toggleMulti(key, item.id)} className={CHECK} />
          <span>{item.label}</span>
        </label>
      ))}
    </div>
  );
  const textList = (key: ListKey) => (
    <div className="space-y-2">
      <span className={LABEL}>{LIST_LABELS[key]}</span>
      {!!draft[key]?.length && (
        <div className="flex flex-wrap gap-2">
          {draft[key]!.map((v) => (
            <span key={v} className="inline-flex items-center gap-1.5 h-8 px-2.5 rounded-lg bg-[#DCE5FF] text-[12px] text-[#0B1437]">
              {v}
              <button type="button" aria-label={`Remove ${LIST_LABELS[key]} ${v}`} onClick={() => setList(key, (draft[key] ?? []).filter((x) => x !== v))} className="text-[#3A4566] hover:text-[#0B1437] cursor-pointer">
                <X className="w-3 h-3" />
              </button>
            </span>
          ))}
        </div>
      )}
      <form
        className="flex gap-2"
        onSubmit={(e) => {
          e.preventDefault();
          const input = e.currentTarget.elements.namedItem("value") as HTMLInputElement;
          setList(key, normalizeTextList([...(draft[key] ?? []), input.value]));
          input.value = "";
        }}
      >
        <input name="value" aria-label={`Add ${LIST_LABELS[key]}`} maxLength={100} placeholder={`Add ${LIST_LABELS[key].toLowerCase()}`} className="flex-1 px-3 py-2.5 rounded-lg bg-[#F3F5FA] text-[13px] text-[#0B1437] placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#BFCBF3]" />
        <button type="submit" className="inline-flex items-center gap-1 px-3 rounded-lg bg-[#F3F5FA] hover:bg-[#E2E6EE] text-[13px] text-[#0B1437] cursor-pointer">
          <Plus className="w-3.5 h-3.5" />
          Add
        </button>
      </form>
    </div>
  );

  return (
    <>
      {/* Dimmed backdrop */}
      <div className="fixed inset-0 bg-[#0B1437]/50 z-[70] backdrop-blur-xs transition-opacity" onClick={onClose} role="presentation" aria-hidden="true" />

      {/* Drawer container (872px on wide desktop) */}
      <div
        ref={drawerRef}
        role="dialog"
        aria-modal="true"
        aria-label="All Filters"
        className="fixed inset-y-0 right-0 z-[71] w-full max-w-[872px] bg-white shadow-2xl flex flex-col font-sans animate-in slide-in-from-right duration-300"
      >
        {/* HEADER: back chevron, title + count, Reset All, Confirm */}
        <div className="flex items-center justify-between px-5 pt-4 pb-3 shrink-0 bg-white">
          <div className="flex items-center gap-3">
            <button
              type="button"
              onClick={onClose}
              aria-label="Close all filters drawer"
              className="w-9 h-9 min-h-[44px] min-w-[44px] rounded-lg flex items-center justify-center text-[#0B1437] hover:bg-[#F3F5FA] transition cursor-pointer"
            >
              <ChevronRight className="w-5 h-5" />
            </button>
            <div className="flex items-center gap-2 rounded-full border border-[#E2E6EE] bg-white px-4 py-1.5">
              <h2 className="text-lg font-bold text-[#0B1437]">All Filters</h2>
              {groupCount > 0 && (
                <span className="px-2 py-0.5 rounded-full bg-[#1C41BA] text-white text-xs font-bold">{groupCount}</span>
              )}
            </div>
          </div>
          <div className="flex items-center gap-3">
            <button type="button" onClick={handleResetDraft} className="text-[13px] font-semibold text-[#8A94AE] hover:text-[#0B1437] hover:underline px-2 py-1 cursor-pointer">
              Reset All
            </button>
            <button
              type="button"
              onClick={handleConfirm}
              className="h-10 px-6 rounded-full bg-[#1C41BA] hover:bg-[#1C41BA] active:bg-[#1C41BA] text-white text-sm font-bold shadow-sm transition min-h-[44px] cursor-pointer"
            >
              Confirm
            </button>
          </div>
        </div>

        {prefSaveError && (
          <p role="alert" className="mx-5 mb-2 rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-800">{prefSaveError}</p>
        )}

        {/* SELECTED CHIPS */}
        {chips.length > 0 && (
          <div data-testid="af-chips" className="flex flex-wrap items-center gap-2 px-5 pb-3 border-b border-[#E2E6EE] shrink-0 bg-white">
            {chips.slice(0, chipLimit).map((c) => (
              <span key={c.key} className="inline-flex items-center gap-1.5 h-7 pl-3 pr-1.5 rounded-full bg-[#F3F5FA] text-[13px] text-[#0B1437]">
                {c.label}
                <button type="button" onClick={c.remove} aria-label={`Remove ${c.label}`} className="text-[#8A94AE] hover:text-[#0B1437] cursor-pointer">
                  <X className="w-3 h-3" />
                </button>
              </span>
            ))}
            {chips.length > chipLimit && (
              <span className="inline-flex items-center h-7 px-2.5 rounded-full bg-[#DCE5FF] text-[13px] font-semibold text-[#1C41BA]">+{chips.length - chipLimit} Filters</span>
            )}
          </div>
        )}
        {chips.length === 0 && <div className="border-b border-[#E2E6EE] shrink-0" />}

        {/* BODY: left rail + one continuous scrolling form */}
        <div className="flex-1 flex min-h-0 overflow-hidden">
          <nav aria-label="Filter sections" className="w-[260px] shrink-0 p-3 space-y-1 bg-white hidden md:block overflow-y-auto">
            {SECTIONS.map((sec) => (
              <button
                key={sec.id}
                type="button"
                onClick={() => goTo(sec.id)}
                aria-current={activeSection === sec.id ? "true" : undefined}
                className={`w-full text-left px-3 py-2.5 rounded-lg transition cursor-pointer ${activeSection === sec.id ? "bg-[#F3F5FA]" : "hover:bg-[#F1F3F7]"}`}
              >
                <p className={`text-[15px] font-semibold ${activeSection === sec.id ? "text-[#1C41BA]" : "text-[#0B1437]"}`}>{sec.title}</p>
                <p className="text-[11px] text-[#8A94AE] font-normal truncate">{sec.sub}</p>
              </button>
            ))}
            <div className="mt-4 rounded-xl bg-[#EEF2FF] px-3 py-3 text-[13px] leading-snug text-[#0B1437]">
              <p className="font-bold">Applying for Intern/New Grad?</p>
              <p className="mt-0.5">
                Pick <span className="underline">Intern / New Grad</span> under Experience Level.
              </p>
            </div>
          </nav>

          <div ref={panelRef} onScroll={onPanelScroll} className="flex-1 p-5 overflow-y-auto space-y-6 bg-[#F1F3F7]">
            {savedPriorities && <SavedPrioritiesNote where="drawer" summary={savedPriorities.summary} onEdit={savedPriorities.onEdit} />}

            {/* 1. BASIC JOB CRITERIA */}
            <section data-section="basic" aria-label="Basic Job Criteria" className="space-y-4">
              {sectionHead("Basic Job Criteria")}

              <div className={CARD}>
                <span className={LABEL}>Job Function</span>
                <JobFunctionPicker
                  value={draft.category}
                  onChange={(v) => setDraft((p) => ({ ...p, category: v }))}
                  idPrefix="af-job-category"
                  tier={categoryTier}
                  selection={{
                    category: draft.jobFunctionCategory || "",
                    section: draft.jobFunctionSection || "",
                    pill: draft.jobFunctionPill || "",
                  }}
                  onSelect={(sel) =>
                    setDraft((p) => ({
                      ...p,
                      category: "",
                      jobFunctionCategory: sel?.category ?? "",
                      jobFunctionSection: sel?.section ?? "",
                      jobFunctionPill: sel?.pill ?? "",
                    }))
                  }
                />
              </div>

              {listsEnabled && (
                <div className="rounded-xl bg-white border border-[#E2E6EE]">
                  <button
                    type="button"
                    onClick={() => setOpenExcl((v) => !v)}
                    aria-expanded={openExcl}
                    className="w-full flex items-center justify-between px-4 py-3 text-[13px] font-semibold text-[#0B1437] cursor-pointer"
                  >
                    Excluded Title
                    <ChevronDown className={`w-4 h-4 transition-transform ${openExcl ? "rotate-180" : ""}`} />
                  </button>
                  {openExcl && <div className="px-4 pb-4">{textList("excludedTitles")}</div>}
                </div>
              )}

              <div className={CARD}>
                <span className={LABEL}>Job Type</span>
                {checkTiles("jobType", [
                  { id: "full-time", label: "Full-time" },
                  { id: "contract", label: "Contract" },
                  { id: "part-time", label: "Part-time" },
                  { id: "internship", label: "Internship" },
                ])}
              </div>

              <div className={CARD}>
                <span className={LABEL}>Work Model</span>
                {checkTiles(
                  "workModel",
                  [
                    { id: "onsite", label: "Onsite" },
                    { id: "hybrid", label: "Hybrid" },
                    { id: "remote", label: "Remote anywhere" },
                  ],
                  "remote"
                )}
                <p className="text-[11px] text-[#8A94AE] italic">Heuristic match on remote flag & location</p>
              </div>

              <div className={CARD}>
                <span className={LABEL}>Experience</span>
                <div className="flex flex-wrap gap-2" role="group" aria-label="Experience">
                  {["All Experience", "1-3 Years", "3-5 Years", "5+ Years", "8+ Years"].map((e) => {
                    const v = e === "All Experience" ? "" : e;
                    const on = (draft.experience || "") === v;
                    return (
                      <button
                        key={e}
                        type="button"
                        aria-pressed={on}
                        onClick={() => setDraft((p) => ({ ...p, experience: v }))}
                        className={`px-3 py-1.5 rounded-lg text-[13px] transition cursor-pointer ${on ? "bg-[#DCE5FF] text-[#1C41BA] font-semibold ring-1 ring-[#BFCBF3]" : "bg-[#F3F5FA] text-[#0B1437] hover:bg-[#E2E6EE]"}`}
                      >
                        {e}
                      </button>
                    );
                  })}
                </div>
              </div>

              <div className={CARD}>
                <div className="flex items-center justify-between">
                  <span className={LABEL}>Location</span>
                </div>
                <div className="grid grid-cols-3 sm:grid-cols-6 gap-2" role="group" aria-label="Country">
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
                      className={PILL((draft.countryCode || "") === item.code)}
                    >
                      {item.label}
                    </button>
                  ))}
                </div>
                <div className="relative">
                  <Search className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                  <input
                    aria-label="City or specific area"
                    type="text"
                    placeholder="City or specific area, e.g. San Francisco, London"
                    value={draft.location}
                    onChange={(e) => setDraft((p) => ({ ...p, location: e.target.value }))}
                    className={INPUT}
                  />
                </div>
              </div>

              <div className={CARD}>
                <span className={LABEL}>Experience Level</span>
                {checkTiles(
                  "level",
                  CANONICAL_EXPERIENCE_LEVELS.map((l) => ({ id: l, label: EXPERIENCE_LEVEL_LABELS[l] }))
                )}
                <p className="text-[11px] text-[#8A94AE] italic">Heuristic match on title keywords</p>
              </div>

              <div className={CARD}>
                <span className={LABEL}>Years of experience required</span>
                {yearsControl?.checking && !yearsCheckingSettled ? (
                  unavailable("Checking whether required years can be used...")
                ) : !yearsControl || !yearsControl.ready || yearsControl?.checking ? (
                  unavailable("Required years of experience is not available right now.")
                ) : !yearsControl.tabSupported ? (
                  unavailable("Required years applies to the Recommended feed only. Switch to Recommended to use it.")
                ) : (
                  <>
                    <div className="grid grid-cols-1 gap-2" role="radiogroup" aria-label="Required years mode">
                      {(
                        [
                          ["inherit", "Saved range", yearsControl.saved && (yearsControl.saved.min != null || yearsControl.saved.max != null)
                            ? `Using your saved range: ${yearsControl.saved.min ?? 0}-${yearsControl.saved.max ?? "no upper limit"} yrs`
                            : "You have no saved range, so no years limit applies"],
                          ["any", "Any", "No years limit, even if you saved a range"],
                          ["range", "Set a range", "Replaces your saved range for this search"],
                        ] as const
                      ).map(([mode, title, sub]) => {
                        const cur = (draft.requiredYears ?? { mode: "inherit" }).mode;
                        return (
                          <label key={mode} className={`${OPTION_BASE} items-start ${cur === mode ? "bg-[#DCE5FF]" : ""}`}>
                            <input
                              type="radio"
                              name="required-years-mode"
                              checked={cur === mode}
                              onChange={() => setDraft((p) => ({
                                ...p,
                                requiredYears: mode === "range" ? { mode: "range", min: p.requiredYears?.mode === "range" ? p.requiredYears.min : null, max: p.requiredYears?.mode === "range" ? p.requiredYears.max : null } : { mode },
                              }))}
                              aria-label={title}
                              className={CHECK}
                            />
                            <span className="flex flex-col">
                              <span>{title}</span>
                              <span className="text-[11px] text-[#8A94AE]">{sub}</span>
                            </span>
                          </label>
                        );
                      })}
                    </div>
                    {draft.requiredYears?.mode === "range" && (
                      <div className="grid grid-cols-2 gap-3">
                        {(["min", "max"] as const).map((k) => {
                          const r = draft.requiredYears as Extract<ExplicitYears, { mode: "range" }>;
                          return (
                            <label key={k} className="flex flex-col gap-1 text-[12px] font-semibold text-[#0B1437]">
                              {k === "min" ? "Min years" : "Max years"}
                              <input
                                type="number"
                                inputMode="numeric"
                                min={0}
                                max={40}
                                step={1}
                                
                                placeholder={k === "min" ? "e.g. 2" : "No limit"}
                                value={r[k] ?? ""}
                                onChange={(e) => {
                                  const raw = e.target.value.trim();
                                  const n = raw === "" ? null : Math.min(40, Math.max(0, Math.floor(Number(raw))));
                                  const v = n !== null && Number.isFinite(n) ? n : null;
                                  setDraft((p) => {
                                    const cur = p.requiredYears?.mode === "range" ? p.requiredYears : { mode: "range" as const, min: null, max: null };
                                    const next = { ...cur, [k]: v };
                                    if (next.min != null && next.max != null && next.min > next.max) {
                                      if (k === "min") next.max = next.min; else next.min = next.max;
                                    }
                                    return { ...p, requiredYears: next };
                                  });
                                }}
                                className="h-10 rounded-lg bg-[#F3F5FA] border border-transparent px-3 text-sm text-[#0B1437] placeholder:text-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#1C41BA]"
                              />
                            </label>
                          );
                        })}
                      </div>
                    )}
                    <p className="text-[11px] text-[#8A94AE] italic">Uses the years a posting states. Jobs that state no years are still included. Separate from Experience Level. An empty range is treated as Saved range, and a range that covers everything as Any.</p>
                  </>
                )}
              </div>

              <div className={CARD}>
                <div className="flex items-center justify-between">
                  <span className={LABEL}>Date Posted</span>
                  {clearBtn("Clear date posted", () => setDraft((p) => ({ ...p, datePosted: "" })))}
                </div>
                <div className="grid grid-cols-2 gap-2" role="radiogroup" aria-label="Date posted">
                  {[
                    { id: "24h", label: "Past 24 hours" },
                    { id: "3d", label: "Past 3 days" },
                    { id: "7d", label: "Past week" },
                    { id: "30d", label: "Past month" },
                  ].map((item) => (
                    <label key={item.id} className={OPTION_BASE}>
                      <input
                        type="radio"
                        name="af-date-posted"
                        checked={draft.datePosted === item.id}
                        onChange={() => setDraft((p) => ({ ...p, datePosted: item.id }))}
                        className="w-[18px] h-[18px] accent-[#1C41BA] cursor-pointer"
                      />
                      <span>{item.label}</span>
                    </label>
                  ))}
                </div>
              </div>
            </section>

            {/* 2. AREAS OF INTERESTS */}
            <section data-section="interests" aria-label="Areas of Interests" className="space-y-4">
              {sectionHead("Areas of Interests")}
              {industryAvailable && (
                <div className={CARD} data-testid="industry-filter">
                  <span className={LABEL}>Industry: include only</span>
                  <p className="text-[11px] leading-snug text-[#8A94AE]">Covers jobs whose company has a known industry. Jobs without one are never matched by Include and are never hidden by Exclude.</p>
                  <div className="grid grid-cols-2 gap-2">
                    {INDUSTRY_IDS.map((id) => (
                      <label key={`inc-${id}`} className={OPTION_BASE}>
                        <input
                          type="checkbox"
                          checked={prefDraft.preferredIndustries.includes(id)}
                          onChange={() => toggleIndustry("preferredIndustries", id)}
                          aria-label={`Include ${INDUSTRY_LABELS[id]}`}
                          className={CHECK}
                        />
                        <span>{INDUSTRY_LABELS[id]}</span>
                      </label>
                    ))}
                  </div>
                  <span className={LABEL}>Excluded Industry</span>
                  <div className="grid grid-cols-2 gap-2">
                    {INDUSTRY_IDS.map((id) => (
                      <label key={`exc-${id}`} className={OPTION_BASE}>
                        <input
                          type="checkbox"
                          checked={prefDraft.excludedIndustries.includes(id)}
                          onChange={() => toggleIndustry("excludedIndustries", id)}
                          aria-label={`Exclude ${INDUSTRY_LABELS[id]}`}
                          className={CHECK}
                        />
                        <span>{INDUSTRY_LABELS[id]}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
              {companyTypeAvailable && (
                <div className={CARD} data-testid="company-type-filter">
                  <span className={LABEL}>Company type: include only</span>
                  <p className="text-[11px] leading-snug text-[#8A94AE]">The employer&apos;s kind (MNC, product company, startup), not its sector. Jobs whose company has no type are never matched by Include and never hidden by Exclude.</p>
                  <div className="grid grid-cols-2 gap-2">
                    {COMPANY_CATEGORY_IDS.map((id) => (
                      <label key={`ct-inc-${id}`} className={OPTION_BASE}>
                        <input
                          type="checkbox"
                          checked={prefDraft.preferredCompanyTypes.includes(id)}
                          onChange={() => toggleCompanyType("preferredCompanyTypes", id)}
                          aria-label={`Include company type ${COMPANY_CATEGORY_LABELS[id]}`}
                          className={CHECK}
                        />
                        <span>{COMPANY_CATEGORY_LABELS[id]}</span>
                      </label>
                    ))}
                  </div>
                  <span className={LABEL}>Excluded company type</span>
                  <div className="grid grid-cols-2 gap-2">
                    {COMPANY_CATEGORY_IDS.map((id) => (
                      <label key={`ct-exc-${id}`} className={OPTION_BASE}>
                        <input
                          type="checkbox"
                          checked={prefDraft.excludedCompanyTypes.includes(id)}
                          onChange={() => toggleCompanyType("excludedCompanyTypes", id)}
                          aria-label={`Exclude company type ${COMPANY_CATEGORY_LABELS[id]}`}
                          className={CHECK}
                        />
                        <span>{COMPANY_CATEGORY_LABELS[id]}</span>
                      </label>
                    ))}
                  </div>
                </div>
              )}
              {(preferredSkillsAvailable || prefsEditable) && (
                <div className={CARD}>
                  {preferredSkillsAvailable &&
                    tagList("Preferred skills", prefDraft.preferredSkills, (v) => setPrefDraft((p) => ({ ...p, preferredSkills: v })), "Skills you want more of. Pro ordering moves jobs that list them up.")}
                  {/* Excluded skills are stored now and applied once the database function exists: the control is
                      shown with the truth rather than as a stub that pretends it filters. */}
                  {tagList(
                    "Excluded skills",
                    prefDraft.excludedSkills,
                    (v) => setPrefDraft((p) => ({ ...p, excludedSkills: v })),
                    excludedSkillsAvailable
                      ? "Hides jobs that list one of these skills. Jobs with no skill data stay in."
                      : "Saved, but not applied to your feed yet: filtering by excluded skill needs a database function that is not deployed."
                  )}
                </div>
              )}
              {exclusionsAvailable && (
                <div className={CARD}>
                  <span className={LABEL}>Role type</span>
                  <div className="grid grid-cols-3 gap-2" role="radiogroup" aria-label="Role type">
                    {([["", "Any role"], ["ic", "Individual contributor"], ["manager", "Manager"]] as const).map(([v, label]) => (
                      <label key={v || "any"} className={OPTION_BASE}>
                        <input
                          type="radio"
                          name="af-role-track"
                          checked={(prefDraft.roleTrack ?? "") === v}
                          onChange={() => setPrefDraft((p) => ({ ...p, roleTrack: v === "" ? null : (v as "ic" | "manager") }))}
                          className={CHECK}
                        />
                        <span>{label}</span>
                      </label>
                    ))}
                  </div>
                  <p className="text-[11px] leading-snug text-[#8A94AE] italic">Titles decide: manager/head/director/VP titles are manager roles, clear IC titles are individual contributor, anything unclear stays visible under both.</p>
                </div>
              )}
              {!industryAvailable && !preferredSkillsAvailable && !excludedSkillsAvailable && !exclusionsAvailable &&
                unavailable("Nothing in this section can change your feed right now.")}
            </section>

            {/* 3. COMPANY INSIGHTS */}
            <section data-section="company" aria-label="Company Insights" className="space-y-4">
              {sectionHead("Company Insights")}
              <div className={CARD}>
                {companySilent ? null : companyLocked ? (
                  <>
                    {/* No <label> here: with the box gone there is nothing to label, and a label pointing at an
                        id that is not in the document is announced as an unnamed control. */}
                    <span className={LABEL}>Company</span>
                    <div className="flex items-center gap-2 text-[13px] text-[#94A3B8]">
                      <Lock className="w-3.5 h-3.5 shrink-0" />
                      <span>Pro feature</span>
                    </div>
                  </>
                ) : (
                  <>
                    <label htmlFor="af-company" className={LABEL}>Company</label>
                    <div className="relative">
                      <Building className="w-4 h-4 text-[#94A3B8] absolute left-3 top-1/2 -translate-y-1/2 pointer-events-none" />
                      <input
                        id="af-company"
                        aria-label="Company"
                        type="text"
                        placeholder="e.g. Stripe, OpenAI, Linear..."
                        value={draft.company || ""}
                        onChange={(e) => setDraft((p) => ({ ...p, company: e.target.value }))}
                        className={INPUT}
                      />
                    </div>
                  </>
                )}
              </div>
              <div className={CARD}>
                <span className={LABEL}>Job Source</span>
                <div className="grid grid-cols-2 sm:grid-cols-4 gap-2" role="group" aria-label="Job source">
                  {[
                    { val: "", label: "All sources" },
                    { val: "ats", label: "Direct Portals" },
                    { val: "direct", label: "Employer" },
                    { val: "aggregator", label: "Aggregator" },
                  ].map((item) => (
                    <button key={item.val || "all-sources"} type="button" onClick={() => setDraft((p) => ({ ...p, sourceType: item.val }))} className={PILL((draft.sourceType || "") === item.val)}>
                      {item.label}
                    </button>
                  ))}
                </div>
              </div>
              {listsEnabled && (
                <div className={CARD}>
                  {companySilent ? null : companyLocked ? (
                    <div className="space-y-2">
                      <span className={LABEL}>{LIST_LABELS.includedCompanies}</span>
                      <div className="flex items-center gap-2 text-[13px] text-[#94A3B8]">
                        <Lock className="w-3.5 h-3.5 shrink-0" />
                        <span>Pro feature</span>
                      </div>
                    </div>
                  ) : (
                    textList("includedCompanies")
                  )}
                  {textList("excludedCompanies")}
                </div>
              )}
              {exclusionsAvailable && (
                <div className={CARD}>
                  <label className={OPTION_BASE}>
                    <input
                      type="checkbox"
                      checked={prefDraft.excludeStaffingAgencies}
                      onChange={() => setPrefDraft((p) => ({ ...p, excludeStaffingAgencies: !p.excludeStaffingAgencies }))}
                      className={CHECK}
                    />
                    <span>Exclude staffing agencies</span>
                  </label>
                  <p className="text-[11px] leading-snug text-[#8A94AE] italic">Hides jobs from known staffing/recruiting agencies only. Every other company stays visible.</p>
                </div>
              )}
            </section>

            {/* 5. PREFERENCES & HIDDEN */}
            <section data-section="hidden" aria-label="Preferences & Hidden" className="space-y-4">
              {sectionHead("Preferences & Hidden")}
              <div className={`${CARD} flex items-center justify-between`}>
                <div className="space-y-0.5">
                  <p className="text-[13px] font-semibold text-[#0B1437]">View Hidden Positions</p>
                  <p className="text-xs text-[#8A94AE]">Reveal positions you previously hid from search</p>
                </div>
                <button
                  type="button"
                  onClick={() => setDraft((p) => ({ ...p, hidden: !p.hidden }))}
                  role="switch"
                  aria-checked={draft.hidden}
                  aria-label="View Hidden Positions toggle"
                  className={`w-12 h-6 rounded-full transition-colors relative cursor-pointer ${draft.hidden ? "bg-[#1C41BA]" : "bg-[#C5CCDA]"}`}
                >
                  <span className={`block w-5 h-5 rounded-full bg-white shadow-xs transition-transform transform ${draft.hidden ? "translate-x-6" : "translate-x-1"}`} />
                </button>
              </div>
            </section>
            <div aria-hidden="true" style={{ height: tailRoom }} />
          </div>
        </div>
      </div>
    </>
  );
}
