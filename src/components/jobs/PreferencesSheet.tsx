"use client";

import { INDUSTRY_IDS, INDUSTRY_LABELS } from "@/lib/companies/industryTaxonomy";
import { useSheetPresence } from "./hooks/useSheetPresence";
import "./sheet-motion.css";
import React, { useEffect, useId, useMemo, useRef, useState } from "react";
import { createPortal } from "react-dom";
import { X, ChevronDown, Plus, Search, Check, Lock, RotateCcw } from "lucide-react";
import type { UserPreferences } from "@/lib/auth/types";
import { getUserPreferences } from "@/lib/auth/session";
import { ONBOARDING_CATEGORIES, JOB_TYPE_OPTIONS, LOCATION_OPTIONS, WORK_AUTH_OPTIONS } from "@/data/onboardingCategories";
import { SUPPORTED_COUNTRIES, getCountryName } from "@/lib/countries";
import {
  CANONICAL_EXPERIENCE_LEVELS,
  formatExperienceLevels,
  isExperienceLevelFilterActive,
  parseExperienceLevels,
  type CanonicalExperienceLevel,
} from "@/lib/jobs/experienceLevels";
import { MAX_SKILLS, normalizeSkillList, skillKey } from "@/lib/jobs/skillKey";
import SelectedRoleStrip from "./SelectedRoleStrip";
import YearsRangeControl, { describeRange } from "./YearsRangeControl";
import { isRequiredYearsRangeActive } from "@/lib/jobs/requiredYears";
import { parseWorkAuth, toggleWorkAuth, type WorkAuthId } from "@/lib/onboarding/workAuth";
import { normalizeTextList, MAX_LIST_ITEMS, WORK_MODELS, savedFeedConstraintsEnforced, type DatePostedWindow, type WorkModel } from "@/lib/preferences/feedConstraints";
import { SHEET_TITLELESS_CATEGORY_VALUES, jobFunctionLabel } from "@/lib/jobs/jobFunctions";
import JobFunctionPicker from "@/components/jobs/JobFunctionPicker";
import {
  activeCount,
  companyConflicts,
  draftFromPreferences,
  groupCounts,
  preferencesFromDraft,
  summarize,
  validateDraft,
  defaultSalaryCurrency,
  type PreferenceGroup,
  type PreferencesDraft,
} from "@/lib/preferences/model";
import { focusSearchUnlessTouch } from "@/lib/ui/touchFocus";
import { emptyUserPreferences } from "@/lib/auth/types";

/** One empty row, a stable identity: no effect re-runs on a fresh object while the real row is missing. */
const EMPTY_PREFERENCES = emptyUserPreferences();

interface PreferencesSheetProps {
  isOpen: boolean;
  onClose: () => void;
  /**
   * The committed (last saved) preferences of the signed-in user, or null while that read is still in flight. Null
   * renders the sheet's own loading state: a signed-in reader is never handed the guest sheet, and never a form that
   * could save empty values over a row that has not arrived yet.
   */
  committed: UserPreferences | null;
  /** Account the committed values belong to. A change while open discards the draft and closes. */
  ownerId: string;
  /** Persists once; must reject on failure. */
  onSave: (next: UserPreferences) => Promise<void>;
  triggerRef?: React.RefObject<HTMLElement | null>;
  /** What the server can apply now (GET /api/jobs/capabilities). Fetched when omitted; a failure means false. */
  capabilities?: { excludedSkillsFilter?: boolean; preferredSkillsRanking?: boolean; industryFilter?: boolean; titleExclusions?: boolean; workAuthRequirementsQueryable?: boolean };
  /** This account's plan, from the page's Pro check. "unknown" until that check is definitive. Preferred-skill ordering needs Pro. */
  accountPlan?: "pro" | "free" | "unknown";
  /**
   * Applies a category the way the desktop drawer does: the page's category filter, which becomes ?category= and a hard
   * filter on the feed. Supplied by /jobs, which passes the same setter the All Filters drawer ends at, so there is one
   * category mechanism rather than a phone copy that only re-ranks. Absent (tests, other hosts): the rows fall back to
   * the saved-preference draft, which is the old behaviour.
   */
  onPickCategory?: (categoryId: string) => void;
  /**
   * Phone counterpart of the desktop sheet's job function tree (18 Dec structure). Present only where the sheet
   * filters the feed rather than editing saved preferences, for the same reason onPickCategory is: a saved
   * preference stores old category ids and free-text roles, and a Jobright pill has no meaning there.
   */
  onPickJobFunction?: (selection: { category: string; section: string; pill: string } | null) => void;
  /** The job function currently applied to the feed, so the tree opens on it. */
  activeJobFunction?: { category: string; section: string; pill: string };
  /** The page's current category filter, so a pick made here reopens showing the row it applied. */
  activeCategory?: string | null;
}

const WORK_MODEL_LABELS: Record<WorkModel, string> = { onsite: "Onsite", hybrid: "Hybrid", remote: "Remote" };
const DATE_OPTIONS: Array<{ id: DatePostedWindow | null; label: string }> = [
  { id: null, label: "Any time" },
  { id: "24h", label: "Past 24 hours" },
  { id: "3d", label: "Past 3 days" },
  { id: "7d", label: "Past week" },
  { id: "30d", label: "Past month" },
];
// Annual slider ceilings per currency; the number field accepts any positive amount.
const SALARY_MAX: Record<string, number> = { USD: 500000, EUR: 300000, GBP: 300000, INR: 10000000 };
const SALARY_STEP: Record<string, number> = { USD: 5000, EUR: 5000, GBP: 5000, INR: 50000 };
const CURRENCIES = ["USD", "INR", "EUR", "GBP"];
// Which field the blocked-save banner names first (owner, 15 Dec): "Fix the highlighted fields" told a reader nothing,
// and the highlighted field was often in a group they had scrolled past.
const BLOCKING_FIELD_ORDER = ["minSalary", "salaryCurrency", "requiredYears", "skills", "industries", "companyTypes", "companies"] as const;

// Sheet-local level labels matching the reference layout. The shared EXPERIENCE_LEVEL_LABELS stays
// untouched: it feeds other surfaces (filter bar, drawer, welcome) outside this change.
const SHEET_LEVEL_LABELS: Record<CanonicalExperienceLevel, string> = {
  intern: "Intern/New Grad",
  entry: "Entry Level",
  mid: "Mid Level",
  senior: "Senior Level",
  lead: "Lead/Staff",
  director: "Director/Executive",
};
// One-line definition behind each level's "?" button (same classifier the feed uses: title keywords).
const SHEET_LEVEL_HELP: Record<CanonicalExperienceLevel, string> = {
  intern: "Internships and new-graduate roles.",
  entry: "Junior, entry and associate roles.",
  mid: "Roles that ask none of the junior, senior or lead title words.",
  senior: "Titles with \"Senior\" / \"Sr.\".",
  lead: "Titles with Staff, Principal or Lead.",
  director: "Director, VP, Head of, Chief titles.",
};

const PENDING_CONSTRAINT_STORAGE = "Waiting for a storage update on our side; this can't be saved yet.";
const NOT_APPLIED = "Saved, but not applied to your feed yet: whether saved filters may hide jobs is still being decided.";

function NotAppliedNote() {
  return <p className="mt-1.5 rounded-lg bg-[#F8FAFC] px-2.5 py-1.5 text-[12px] text-[#8A94AE]">{NOT_APPLIED}</p>;
}

function formatMoney(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat(currency === "INR" ? "en-IN" : undefined, {
      style: "currency",
      currency,
      maximumFractionDigits: 0,
    }).format(amount);
  } catch {
    return `${currency} ${amount.toLocaleString()}`;
  }
}

function Pill({ children, onRemove, removeLabel }: { children: React.ReactNode; onRemove?: () => void; removeLabel?: string }) {
  return (
    <span className="inline-flex max-w-full items-center gap-1 rounded-lg border border-transparent bg-[#DCE5FF] px-2.5 py-1 text-[13px] font-medium text-[#0B1437]">
      <span className="truncate" title={typeof children === "string" ? children : undefined}>{children}</span>
      {onRemove && (
        <button
          type="button"
          onClick={onRemove}
          aria-label={removeLabel}
          className="-my-2 -mr-2 inline-flex h-11 w-9 shrink-0 items-center justify-center rounded-full text-[#1C41BA] hover:text-rose-600 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#1C41BA]"
        >
          <X className="h-3.5 w-3.5" aria-hidden="true" />
        </button>
      )}
    </span>
  );
}

/** One-line summary with +N overflow, derived from the same values the controls edit. */
function SummaryLine({ label, items }: { label: string; items: string[] }) {
  if (!items.length) return null;
  const { shown, more } = summarize(items);
  return (
    <p className="flex min-w-0 items-center gap-1 text-[12px] text-[#3A4566]">
      <span className="min-w-0 truncate">
        <span className="font-semibold text-[#0B1437]">{label}:</span> {shown.join(", ")}
      </span>
      {more > 0 && <span className="shrink-0 rounded-full bg-[#E2E6EE] px-1.5 text-[11px] font-semibold text-[#3A4566]">+{more}</span>}
    </p>
  );
}

function FieldLabel({ id, children, help, action }: { id?: string; children: React.ReactNode; help?: string; action?: React.ReactNode }) {
  return (
    <div className="mb-2">
      <div className="flex items-center justify-between">
        <p id={id} className="text-[13px] font-bold leading-[1.45] text-[#0B1437]">
          {children}
        </p>
        {action}
      </div>
      {help && <p className="mt-0.5 text-[12px] leading-snug text-[#8A94AE]">{help}</p>}
    </div>
  );
}

function LabelClear({ show, label, onClear, text = "Clear" }: { show: boolean; label: string; onClear: () => void; text?: string }) {
  if (!show) return null;
  return (
    <button type="button" aria-label={`Clear ${label}`} onClick={onClear} className="ml-2 inline-flex min-h-[44px] shrink-0 items-center gap-1 px-1 text-[12.5px] font-medium text-[#3A4566]">
      <RotateCcw className="h-[13px] w-[13px]" aria-hidden="true" />
      {text}
    </button>
  );
}

function FieldClear({ show, label, onClear, text = "Clear" }: { show: boolean; label: string; onClear: () => void; text?: string }) {
  if (!show) return <div className="clear-both" />;
  return (
    <>
      <button type="button" aria-label={`Clear ${label}`} onClick={onClear} className="float-right -my-3 inline-flex min-h-[44px] items-center gap-1 px-1 text-[12.5px] font-medium text-[#3A4566]">
        <RotateCcw className="h-[13px] w-[13px]" aria-hidden="true" />
        {text}
      </button>
      <div className="clear-both" />
    </>
  );
}

// Every section is open when the sheet appears (owner, 12 Dec). Frozen so repeated opens do not change the
// set's identity and re-trigger the effects that depend on it.
const OPEN_BY_DEFAULT: ReadonlySet<PreferenceGroup> = new Set<PreferenceGroup>(["basic", "compensation", "interests", "company"]);

// Collapsed-card descriptors, one line with an ellipsis (reference wording).
const GROUP_SUBTEXT: Record<string, string> = {
  basic: "Job Function / Job Type / Work Model...",
  compensation: "Minimum salary / work authorization",
  interests: "Skill / Role(IC/Manager)...",
  company: "Company Search / Exclude Staffing Agency...",
};
const CHIP_STRIP_LIMIT = 6; // reference: first six selections, then "+N"

function CheckOption({ checked, onChange, children, disabled }: { checked: boolean; onChange: () => void; children: React.ReactNode; disabled?: boolean }) {
  return (
    <label
      className={`flex min-h-[36px] cursor-pointer items-center gap-2.5 rounded-lg border px-2.5 py-[7px] text-[13px] transition focus-within:ring-2 focus-within:ring-[#1C41BA] ${
        checked ? "border-transparent bg-[#F3F5FA] font-medium text-[#0B1437]" : "border-transparent bg-[#F3F5FA] text-[#3A4566] hover:bg-[#EAEEF7]"
      } ${disabled ? "cursor-not-allowed opacity-60" : ""}`}
    >
      <input type="checkbox" className="sr-only" checked={checked} onChange={onChange} disabled={disabled} />
      <span
        aria-hidden="true"
        className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] border-[1.5px] ${checked ? "border-[#1C41BA] bg-[#1C41BA] text-white" : "border-[#C5CCDA] bg-white"}`}
      >
        {checked && <Check className="h-3.5 w-3.5" strokeWidth={3} />}
      </span>
      <span className="min-w-0">{children}</span>
    </label>
  );
}

function toggleIn(list: string[], id: string): string[] {
  return list.includes(id) ? list.filter((x) => x !== id) : [...list, id];
}

/** Free-text list with add/remove, case-insensitive de-duplication and optional suggestions. */
function TagInput({
  label,
  help,
  values,
  onChange,
  placeholder,
  suggestions = [],
  disabled,
  disabledReason,
  onClear,
  clearLabel,
  normalize = normalizeTextList,
  keyOf = (v: string) => v.toLowerCase(),
  maxItems = MAX_LIST_ITEMS,
}: {
  label: string;
  /** Cleans and de-duplicates the whole list. Default: the generic text list rule. */
  normalize?: (values: string[]) => string[];
  /** Identity of an entry for duplicate and suggestion checks. Must agree with `normalize`. */
  keyOf?: (value: string) => string;
  maxItems?: number;
  help?: string;
  onClear?: () => void;
  clearLabel?: string;
  values: string[];
  onChange: (next: string[]) => void;
  placeholder: string;
  suggestions?: string[];
  disabled?: boolean;
  disabledReason?: string;
}) {
  const [text, setText] = useState("");
  const inputId = useId();
  const listId = useId();
  const q = text.trim().toLowerCase();
  const matches = q ? suggestions.filter((s) => s.toLowerCase().includes(q) && !values.some((v) => keyOf(v) === keyOf(s))).slice(0, 6) : [];
  const add = (value: string) => {
    const next = normalize([...values, value]);
    if (next.length !== values.length) onChange(next);
    setText("");
  };
  const full = values.length >= maxItems;
  return (
    <div>
      <div className="flex items-center justify-between">
        <span className="block text-[13px] font-bold leading-[1.45] text-[#0B1437]">
          <label htmlFor={inputId}>{label}</label>
        </span>
        {onClear && <LabelClear show={values.length > 0 && !disabled} label={clearLabel || label} onClear={onClear} text="Clear All" />}
      </div>
      {help ? <p className="mb-2 mt-0.5 text-[12px] leading-snug text-[#8A94AE]">{help}</p> : <div className="mb-2" />}
      {disabled ? (
        <p className="rounded-xl bg-[#F8FAFC] px-3 py-2 text-[12px] text-[#8A94AE]">{disabledReason}</p>
      ) : (
        <>
          <div className="relative">
            <input
              id={inputId}
              type="text"
              value={text}
              disabled={full}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === "Enter") {
                  e.preventDefault();
                  if (text.trim()) add(matches[0] && keyOf(matches[0]) === keyOf(text) ? matches[0] : text);
                }
              }}
              placeholder={full ? `Limit of ${maxItems} reached` : "+ Add"}
              title={placeholder}
              aria-describedby={listId}
              className="h-11 w-full rounded-[10px] border border-[#E1E7F3] bg-white px-3 text-center text-[16px] sm:text-[14px] font-medium text-[#0B1437] placeholder:font-medium placeholder:text-[#0B1437] focus:border-[#1C41BA] focus:text-left focus:outline-none focus:ring-2 focus:ring-[#DCE5FF]"
            />
          </div>
          <div id={listId} aria-live="polite">
            {q && (
              <ul className="mt-1.5 space-y-1">
                {matches.map((m) => (
                  <li key={m}>
                    <button type="button" onClick={() => add(m)} className="min-h-[44px] w-full rounded-lg px-3 text-left text-[13px] text-[#0B1437] hover:bg-[#F3F5FA] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#1C41BA]">
                      {m}
                    </button>
                  </li>
                ))}
                <li>
                  <button type="button" onClick={() => add(text)} className="min-h-[44px] w-full rounded-lg px-3 text-left text-[13px] font-semibold text-[#1C41BA] hover:bg-[#EEF2FF] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#1C41BA]">
                    {matches.length ? "" : "No suggestions. "}Add “{text.trim()}”
                  </button>
                </li>
              </ul>
            )}
          </div>
        </>
      )}
      {values.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-1.5">
          {values.map((v) => (
            <Pill key={v} onRemove={disabled ? undefined : () => onChange(values.filter((x) => x !== v))} removeLabel={`Remove ${v}`}>
              {v}
            </Pill>
          ))}
        </div>
      )}
    </div>
  );
}

/** A requested control that has no data source yet: visible, labelled, never saved or counted. */
function PendingControl({ label, reason }: { label: string; reason: string }) {
  return (
    <div className="flex items-start gap-2.5 rounded-xl border border-dashed border-[#C5CCDA] bg-[#F8FAFC] px-3 py-2.5" aria-disabled="true">
      <Lock className="mt-0.5 h-4 w-4 shrink-0 text-[#94A3B8]" aria-hidden="true" />
      <div className="min-w-0">
        <p className="text-[13px] font-semibold text-[#3A4566]">
          {label} <span className="ml-1 rounded-full bg-[#E2E6EE] px-1.5 py-0.5 text-[10px] font-bold uppercase tracking-wide text-[#3A4566]">Unavailable</span>
        </p>
        <p className="mt-0.5 text-[12px] leading-snug text-[#8A94AE]">{reason}</p>
      </div>
    </div>
  );
}

export default function PreferencesSheet({
  isOpen,
  onClose,
  committed: committedProp,
  ownerId,
  onSave,
  triggerRef,
  capabilities,
  accountPlan = "unknown",
  onPickCategory,
  onPickJobFunction,
  activeJobFunction,
  activeCategory = "",
}: PreferencesSheetProps) {
  const { present, exiting } = useSheetPresence(isOpen);
  // One null-safe value for every hook below (draft, dirty check, save payload, country and currency lists): they all
  // keep working unchanged while the row is missing, and nothing is rendered from it in that state.
  const loading = committedProp === null;
  const committed = committedProp ?? EMPTY_PREFERENCES;
  const [draft, setDraft] = useState<PreferencesDraft>(() => draftFromPreferences(committed));
  // Every section starts open (owner, 12 Dec): on a phone the collapsed cards read as a dead sheet - the heading
  // does not look tappable, so a reader never discovers the filters behind it. The collapse control stays; only
  // the default changes. One frozen set instance, because a fresh Set on every open would change the identity
  // `expanded`, re-run the effects that depend on it, and fire a second capabilities fetch for one open.
  const [expanded, setExpanded] = useState<ReadonlySet<PreferenceGroup>>(OPEN_BY_DEFAULT);
  const [rolePickerOpen, setRolePickerOpen] = useState(false);
  const [chipsExpanded, setChipsExpanded] = useState(false);
  const [roleQuery, setRoleQuery] = useState("");
  const [openCategory, setOpenCategory] = useState<string | null>(null);
  const [levelHelp, setLevelHelp] = useState<CanonicalExperienceLevel | null>(null);
  const [locationAddOpen, setLocationAddOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [saveError, setSaveError] = useState<string | null>(null);
  const [showErrors, setShowErrors] = useState(false);
  // Real skills that jobs list, most common first (from the precomputed table; empty until it exists). Fetched when the Interests group is opened.
  const [skillSuggestions, setSkillSuggestions] = useState<string[]>([]);
  useEffect(() => {
    if (!isOpen || !expanded.has("interests") || skillSuggestions.length > 0 || typeof fetch !== "function") return;
    let cancelled = false;
    fetch("/api/jobs/skill-suggestions")
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (!cancelled && j && Array.isArray(j.skills)) setSkillSuggestions(j.skills.filter((x: unknown): x is string => typeof x === "string"));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen, expanded, skillSuggestions.length]);
  const [fetchedCaps, setFetchedCaps] = useState<{ excludedSkillsFilter: boolean; preferredSkillsRanking: boolean; industryFilter: boolean; titleExclusions: boolean; workAuthRequirementsQueryable: boolean }>({ excludedSkillsFilter: false, preferredSkillsRanking: false, industryFilter: false, titleExclusions: false, workAuthRequirementsQueryable: false });
  useEffect(() => {
    // Readiness is never carried over: closed, a new open, a prop override, a failed or stale answer all mean false.
    const none = { excludedSkillsFilter: false, preferredSkillsRanking: false, industryFilter: false, titleExclusions: false, workAuthRequirementsQueryable: false };
    setFetchedCaps(none);
    if (!isOpen || capabilities || typeof fetch !== "function") return;
    let cancelled = false;
    fetch("/api/jobs/capabilities", { cache: "no-store" })
      .then((r) => (r.ok ? r.json() : null))
      .then((j) => {
        if (cancelled) return;
        setFetchedCaps(j ? { excludedSkillsFilter: j.excludedSkillsFilter === true, preferredSkillsRanking: j.preferredSkillsRanking === true, industryFilter: j.industryFilter === true, titleExclusions: j.titleExclusions === true, workAuthRequirementsQueryable: j.workAuthRequirementsQueryable === true } : none);
      })
      .catch(() => {
        if (!cancelled) setFetchedCaps(none);
      });
    return () => {
      cancelled = true;
    };
  }, [isOpen, capabilities]);
  // A persisted "storage not ready" can go stale (columns added after the last full read, a blocked
  // tab restored without reload). Re-probe once per open instead of trusting the cached false forever:
  // a successful read flips the controls back on and refreshes the page's committed preferences.
  const [constraintsRecovered, setConstraintsRecovered] = useState(false);
  useEffect(() => {
    setConstraintsRecovered(false);
    if (!isOpen || !ownerId || committed.feedConstraintsAvailable !== false) return;
    let cancelled = false;
    getUserPreferences(ownerId)
      .then((fresh) => {
        if (cancelled || fresh?.feedConstraintsAvailable !== true) return;
        setConstraintsRecovered(true);
        window.dispatchEvent(new Event("careermonke_preferences_updated"));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [isOpen, ownerId, committed.feedConstraintsAvailable]);
  const excludedSkillsApplied = (capabilities ? capabilities.excludedSkillsFilter === true : fetchedCaps.excludedSkillsFilter);
  const industryApplied = (capabilities ? capabilities.industryFilter === true : fetchedCaps.industryFilter);
  const preferredRankingReady = capabilities ? capabilities.preferredSkillsRanking === true : fetchedCaps.preferredSkillsRanking;
  // Server-reported availability for the 9 Dec exclusions (QA2 r397 honesty): while the flag is off the
  // controls stay savable but must not look active; labels say "(saved, not applied)" and the captions stay hidden.
  const exclusionsServerApplied = capabilities ? capabilities.titleExclusions === true : fetchedCaps.titleExclusions;
  // Clearance/citizen additionally need jobs.work_authorization_requirements (20261204e); while it is missing they
  // degrade to no-ops server-side, so they carry "(saved, not applied)" too (QA2 r401).
  const workAuthReady = capabilities ? capabilities.workAuthRequirementsQueryable === true : fetchedCaps.workAuthRequirementsQueryable;
  // Global readiness is not an account entitlement: ordering applies only when the server is ready AND the account is Pro.
  const preferredSkillsApplied = preferredRankingReady && accountPlan === "pro";
  const preferredHelp = !preferredRankingReady
    ? "Saved, but not used to rank your feed yet."
    : accountPlan === "pro"
      ? "Used to order your recommended jobs. Search sorting is not ranked by skills."
      : accountPlan === "free"
        ? "Saved. Preferred skills reorder recommendations for Pro accounts only."
        : "Saved. Your plan is still loading, so ordering isn't confirmed yet.";
  const scrollBodyRef = useRef<HTMLDivElement>(null);
  // Banner growth must not leave the helper line partly scrolled under it.
  useEffect(() => {
    if ((saveError || showErrors) && scrollBodyRef.current) scrollBodyRef.current.scrollTop = 0;
  }, [saveError, showErrors]);
  const panelRef = useRef<HTMLDivElement | null>(null);
  const closeRef = useRef<HTMLButtonElement | null>(null);
  const roleTriggerRef = useRef<HTMLButtonElement | null>(null);
  const roleSearchRef = useRef<HTMLInputElement | null>(null);
  useEffect(() => {
    if (isOpen) closeRef.current?.focus();
  }, [isOpen]);
  const previousRolePickerOpen = useRef(false);
  useEffect(() => {
    const changed = previousRolePickerOpen.current !== rolePickerOpen;
    previousRolePickerOpen.current = rolePickerOpen;
    if (!isOpen || !changed) return;
    // Commit-time focus needs no deferred callback that can outlive the sheet.
    if (rolePickerOpen) focusSearchUnlessTouch(roleSearchRef.current, panelRef.current?.querySelector<HTMLElement>("button"));
    else roleTriggerRef.current?.focus();
  }, [isOpen, rolePickerOpen]);
  const titleId = useId();
  const pendingRef = useRef(false);

  // Editable: the constraint columns exist. Applied: also enabled by the owner (default off).
  const constraintsAvailable = constraintsRecovered || committed.feedConstraintsAvailable !== false;
  const constraintsApplied = constraintsAvailable && savedFeedConstraintsEnforced();
  const notAppliedTag = constraintsApplied ? "" : " (saved, not applied)";
  // Advanced columns (years, skills) exist. Never assumed: only an explicit true enables those controls.
  const advancedAvailable = committed.advancedPreferencesAvailable === true;
  const exclusionsAvailable = advancedAvailable && committed.preferenceExclusionsAvailable === true;
  const yearsRange = { min: draft.requiredYearsMin ?? null, max: draft.requiredYearsMax ?? null };
  const yearsActive = advancedAvailable && isRequiredYearsRangeActive(yearsRange);

  // The account this draft was opened for. Another account's values never reach this draft or a save.
  const [openedFor, setOpenedFor] = useState<string | null>(null);
  const ownerChanged = isOpen && openedFor !== null && openedFor !== ownerId;
  useEffect(() => {
    if (!ownerChanged) return;
    setDraft(draftFromPreferences(committed));
    onClose();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ownerChanged]);

  // Each open hydrates from the last committed values; closing discards the draft.
  useEffect(() => {
    if (!isOpen) {
      setOpenedFor(null);
      return;
    }
    setOpenedFor(ownerId);
    setDraft(draftFromPreferences(committed));
    setExpanded(OPEN_BY_DEFAULT);
    setRolePickerOpen(false);
    setRoleQuery("");
    setOpenCategory(null);
    setLevelHelp(null);
    setLocationAddOpen(false);
    setSaveError(null);
    setShowErrors(false);
    // Hydrate only on open; committed changing while open must not wipe the draft.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);

  // The row can land while the sheet is already open (the tap came first). Hydrating here cannot wipe an edit: while
  // loading the form is not rendered, so there is no draft to lose.
  useEffect(() => {
    if (isOpen && !loading) setDraft(draftFromPreferences(committed));
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, loading]);

  const close = () => {
    if (pendingRef.current) return;
    onClose();
    triggerRef?.current?.focus();
  };

  useEffect(() => {
    if (!isOpen) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        if (rolePickerOpen) {
          setRolePickerOpen(false);
        } else close();
        return;
      }
      if (e.key === "Tab" && panelRef.current) {
        const focusable = Array.from(
          panelRef.current.querySelectorAll<HTMLElement>('button:not([disabled]), [href], input:not([disabled]), select:not([disabled]), textarea, [tabindex]:not([tabindex="-1"])')
        ).filter((el) => el.offsetParent !== null || el === document.activeElement);
        if (!focusable.length) return;
        const first = focusable[0];
        const last = focusable[focusable.length - 1];
        if (e.shiftKey && document.activeElement === first) {
          e.preventDefault();
          last.focus();
        } else if (!e.shiftKey && document.activeElement === last) {
          e.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("keydown", onKey);
    };
    // close/rolePickerOpen read fresh via closure each render.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, rolePickerOpen]);

  const validation = validateDraft(draft);
  const bannerError = BLOCKING_FIELD_ORDER.map((k) => validation.errors[k]).find((v): v is string => Boolean(v));
  const conflicts = companyConflicts(draft);
  const draftCount = activeCount(draft, constraintsApplied, advancedAvailable);
  const counts = groupCounts(draft, constraintsApplied, advancedAvailable);
  const committedDraftJson = useMemo(() => JSON.stringify(draftFromPreferences(committed)), [committed]);
  const isDirty = JSON.stringify(draft) !== committedDraftJson;

  if (!present || ownerChanged) return null;

  // Same chrome as the loaded sheet, no form: the reader tapped Filters and gets their own sheet immediately, while the
  // account's saved row is still being read.
  if (loading) {
    return createPortal(
      <div className="cm-sheet-preferences fixed inset-0 z-[80]" data-ph-mask="" data-sheet-state={exiting ? "closing" : "open"} data-loading="true" ref={(element) => { if (element) element.inert = exiting; }} aria-hidden={exiting || undefined} data-testid="preferences-sheet">
        <button type="button" tabIndex={-1} aria-label="Close preferences" className="cm-sheet-backdrop absolute inset-0 border-0 bg-[rgba(11,20,55,0.5)]" onClick={close} />
        <div
          role="dialog"
          aria-modal="true"
          aria-labelledby={titleId}
          className="cm-sheet-panel absolute inset-x-0 bottom-0 flex max-h-[92dvh] flex-col rounded-t-[20px] bg-[#F1F3F7] shadow-2xl sm:inset-y-0 sm:left-auto sm:right-0 sm:max-h-none sm:w-[480px] sm:rounded-none sm:rounded-l-2xl"
          style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
        >
          <div className="mx-auto mb-1 mt-3 h-1.5 w-12 shrink-0 rounded-full bg-slate-300 sm:hidden" aria-hidden="true" />
          <div className="flex shrink-0 items-center justify-between gap-2 px-5 py-2.5">
            <h2 id={titleId} className="min-w-0 truncate text-[20px] font-bold tracking-[-0.01em] text-[#0B1437]">Preference</h2>
            <button type="button" onClick={close} aria-label="Close preferences without saving" className="rounded-full p-2 text-[#4A5878] hover:bg-black/5"><X size={18} /></button>
          </div>
          <p role="status" className="px-5 py-6 text-[14px] text-[#4A5878]">Loading your saved preferences…</p>
        </div>
      </div>,
      document.body
    );
  }

  const set = <K extends keyof PreferencesDraft>(key: K, value: PreferencesDraft[K]) => setDraft((d) => ({ ...d, [key]: value }));
  // The currency select is the one field the reader never touches, and it used to block the whole update (owner,
  // 15 Dec). An amount takes the country's currency at the moment it is entered; a currency the reader did pick is
  // never overwritten.
  const setMinSalary = (value: number | null) =>
    setDraft((d) => ({ ...d, minSalary: value, salaryCurrency: d.salaryCurrency || (value && value > 0 ? defaultSalaryCurrency(d.countryCode) : d.salaryCurrency) }));
  const toggleIn = <T extends string>(list: T[], v: T) => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);

  const handleUpdate = async () => {
    if (pendingRef.current) return;
    if (!validation.ok) {
      setShowErrors(true);
      return;
    }
    pendingRef.current = true;
    setPending(true);
    setSaveError(null);
    try {
      await onSave(preferencesFromDraft(constraintsRecovered ? { ...committed, feedConstraintsAvailable: true } : committed, draft));
      pendingRef.current = false;
      setPending(false);
      onClose();
      triggerRef?.current?.focus();
    } catch {
      pendingRef.current = false;
      setPending(false);
      setSaveError("Your preferences were not saved. Your changes are still here, try Update again.");
    }
  };

  const resetAll = () =>
    setDraft((d) => ({
      ...d,
      roles: [],
      directCategories: [],
      excludedTitles: [],
      employmentTypes: [],
      workModels: [],
      locations: [],
      experienceLevel: "",
      datePosted: null,
      minSalary: null,
      includedCompanies: [],
      excludedCompanies: [],
      requiredYearsMin: null,
      requiredYearsMax: null,
      preferredSkills: [],
      excludedSkills: [],
      preferredIndustries: [],
      excludedIndustries: [],
      // Country and work authorization are profile facts: kept on reset.
    }));

  const selectedLevels = parseExperienceLevels(draft.experienceLevel);
  const toggleLevel = (lvl: CanonicalExperienceLevel) => {
    const next = selectedLevels.includes(lvl) ? selectedLevels.filter((l) => l !== lvl) : [...selectedLevels, lvl];
    set("experienceLevel", formatExperienceLevels(CANONICAL_EXPERIENCE_LEVELS.filter((l) => next.includes(l))));
  };
  const isUS = draft.countryCode === "US";
  const workAuthIds = parseWorkAuth(draft.workAuth) ?? [];
  const currency = draft.salaryCurrency || "";
  const sliderMax = SALARY_MAX[currency] ?? 500000;
  const sliderStep = SALARY_STEP[currency] ?? 5000;
  const roleQ = roleQuery.trim().toLowerCase();
  // Titleless categories (owner, 13 Dec "kardo"): six categories carry no job titles, so the role list below cannot
  // express them and the signed-in phone had no way to reach them - Other alone holds 75 feed rows. Each row writes
  // its category id straight into the draft's saved categories. No pseudo-role: a role literally called "Other"
  // would surface in onboarding and on every surface that reads the shared taxonomy.
  const titlelessRows = SHEET_TITLELESS_CATEGORY_VALUES.filter((id) => !roleQ || jobFunctionLabel(id).toLowerCase().includes(roleQ));
  const countryName = draft.countryCode ? getCountryName(draft.countryCode) || draft.countryCode : "";
  const committedCountry = (committed.countryCode || "").toUpperCase();
  const legacyLocations = committed.locations || [];

  type PrefChip = { kind: "function" | "category" | "excluded" | "type" | "work-model" | "level" | "years" | "skill" | "posted" | "location"; text: string };
  const activeChips: PrefChip[] = [
    ...draft.roles.map((text) => ({ kind: "function" as const, text })),
    ...draft.directCategories.map((id) => ({ kind: "category" as const, text: jobFunctionLabel(id) })),
    ...(constraintsAvailable ? draft.excludedTitles.map((t) => ({ kind: "excluded" as const, text: `Not: ${t}${notAppliedTag}` })) : []),
    ...draft.employmentTypes.map((t) => ({ kind: "type" as const, text: JOB_TYPE_OPTIONS.find((o) => o.id === t)?.label || t })),
    ...draft.workModels.map((m) => ({ kind: "work-model" as const, text: WORK_MODEL_LABELS[m] })),
    ...(isExperienceLevelFilterActive(draft.experienceLevel) ? selectedLevels.map((l) => ({ kind: "level" as const, text: SHEET_LEVEL_LABELS[l] })) : []),
    ...(advancedAvailable ? draft.preferredSkills.map((t) => ({ kind: "skill" as const, text: `Skill: ${t}${preferredSkillsApplied ? "" : " (saved, not applied)"}` })) : []),
    ...(advancedAvailable ? draft.excludedSkills.map((t) => ({ kind: "skill" as const, text: `Not skill: ${t}${excludedSkillsApplied ? "" : " (saved, not applied)"}` })) : []),
    ...(yearsActive ? [{ kind: "years" as const, text: `Years: ${describeRange(yearsRange)}${notAppliedTag}` }] : []),
    ...(constraintsAvailable && draft.datePosted ? [{ kind: "posted" as const, text: `${DATE_OPTIONS.find((o) => o.id === draft.datePosted)!.label}${notAppliedTag}` }] : []),
    ...normalizeTextList([countryName, ...draft.locations]).map((text) => ({ kind: "location" as const, text })),
  ];

  const group = (id: PreferenceGroup, title: string, summary: React.ReactNode, body: React.ReactNode) => {
    const open = expanded.has(id);
    const count = counts[id];
    return (
      <section className="mx-4 my-2.5 overflow-hidden rounded-[14px] bg-white">
        <h3>
          <button
            type="button"
            aria-expanded={open}
            aria-controls={`pref-group-${id}`}
            onClick={() => setExpanded((prev) => { const next = new Set(prev); if (next.has(id)) next.delete(id); else next.add(id); return next; })}
            className="flex min-h-[56px] w-full items-center justify-between gap-3 px-5 py-3 text-left focus-visible:outline focus-visible:outline-2 focus-visible:-outline-offset-2 focus-visible:outline-[#1C41BA]"
          >
            <span className="min-w-0 flex-1">
              <span className="flex items-center gap-2 text-[15px] font-bold text-[#0B1437]">
                {title}
                {count > 0 && <span className="rounded-full bg-[#0B1437] px-1.5 text-[11px] font-bold text-white">{count}</span>}
              </span>
              {!open && <span className="mt-1 block truncate text-[12px] text-[#8A94AE]" data-testid={`pref-group-sub-${id}`}>{GROUP_SUBTEXT[id]}</span>}
            </span>
            <span className="flex h-8 w-8 shrink-0 items-center justify-center rounded-full bg-[#F3F5FA]"><ChevronDown className={`h-4 w-4 text-[#0B1437] transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true" /></span>
          </button>
        </h3>
        {open && (
          <div id={`pref-group-${id}`} className="space-y-5 px-5 pb-6">
            {body}
          </div>
        )}
      </section>
    );
  };

  const roleList = (
    <div className="flex min-h-0 flex-1 flex-col">
      <div className="flex items-center justify-between gap-2 px-5 pb-1 pt-2">
        <h3 className="text-[20px] font-bold text-[#0B1437]">Job Function</h3>
        <button
          type="button"
          onClick={() => {
            setRolePickerOpen(false);
          }}
          aria-label="Back"
          className="flex h-11 w-11 items-center justify-center rounded-full bg-[#F3F5FA] text-[#0B1437] hover:bg-[#E2E6EE] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#1C41BA]"
        >
          <X className="h-5 w-5" aria-hidden="true" />
        </button>
      </div>
      <div className="px-5 pb-3 pt-1">
        <SelectedRoleStrip roles={draft.roles} onRemove={(r) => set("roles", draft.roles.filter((x) => x !== r))} />
        <label htmlFor="pref-role-search" className="sr-only">Search job functions</label>
        <div className="relative">
          <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-[#94A3B8]" aria-hidden="true" />
          <input
            id="pref-role-search"
            ref={roleSearchRef}
            type="search"
            value={roleQuery}
            onChange={(e) => setRoleQuery(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && roleQuery.trim()) {
                e.preventDefault();
                set("roles", normalizeTextList([...draft.roles, roleQuery]));
                setRoleQuery("");
              }
            }}
            placeholder="Search roles, e.g. Data Engineer"
            className="h-11 w-full rounded-xl border border-transparent bg-[#F3F5FA] pl-9 pr-3 text-[16px] sm:text-[14px] focus:border-[#1C41BA] focus:outline-none focus:ring-2 focus:ring-[#DCE5FF]"
          />
        </div>
      </div>
      <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-[#F1F3F7] px-4 py-3">
        {onPickJobFunction && (
          <div className="mb-2 rounded-2xl bg-white px-4 pb-2 pt-2.5" data-testid="phone-job-function">
            <p className="text-[14px] font-semibold text-[#0B1437]">Job function</p>
            <p className="pb-1 text-[12px] text-[#8A94AE]">Sections and pills, the same list as the desktop sheet.</p>
            <JobFunctionPicker
              value=""
              onChange={() => {}}
              idPrefix="phone-job-function"
              surface="sheet"
              selection={activeJobFunction ?? null}
              onSelect={(sel) =>
                onPickJobFunction(
                  sel ? { category: sel.category, section: sel.section ?? "", pill: sel.pill ?? "" } : null
                )
              }
            />
          </div>
        )}
        {titlelessRows.length > 0 && (
          <div role="group" aria-label="Categories" className="mb-2 rounded-2xl bg-white px-4 pb-1 pt-2.5" data-testid="titleless-categories">
            <p className="text-[14px] font-semibold text-[#0B1437]">Categories</p>
            <p className="pb-1 text-[12px] text-[#8A94AE]">Pick a category to see every job in it, without choosing a role.</p>
            {titlelessRows.map((id) => {
              // One mechanism per host: with onPickCategory the row drives the page's category filter (the drawer's
              // path, ?category=); without it the row edits the saved-preference draft as before.
              const checked = onPickCategory ? activeCategory === id : draft.directCategories.includes(id);
              const toggleRow = () =>
                onPickCategory
                  ? onPickCategory(activeCategory === id ? "" : id)
                  : set("directCategories", toggleIn(draft.directCategories, id));
              return (
                <label
                  key={id}
                  className="flex min-h-[44px] cursor-pointer items-center justify-between gap-2 border-t border-[#EEF1F6] focus-within:ring-2 focus-within:ring-[#1C41BA]"
                >
                  <span className={`text-[14px] ${checked ? "font-semibold text-[#1C41BA]" : "text-[#0B1437]"}`}>{jobFunctionLabel(id)}</span>
                  <input
                    type="checkbox"
                    className="sr-only"
                    checked={checked}
                    onChange={toggleRow}
                  />
                  <span
                    aria-hidden="true"
                    className={`flex h-5 w-5 shrink-0 items-center justify-center rounded-[4px] border-[1.5px] ${checked ? "border-[#1C41BA] bg-[#1C41BA] text-white" : "border-[#C5CCDA] bg-white"}`}
                  >
                    {checked && <Check className="h-3.5 w-3.5" />}
                  </span>
                </label>
              );
            })}
          </div>
        )}
        {ONBOARDING_CATEGORIES.map((cat) => {
          const subgroups = cat.subgroups
            .map((sg) => ({ ...sg, roles: roleQ ? sg.roles.filter((r) => r.toLowerCase().includes(roleQ)) : sg.roles }))
            .filter((sg) => sg.roles.length);
          if (!subgroups.length) return null;
          const open = Boolean(roleQ) || openCategory === cat.id;
          const selectedHere = cat.subgroups.reduce((n, sg) => n + sg.roles.filter((r) => draft.roles.includes(r)).length, 0);
          return (
            <div key={cat.id} className="mb-2 rounded-2xl bg-white px-4">
              <button
                type="button"
                aria-expanded={open}
                onClick={() => setOpenCategory(openCategory === cat.id ? null : cat.id)}
                className="flex min-h-[48px] w-full items-center justify-between gap-2 text-left text-[14px] font-semibold text-[#0B1437] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#1C41BA]"
              >
                <span>
                  {cat.name}
                  {selectedHere > 0 && <span className="ml-2 rounded-full bg-[#DCE5FF] px-1.5 text-[11px] font-bold text-[#1C41BA]">{selectedHere}</span>}
                </span>
                <ChevronDown className={`h-4 w-4 text-[#0B1437] transition-transform ${open ? "rotate-180" : ""}`} aria-hidden="true" />
              </button>
              {open && (
                <div className="space-y-3 pb-3">
                  {subgroups.map((sg) => (
                    <fieldset key={sg.name}>
                      <legend className="mb-2 text-[14px] font-bold text-[#0B1437]">{sg.name}</legend>
                      <div className="flex flex-wrap gap-2">
                        {sg.roles.map((r) => (
                          <label key={r} className={`inline-flex min-h-[36px] cursor-pointer items-center rounded-lg px-3 text-[13px] focus-within:ring-2 focus-within:ring-[#1C41BA] ${draft.roles.includes(r) ? "bg-[#DCE5FF] font-medium text-[#1C41BA]" : "bg-[#F3F5FA] text-[#3A4566]"}`}>
                            <input type="checkbox" className="sr-only" checked={draft.roles.includes(r)} onChange={() => set("roles", toggleIn(draft.roles, r))} />
                            {r}
                          </label>
                        ))}
                      </div>
                    </fieldset>
                  ))}
                </div>
              )}
            </div>
          );
        })}
        {roleQ && !ONBOARDING_CATEGORIES.some((c) => c.subgroups.some((sg) => sg.roles.some((r) => r.toLowerCase().includes(roleQ)))) && titlelessRows.length === 0 && (
          <p className="py-4 text-[13px] text-[#8A94AE]">No matching roles in our list.</p>
        )}
        {roleQ && (
          <button
            type="button"
            onClick={() => {
              set("roles", normalizeTextList([...draft.roles, roleQuery]));
              setRoleQuery("");
            }}
            className="mt-2 min-h-[44px] w-full rounded-xl border border-dashed border-[#BFCBF3] px-3 text-left text-[13px] font-semibold text-[#1C41BA] hover:bg-[#EEF2FF]"
          >
            Add “{roleQuery.trim()}” as a custom role
          </button>
        )}
      </div>
    </div>
  );

  // Portalled so a transformed/animated feed ancestor can't offset the fixed overlay.
  return createPortal(
    <div className="cm-sheet-preferences fixed inset-0 z-[80]" data-ph-mask="" data-sheet-state={exiting ? "closing" : "open"} ref={(element) => { if (element) element.inert = exiting; }} aria-hidden={exiting || undefined} data-testid="preferences-sheet">
      <button type="button" tabIndex={-1} aria-label="Close preferences" className="cm-sheet-backdrop absolute inset-0 border-0 bg-[rgba(11,20,55,0.5)]" onClick={close} />
      <div
        ref={panelRef}
        role="dialog"
        aria-modal="true"
        aria-labelledby={titleId}
        className="cm-sheet-panel absolute inset-x-0 bottom-0 flex max-h-[92dvh] flex-col rounded-t-[20px] bg-[#F1F3F7] shadow-2xl sm:inset-y-0 sm:left-auto sm:right-0 sm:max-h-none sm:w-[480px] sm:rounded-none sm:rounded-l-2xl"
        style={{ paddingBottom: "env(safe-area-inset-bottom)" }}
      >
        <div className="mx-auto mb-1 mt-3 h-1.5 w-12 shrink-0 rounded-full bg-slate-300 sm:hidden" aria-hidden="true" />
        <div className={`shrink-0 items-center justify-between gap-2 px-5 py-2.5 max-[359px]:px-3 ${rolePickerOpen ? "hidden" : "flex"}`}>
          <div className="flex min-w-0 items-center gap-2">
            <h2 id={titleId} className="min-w-0 truncate text-[20px] font-bold tracking-[-0.01em] text-[#0B1437] max-[359px]:text-[17px]">Preference</h2>
            <span className="inline-grid h-[22px] min-w-[22px] shrink-0 place-items-center rounded-full bg-[#0B1437] px-1.5 text-[12.5px] font-bold text-white" aria-label={`${draftCount} active preference${draftCount === 1 ? "" : "s"}`}>
              {draftCount}
            </span>
          </div>
          <div className="flex shrink-0 items-center gap-1">
            <button
              type="button"
              onClick={handleUpdate}
              disabled={pending}
              aria-busy={pending}
              className="relative flex h-[30px] shrink-0 items-center justify-center rounded-full bg-[#D8FF49] px-4 text-[13px] before:absolute before:-inset-x-1 before:-inset-y-[7px] before:content-[''] font-extrabold text-[#0B1437] transition hover:bg-[#C6F02E] active:bg-[#C6F02E] disabled:cursor-wait disabled:opacity-70 focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1C41BA]"
            >
              <span className="uppercase tracking-wide">{pending ? "Saving…" : "Update"}</span>
            </button>
            <button
              ref={closeRef}
              type="button"
              onClick={close}
              disabled={pending}
              aria-label="Close preferences without saving"
              className="relative flex h-[30px] w-[30px] items-center justify-center rounded-full bg-white text-[#0B1437] before:absolute before:-inset-[7px] before:content-[''] hover:bg-slate-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#1C41BA]"
            >
              <X className="h-[13px] w-[13px]" strokeWidth={2.4} aria-hidden="true" />
            </button>
          </div>
        </div>

        <div aria-live="polite" className="shrink-0">
          {saveError && (
            <p role="alert" className="border-b border-rose-200 bg-rose-50 px-5 py-2.5 text-[13px] font-medium text-rose-700">{saveError}</p>
          )}
          {showErrors && !validation.ok && (
            <p role="alert" className="border-b border-amber-200 bg-amber-50 px-5 py-2.5 text-[13px] font-medium text-amber-800">{bannerError || "Fix the highlighted fields before updating."}</p>
          )}
        </div>

        {rolePickerOpen ? (
          roleList
        ) : (
          <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain bg-[#F1F3F7]" data-testid="preferences-scroll-body" ref={scrollBodyRef} style={{ overflowAnchor: "none" }}>
            <span className="sr-only">
              Update saves these to your account and refreshes Recommended.
              {isDirty && " Unsaved changes."}
            </span>
            {activeChips.length > 0 && (
              <div className="flex flex-wrap items-center gap-1.5 px-5 pt-1 pb-1" data-testid="preferences-chips" aria-label="Selected preferences" role="list">
                {(chipsExpanded ? activeChips : activeChips.slice(0, CHIP_STRIP_LIMIT)).map((c, i) => (
                  <span key={`${c.kind}-${c.text}-${i}`} data-chip={c.kind} role="listitem" className="max-w-full truncate rounded-md bg-[#E2E6EE] px-[5px] py-[3px] text-[11px] font-medium leading-[15px] text-[#0B1437]">{c.text}</span>
                ))}
                {activeChips.length > CHIP_STRIP_LIMIT && (
                  <button type="button" aria-expanded={chipsExpanded} onClick={() => setChipsExpanded((v) => !v)} className="relative rounded-md bg-white px-[5px] py-[3px] text-[11px] font-medium leading-[15px] text-[#0B1437] before:absolute before:-inset-2 before:content-[''] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#1C41BA]">
                    {chipsExpanded ? "Less" : `+${activeChips.length - CHIP_STRIP_LIMIT}`}
                  </button>
                )}
              </div>
            )}

            {group(
              "basic",
              "Basic Job Criteria",
              <span className="block text-[12px] text-[#8A94AE]">Function / Type / Work model / Location / Level / Posted</span>,
              <>
                <div>
                  <FieldLabel help="Ranks matching roles higher. Pick from the list or add your own title.">Job function</FieldLabel>
                  {(draft.roles.length > 0 || draft.directCategories.length > 0) && (
                    <div data-testid="job-function-chips" className="mb-2 flex flex-wrap gap-1.5">
                      {draft.roles.map((r) => (
                        <Pill key={r} onRemove={() => set("roles", draft.roles.filter((x) => x !== r))} removeLabel={`Remove ${r}`}>{r}</Pill>
                      ))}
                      {draft.directCategories.map((id) => (
                        <Pill
                          key={`category-${id}`}
                          onRemove={() => set("directCategories", draft.directCategories.filter((x) => x !== id))}
                          removeLabel={`Remove ${jobFunctionLabel(id)}`}
                        >
                          {jobFunctionLabel(id)}
                        </Pill>
                      ))}
                    </div>
                  )}
                  <button
                    ref={roleTriggerRef}
                    type="button"
                    onClick={() => setRolePickerOpen(true)}
                    aria-label={draft.roles.length || draft.directCategories.length ? "Add job function" : "Choose job functions"}
                    aria-haspopup="dialog"
                    className={`flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-[10px] border bg-white px-3 text-[14px] font-medium text-[#0B1437] hover:border-[#94A3B8] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#1C41BA] ${draft.roles.length || draft.directCategories.length ? "border-[#E1E7F3]" : "border-[#F2A7B5]"}`}
                  >
                    <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
                    Add
                  </button>
                </div>

                <TagInput
                  label="Excluded Title"
                  help="Hides any job whose title contains one of these words (not case-sensitive), even if it matches your job function."
                  values={draft.excludedTitles}
                  onChange={(v) => set("excludedTitles", v)}
                  placeholder="e.g. Sales, Intern"
                  disabled={!constraintsAvailable}
                  disabledReason={PENDING_CONSTRAINT_STORAGE}
                />
                {constraintsAvailable && !constraintsApplied && <NotAppliedNote />}

                <fieldset>
                  <legend className="float-left mb-2 text-[13px] font-bold text-[#0B1437]">Job type</legend>
                    <FieldClear show={draft.employmentTypes.length > 0} label="job type" onClear={() => set("employmentTypes", [])} />
                  <div className="grid grid-cols-2 gap-2">
                    {JOB_TYPE_OPTIONS.map((o) => (
                      <CheckOption key={o.id} checked={draft.employmentTypes.includes(o.id)} onChange={() => set("employmentTypes", toggleIn(draft.employmentTypes, o.id))}>
                        {o.label}
                      </CheckOption>
                    ))}
                  </div>
                </fieldset>

                <fieldset>
                  <legend className="float-left mb-2 text-[13px] font-bold text-[#0B1437]">Work model</legend>
                    <FieldClear show={draft.workModels.length > 0} label="work model" onClear={() => set("workModels", [])} />
                  <div className="grid grid-cols-2 gap-2 [&>label:last-child:nth-child(odd)]:col-span-full">
                    {WORK_MODELS.map((m) => (
                      <CheckOption
                        key={m}
                        checked={draft.workModels.includes(m)}
                        onChange={() =>
                          set(
                            "workModels",
                            constraintsAvailable ? toggleIn(draft.workModels, m) : draft.workModels.includes(m) ? [] : [m]
                          )
                        }
                      >
                        {m === "remote" ? "Remote anywhere" : WORK_MODEL_LABELS[m]}
                      </CheckOption>
                    ))}
                  </div>
                  <p className="mt-1.5 text-[12px] text-[#8A94AE]">
                    {!constraintsAvailable
                      ? "One choice for now: saving several needs a storage update on our side."
                      : draft.workModels.length > 1
                      ? "Saved as chosen. Ranking reads one choice only, so several rank as open to any setup."
                      : "One choice ranks that setup higher."}
                  </p>
                </fieldset>

                <div>
                  <div className="flex items-center justify-between gap-2">
                    <label htmlFor="pref-country" className="text-[13px] font-bold text-[#0B1437]">Location</label>
                    <select
                      id="pref-country"
                      value={draft.countryCode}
                      onChange={(e) => set("countryCode", e.target.value)}
                      className="h-11 max-w-[60%] rounded-lg border-0 bg-transparent pl-2 pr-1 text-right text-[16px] sm:text-[14px] font-semibold text-[#0B1437] focus:outline-none focus-visible:ring-2 focus-visible:ring-[#1C41BA]"
                    >
                      {!SUPPORTED_COUNTRIES.some((c) => c.code === committedCountry) && committedCountry && (
                        <option value={committedCountry}>{getCountryName(committedCountry) || committedCountry} (saved)</option>
                      )}
                      {SUPPORTED_COUNTRIES.map((c) => (
                        <option key={c.code || "ww"} value={c.code}>{c.code ? c.name : "Worldwide"}</option>
                      ))}
                    </select>
                  </div>
                  {draft.countryCode !== committedCountry && draft.locations.length > 0 && (
                    <p className="mt-1.5 text-[12px] text-[#92400E]">Your cities below are kept. Remove any that are outside {countryName || "your new choice"}.</p>
                  )}
                  {draft.locations.length > 0 && !locationAddOpen && (
                    <div className="mt-2 flex flex-wrap gap-1.5">
                      {draft.locations.map((v) => (
                        <Pill key={v} onRemove={() => set("locations", draft.locations.filter((x) => x !== v))} removeLabel={`Remove ${v}`}>
                          {v}
                        </Pill>
                      ))}
                    </div>
                  )}
                  {locationAddOpen ? (
                    <div className="mt-2">
                      <TagInput
                        label="Add cities or regions"
                        values={draft.locations}
                        onChange={(v) => set("locations", v)}
                        placeholder="Search or type a city"
                        suggestions={Array.from(new Set([...(draft.countryCode === "IN" || !draft.countryCode ? LOCATION_OPTIONS : []), ...legacyLocations]))}
                      />
                    </div>
                  ) : (
                    <button
                      type="button"
                      onClick={() => setLocationAddOpen(true)}
                      className="mt-2 flex min-h-[44px] w-full items-center justify-center gap-1.5 rounded-[10px] border border-[#E1E7F3] bg-white px-3 text-[14px] font-medium text-[#0B1437] hover:border-[#94A3B8] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#1C41BA]"
                    >
                      <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
                      Add
                    </button>
                  )}
                </div>

                <fieldset>
                  <legend className="mb-2 text-[13px] font-bold text-[#0B1437]">Experience level</legend>
                  <div className="grid grid-cols-2 gap-2">
                    {CANONICAL_EXPERIENCE_LEVELS.map((lvl) => (
                      <div
                        key={lvl}
                        className={`flex min-h-[44px] items-center rounded-lg border border-transparent bg-[#F3F5FA] pl-3 pr-1 text-[13px] focus-within:ring-2 focus-within:ring-[#1C41BA] ${
                          selectedLevels.includes(lvl) ? "font-medium text-[#0B1437]" : "text-[#3A4566]"
                        }`}
                      >
                        <label className="flex min-w-0 flex-1 cursor-pointer items-center gap-2 self-stretch py-2">
                          <input
                            type="checkbox"
                            className="h-4 w-4 shrink-0 accent-[#1C41BA]"
                            checked={selectedLevels.includes(lvl)}
                            onChange={() => toggleLevel(lvl)}
                          />
                          <span className="min-w-0">
                            {/* Wrap only after a slash or space (wbr adds no text, so names/labels stay exact). */}
                            {SHEET_LEVEL_LABELS[lvl].split("/").map((part, i) =>
                              i === 0 ? part : <React.Fragment key={i}>/<wbr />{part}</React.Fragment>
                            )}
                          </span>
                        </label>
                        <button
                          type="button"
                          aria-label={`About ${SHEET_LEVEL_LABELS[lvl]}`}
                          aria-expanded={levelHelp === lvl}
                          onClick={() => setLevelHelp(levelHelp === lvl ? null : lvl)}
                          className="flex h-11 w-8 shrink-0 items-center justify-center rounded-full text-[#8A94AE] hover:text-[#1C41BA] focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#1C41BA]"
                        >
                          <span className="grid h-[18px] w-[18px] place-items-center rounded-full border-[1.5px] border-[#3A4566] text-[11px] font-bold leading-none text-[#3A4566]" aria-hidden="true">?</span>
                        </button>
                      </div>
                    ))}
                  </div>
                  {levelHelp && <p className="mt-1.5 text-[12px] text-[#8A94AE]">{SHEET_LEVEL_HELP[levelHelp]}</p>}
                  {!constraintsApplied && <NotAppliedNote />}
                </fieldset>
                {advancedAvailable ? (
                  <div>
                    <YearsRangeControl
                      value={yearsRange}
                      onChange={(r) => setDraft((d) => ({ ...d, requiredYearsMin: r ? r.min : null, requiredYearsMax: r ? r.max : null }))}
                      action={<LabelClear show={yearsActive} label="years of experience" onClear={() => setDraft((d) => ({ ...d, requiredYearsMin: null, requiredYearsMax: null }))} text="Clear All" />}
                    />
                    <p className="mt-1 text-[12px] text-[#8A94AE]">
                      {constraintsApplied
                        ? "Shows jobs whose stated years overlap this range. Jobs that state no years stay in."
                        : "Saved, but not applied to your feed yet. Jobs that state no years stay in once it is."}
                    </p>
                  </div>
                ) : (
                  <PendingControl label="Years of experience (min / max)" reason="This control isn't enabled yet." />
                )}

                <fieldset>
                  <legend className="float-left mb-2 text-[13px] font-bold text-[#0B1437]">Date posted</legend>
                    <FieldClear show={constraintsAvailable && draft.datePosted !== null} label="date posted" onClear={() => set("datePosted", null)} text="Clear All" />
                  {constraintsAvailable ? (
                    <>
                      <div className="grid grid-cols-2 gap-2">
                        {DATE_OPTIONS.filter((o) => o.id !== null).map((o) => (
                          <label
                            key={o.id}
                            className={`flex min-h-[44px] cursor-pointer items-center gap-2.5 rounded-lg border border-transparent bg-[#F3F5FA] px-3 text-[13px] focus-within:ring-2 focus-within:ring-[#1C41BA] ${
                              draft.datePosted === o.id ? "font-medium text-[#0B1437]" : "text-[#3A4566]"
                            }`}
                          >
                            <input type="radio" name="pref-date" className="h-4 w-4 accent-[#1C41BA]" checked={draft.datePosted === o.id} onChange={() => set("datePosted", o.id)} onClick={() => { if (draft.datePosted === o.id) set("datePosted", null); }} />
                            {o.label}
                          </label>
                        ))}
                      </div>
                      {draft.datePosted !== null && <p className="mt-1.5 text-[12px] text-[#8A94AE]">Jobs whose source gives no posting date are left out while a window is set.</p>}
                      {!constraintsApplied && <NotAppliedNote />}
                    </>
                  ) : (
                    <p className="rounded-xl bg-[#F8FAFC] px-3 py-2 text-[12px] text-[#8A94AE]">{PENDING_CONSTRAINT_STORAGE}</p>
                  )}
                </fieldset>
              </>
            )}

            {group(
              "compensation",
              "Salary and work authorization",
              <>
                <SummaryLine label="Minimum" items={draft.minSalary && currency ? [`${formatMoney(draft.minSalary, currency)} / year`] : []} />
                <SummaryLine label="Work authorization" items={workAuthIds.map((id) => WORK_AUTH_OPTIONS.find((o) => o.id === id)!.label)} />
              </>,
              <>
                <div>
                  <FieldLabel
                    id="pref-salary-label"
                    action={<LabelClear show={draft.minSalary != null} label="minimum salary" onClear={() => set("minSalary", null)} text="Clear All" />}
                    help="Annual amount. Jobs listing a lower pay rank lower; pay in another currency and hourly or monthly pay is converted to a year, and jobs without pay info stay in."
                  >
                    Minimum annual salary <span className="ml-1">{draft.minSalary && currency ? formatMoney(draft.minSalary, currency) : draft.minSalary ? draft.minSalary.toLocaleString() : "Any"}</span>
                  </FieldLabel>
                  <input
                    type="range"
                    aria-labelledby="pref-salary-label"
                    min={0}
                    max={sliderMax}
                    step={sliderStep}
                    value={Math.min(draft.minSalary ?? 0, sliderMax)}
                    onChange={(e) => setMinSalary(Number(e.target.value) || null)}
                    aria-valuetext={draft.minSalary ? `${currency ? formatMoney(draft.minSalary, currency) : draft.minSalary} per year` : "No minimum"}
                    className="h-11 w-full appearance-none rounded-full bg-transparent [&::-webkit-slider-runnable-track]:h-2 [&::-webkit-slider-runnable-track]:rounded-full [&::-webkit-slider-runnable-track]:bg-[#E3E7EF] [&::-webkit-slider-thumb]:-mt-[9px] [&::-webkit-slider-thumb]:h-[26px] [&::-webkit-slider-thumb]:w-[26px] [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-[2.5px] [&::-webkit-slider-thumb]:border-[#0B1437] [&::-webkit-slider-thumb]:bg-[radial-gradient(circle,#0B1437_0_3.5px,#fff_4px)] [&::-webkit-slider-thumb]:shadow-md [&::-moz-range-track]:h-2 [&::-moz-range-track]:rounded-full [&::-moz-range-track]:bg-[#E3E7EF] [&::-moz-range-thumb]:h-[21px] [&::-moz-range-thumb]:w-[21px] [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-[2.5px] [&::-moz-range-thumb]:border-[#0B1437] [&::-moz-range-thumb]:bg-[radial-gradient(circle,#0B1437_0_3.5px,#fff_4px)]"
                  />
                  <div className="flex justify-between text-[11px] text-[#8A94AE]" aria-hidden="true">
                    <span>No minimum</span>
                    <span>{currency ? formatMoney(sliderMax, currency) : sliderMax.toLocaleString()}+</span>
                  </div>
                  <div className="mt-1 flex gap-2">
                    <label htmlFor="pref-currency" className="sr-only">Currency</label>
                    <select
                      id="pref-currency"
                      value={currency}
                      onChange={(e) => set("salaryCurrency", e.target.value)}
                      aria-invalid={Boolean(showErrors && validation.errors.salaryCurrency)}
                      className="h-11 w-24 shrink-0 rounded-xl border border-[#C5CCDA] aria-[invalid=true]:border-rose-500 aria-[invalid=true]:ring-2 aria-[invalid=true]:ring-rose-200 bg-white px-2 text-[16px] sm:text-[14px] focus:border-[#1C41BA] focus:outline-none focus:ring-2 focus:ring-[#DCE5FF]"
                    >
                      <option value="">—</option>
                      {Array.from(new Set([...CURRENCIES, ...(committed.salaryCurrency ? [committed.salaryCurrency] : [])])).map((c) => (
                        <option key={c} value={c}>{c}</option>
                      ))}
                    </select>
                    <label htmlFor="pref-salary" className="sr-only">Minimum annual salary amount</label>
                    <input
                      id="pref-salary"
                      type="number"
                      inputMode="numeric"
                      min={0}
                      step={sliderStep}
                      value={draft.minSalary ?? ""}
                      placeholder="No minimum"
                      onChange={(e) => setMinSalary(e.target.value === "" ? null : Number(e.target.value))}
                      aria-invalid={Boolean(showErrors && validation.errors.minSalary)}
                      aria-describedby="pref-salary-error"
                      className="h-11 min-w-0 flex-1 rounded-xl border border-[#C5CCDA] aria-[invalid=true]:border-rose-500 aria-[invalid=true]:ring-2 aria-[invalid=true]:ring-rose-200 bg-white px-3 text-[16px] sm:text-[14px] focus:border-[#1C41BA] focus:outline-none focus:ring-2 focus:ring-[#DCE5FF]"
                    />
                  </div>
                  <p id="pref-salary-error" className="mt-1 text-[12px] font-medium text-rose-700">
                    {showErrors ? validation.errors.minSalary || validation.errors.salaryCurrency || "" : ""}
                  </p>
                </div>

                <fieldset>
                  <legend className="text-[13px] font-bold text-[#0B1437]">"Work authorization"</legend>
                  <p className="mb-2 mt-0.5 text-[12px] leading-snug text-[#8A94AE]">
                    Saved to your profile. It doesn’t filter jobs yet.
                  </p>
                  <div className="space-y-2">
                    {WORK_AUTH_OPTIONS.map((o) => (
                      <CheckOption key={o.id} checked={workAuthIds.includes(o.id as WorkAuthId)} onChange={() => set("workAuth", toggleWorkAuth(draft.workAuth, o.id as WorkAuthId))}>
                        {o.id === "requires_sponsorship" && isUS ? "I need visa sponsorship (e.g. H-1B)." : o.label}
                      </CheckOption>
                    ))}
                  </div>
                </fieldset>
                {/* Security-clearance and citizen-only exclusions were removed from the UI (owner, 12 Dec): they are
                    description-classified through jobs.work_authorization_requirements, and measured against live data
                    they return the identical feed with and without the param. A control that cannot change the feed is
                    the thing he objects to, so the rows go rather than staying as a promise. The server logic is
                    untouched and starts working again once that classification is backfilled. */}
              </>
            )}

            {group(
              "interests",
              "Areas of Interests",
              advancedAvailable && (draft.preferredSkills.length > 0 || draft.excludedSkills.length > 0) ? (
                <>
                  <SummaryLine label={`Preferred skills${preferredSkillsApplied ? "" : " (saved, not applied)"}`} items={draft.preferredSkills} />
                  <SummaryLine label={`Excluded skills${excludedSkillsApplied ? "" : " (saved, not applied)"}`} items={draft.excludedSkills} />
                </>
              ) : (
                <p className="text-[12px] text-[#8A94AE]">{advancedAvailable ? "No skills set" : "Not available yet"}</p>
              ),
              <>
                {advancedAvailable ? (
                  <fieldset className="space-y-2">
                    <legend className="text-[13px] font-bold text-[#0B1437]">Industry</legend>
                    <p className="text-[12px] text-[#8A94AE]">Covers jobs whose company has a known category. Jobs without one are never matched by Include and are never hidden by Exclude.{industryApplied ? "" : " Saved, not applied to your feed yet."}</p>
                    {/* The list saving keeps (normalizeIndustryIds). Company types belong to another column and were dropped here. */}
                    <p className="text-[13px] font-bold text-[#0B1437]">Industry: include only</p>
                    {INDUSTRY_IDS.map((id) => (
                      <CheckOption key={`inc-${id}`} checked={draft.preferredIndustries.includes(id)} onChange={() => set("preferredIndustries", toggleIn(draft.preferredIndustries, id))}>
                        {INDUSTRY_LABELS[id]}
                      </CheckOption>
                    ))}
                    <p className="text-[13px] font-bold text-[#0B1437]">Excluded Industry</p>
                    {INDUSTRY_IDS.map((id) => (
                      <CheckOption key={`exc-${id}`} checked={draft.excludedIndustries.includes(id)} onChange={() => set("excludedIndustries", toggleIn(draft.excludedIndustries, id))}>
                        {INDUSTRY_LABELS[id]}
                      </CheckOption>
                    ))}
                    {showErrors && validation.errors.industries && (
                      <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-800">{validation.errors.industries}</p>
                    )}
                  </fieldset>
                ) : (
                  <PendingControl label="Industries to include / exclude" reason="This control isn't enabled yet." />
                )}
                {advancedAvailable ? (
                  <>
                    <TagInput
                      label="Preferred skills"
                      help={`Skills you want more of. ${preferredHelp}`}
                      values={draft.preferredSkills}
                      onChange={(v) => set("preferredSkills", v)}
                      placeholder="Type a skill"
                      suggestions={skillSuggestions}
                      onClear={() => set("preferredSkills", [])}
                      clearLabel="preferred skills"
                      normalize={normalizeSkillList}
                      keyOf={skillKey}
                      maxItems={MAX_SKILLS}
                    />
                    <TagInput
                      label="Excluded skills"
                      help={`Hides jobs that list one of these skills.${excludedSkillsApplied ? "" : " Saved, but not applied to your feed yet."} Jobs with no skill data stay in.`}
                      values={draft.excludedSkills}
                      onChange={(v) => set("excludedSkills", v)}
                      placeholder="Type a skill"
                      suggestions={skillSuggestions}
                      onClear={() => set("excludedSkills", [])}
                      clearLabel="excluded skills"
                      normalize={normalizeSkillList}
                      keyOf={skillKey}
                      maxItems={MAX_SKILLS}
                    />
                    <p className="text-[12px] text-[#8A94AE]">Matches skills exactly as a job lists them. A to Z ignore case. Other letters must match exactly. Your resume skills are unchanged.</p>
                    {showErrors && validation.errors.skills && (
                      <p role="alert" className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-800">{validation.errors.skills}</p>
                    )}
                  </>
                ) : (
                  <PendingControl label="Skills" reason="This control isn't enabled yet. Your resume skills are unchanged." />
                )}
                <CheckOption checked={draft.roleTrack === "ic"} disabled={!exclusionsAvailable} onChange={() => set("roleTrack", draft.roleTrack === "ic" ? null : "ic")}>
                  Individual contributor roles only{exclusionsAvailable && !exclusionsServerApplied ? " (saved, not applied)" : ""}
                </CheckOption>
                <CheckOption checked={draft.roleTrack === "manager"} disabled={!exclusionsAvailable} onChange={() => set("roleTrack", draft.roleTrack === "manager" ? null : "manager")}>
                  Manager roles only{exclusionsAvailable && !exclusionsServerApplied ? " (saved, not applied)" : ""}
                </CheckOption>
                {exclusionsAvailable && exclusionsServerApplied && draft.roleTrack && (
                  <p className="text-[12px] text-[#8A94AE]">Titles decide: manager/head/director/VP titles are manager roles, clear IC titles are individual contributor, anything unclear stays visible under both.</p>
                )}
              </>
            )}

            {group(
              "company",
              "Company Insights",
              <>
                <SummaryLine label={`Only${notAppliedTag}`} items={constraintsAvailable ? draft.includedCompanies : []} />
                <SummaryLine label={`Never${notAppliedTag}`} items={constraintsAvailable ? draft.excludedCompanies : []} />
              </>,
              <>
                <TagInput
                  label="Company"
                  help="Exact company name, not case-sensitive. Leave empty for all companies."
                  values={draft.includedCompanies}
                  onChange={(v) => set("includedCompanies", v)}
                  placeholder="Type a company name"
                  disabled={!constraintsAvailable}
                  disabledReason={PENDING_CONSTRAINT_STORAGE}
                  onClear={() => set("includedCompanies", [])}
                  clearLabel="only-show companies"
                />
                <TagInput
                  label="Exclude Company"
                  help="Exact company name, not case-sensitive."
                  values={draft.excludedCompanies}
                  onChange={(v) => set("excludedCompanies", v)}
                  placeholder="Type a company name"
                  disabled={!constraintsAvailable}
                  disabledReason={PENDING_CONSTRAINT_STORAGE}
                  onClear={() => set("excludedCompanies", [])}
                  clearLabel="never-show companies"
                />
                {constraintsAvailable && !constraintsApplied && <NotAppliedNote />}
                {conflicts.length > 0 && (
                  <p role="status" className="rounded-xl border border-amber-200 bg-amber-50 px-3 py-2 text-[12px] text-amber-800">
                    {conflicts.join(", ")} {conflicts.length === 1 ? "is" : "are"} in both lists. {validation.errors.companies}
                  </p>
                )}
                <CheckOption checked={draft.excludeStaffingAgencies} disabled={!exclusionsAvailable} onChange={() => set("excludeStaffingAgencies", !draft.excludeStaffingAgencies)}>
                  Exclude staffing agencies{exclusionsAvailable && !exclusionsServerApplied ? " (saved, not applied)" : ""}
                </CheckOption>
                {exclusionsAvailable && exclusionsServerApplied && draft.excludeStaffingAgencies && (
                  <p className="text-[12px] text-[#8A94AE]">Hides jobs from known staffing/recruiting agencies only. Every other company stays visible.</p>
                )}
              </>
            )}
            <div className="pointer-events-none sticky bottom-0 flex justify-end px-4 pb-3 pt-2">
              <button
                type="button"
                onClick={resetAll}
                className="pointer-events-auto relative flex h-8 items-center gap-1.5 rounded-full border-[1.5px] border-[#1C41BA] bg-white px-3 text-[12.5px] font-bold text-[#1C41BA] before:absolute before:-inset-x-1 before:-inset-y-1.5 before:content-[''] active:bg-[#EEF2FF] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1C41BA]"
              >
                <RotateCcw className="h-[13px] w-[13px]" aria-hidden="true" />
                Clear all
              </button>
            </div>
          </div>
        )}
      </div>
    </div>,
    document.body
  );
}
