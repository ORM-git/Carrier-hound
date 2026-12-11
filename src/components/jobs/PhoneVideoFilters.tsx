"use client";
import React, { useEffect, useRef, useState } from "react";
import { X, ChevronDown, Plus, Search, Lock } from "lucide-react";
import { SUPPORTED_COUNTRIES } from "@/lib/countries";
import { CANONICAL_EXPERIENCE_LEVELS, EXPERIENCE_LEVEL_LABELS } from "@/lib/jobs/experienceLevels";
import {
  DATE_POSTED_FILTER_LABELS,
  JOB_TYPE_FILTER_LABELS,
  SOURCE_TYPE_FILTER_LABELS,
  WORK_MODEL_FILTER_LABELS,
  filterValueLabel,
} from "@/lib/jobs/filterValueLabels";
import { normalizeTextList, savedFeedConstraintsEnforced } from "@/lib/preferences/feedConstraints";
import type { JobFilterValues } from "./JobFilterBar";
import { useSheetPresence } from "./hooks/useSheetPresence";
import SavedPrioritiesNote from "./SavedPrioritiesNote";
import "./phone-video-filters.css";
import { focusSearchUnlessTouch } from "@/lib/ui/touchFocus";

type Group = "basic" | "compensation" | "interests" | "company";
type Picker = "countryCode" | "location" | "category" | "company";
type ListKey = "excludedTitles" | "includedCompanies" | "excludedCompanies";
const LIST_LABELS: Record<ListKey, string> = {
  excludedTitles: "Excluded title",
  includedCompanies: "Include company",
  excludedCompanies: "Exclude company",
};
const LIST_CHIP: Record<ListKey, string> = {
  excludedTitles: "Not title: ",
  includedCompanies: "Company: ",
  excludedCompanies: "Not company: ",
};
const CATEGORIES = [
  ["ai", "AI & Machine Learning"],
  ["engineering", "Engineering & Software"],
  ["product", "Product Management"],
  ["design", "Design & Creative"],
  ["data", "Data Science & Analytics"],
  ["marketing", "Marketing & Growth"],
  ["sales", "Sales & Business Development"],
  ["operations", "Operations & Support"],
  ["finance", "Finance & Accounting"],
  ["healthcare", "Healthcare"],
  ["legal", "Legal & Compliance"],
  ["customer-support", "Customer Support"],
  ["education", "Education & Teaching"],
  ["logistics", "Logistics & Supply Chain"],
  ["construction-trades", "Construction & Skilled Trades"],
  ["hospitality", "Hospitality & Food Service"],
  ["retail", "Retail"],
  ["other", "Other"],
];
const GROUPS: Array<[Group, string, string]> = [
  ["basic", "Basic Job Criteria", "Job type / Work model / Location / Level"],
  ["compensation", "Compensation & Sponsorship", "Minimum annual salary"],
  ["interests", "Areas of Interests", "Job category"],
  ["company", "Company Insights", "Company search / Job source"],
];
const LABELS: Record<Picker, string> = {
  countryCode: "Country",
  location: "City or specific area",
  category: "Job category",
  company: "Company",
};
const split = (v: string) =>
  v
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean);
const reset = (sort: JobFilterValues["sort"]): JobFilterValues => ({
  countryCode: "",
  location: "",
  category: "",
  level: "",
  jobType: "",
  workModel: "",
  datePosted: "",
  salaryMin: "",
  sourceType: "",
  company: "",
  industry: "",
  experience: "",
  excludedTitles: [],
  includedCompanies: [],
  excludedCompanies: [],
  hidden: false,
  sort,
});

/**
 * Browse filters for the phone layout. Update uses the existing transient Jobs callback, never profile storage.
 * It shows the saved preferences the desktop bar shows, from the same derivation, so the two widths agree on which
 * filters are selected (owner, 11 Dec). A saved value is marked as saved and is not sent as a hard filter; choosing
 * a value on a control is what makes it strict for this visit.
 */
export default function PhoneVideoFilters({
  isOpen,
  onClose,
  filters,
  onApply,
  triggerRef,
  isPro = true,
  savedDisplay,
  onDismissSaved,
  savedListTerms,
  savedPriorities,
}: {
  isOpen: boolean;
  onClose: () => void;
  filters: JobFilterValues;
  onApply: (d: JobFilterValues) => void;
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
  /** Owner, 6 Dec: the company filter (single + include list) is paid-only. False shows a lock note. */
  isPro?: boolean;
  /** Saved preferences shown as pre-selected on these controls only. Display only: never sent, never counted twice. */
  savedDisplay?: Partial<Pick<JobFilterValues, "countryCode" | "jobType" | "workModel" | "level" | "datePosted" | "salaryMin">>;
  /** The reader cleared a saved value on this visit: hide it here too, and stop sending it. */
  onDismissSaved?: (id: string) => void;
  /** Saved list terms (excluded titles, companies) shown as dashed tags. */
  savedListTerms?: Array<{ key: "excludedTitles" | "includedCompanies" | "excludedCompanies"; value: string }>;
  /** Same row the All Filters drawer shows, so the saved-preferences editor is one tap away on a phone. */
  savedPriorities?: { summary?: string; narrowing?: string; onEdit: () => void };
}) {
  const { present, exiting } = useSheetPresence(isOpen);
  // Owner flag (default off): when off the list params are never sent, so their controls are not shown.
  const listsEnabled = savedFeedConstraintsEnforced();
  const [draft, setDraft] = useState<JobFilterValues>(filters);
  const [expanded, setExpanded] = useState<Group | null>(null);
  const [picker, setPicker] = useState<Picker | null>(null);
  const [query, setQuery] = useState("");
  const [salaryError, setSalaryError] = useState("");
  const panel = useRef<HTMLDivElement>(null),
    pickerTrigger = useRef<Picker | null>(null);
  const closeRef = useRef(onClose);
  closeRef.current = onClose;
  useEffect(() => {
    if (!isOpen) return;
    const trigger = triggerRef?.current;
    pickerTrigger.current = null;
    setDraft({
      ...filters,
      excludedTitles: filters.excludedTitles ?? [],
      includedCompanies: filters.includedCompanies ?? [],
      excludedCompanies: filters.excludedCompanies ?? [],
      hidden: false,
    });
    setExpanded(null);
    setPicker(null);
    setQuery("");
    setSalaryError("");
    panel.current?.querySelector<HTMLButtonElement>("button")?.focus();
    return () => {
      trigger?.focus();
    };
    // A new draft is made once per open. Parent rerenders never overwrite in-progress edits.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen]);
  useEffect(() => {
    if (picker) focusSearchUnlessTouch(panel.current?.querySelector<HTMLInputElement>("input[type=search]"), panel.current?.querySelector<HTMLElement>("button"));
    else if (pickerTrigger.current)
      panel.current
        ?.querySelector<HTMLButtonElement>(`[data-picker-trigger="${pickerTrigger.current}"]`)
        ?.focus();
  }, [picker]);
  if (!present) return null;
  const set = <K extends keyof JobFilterValues>(key: K, value: JobFilterValues[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));
  // An explicit value wins; otherwise the saved preference shows selected. An explicit location text also wins over
  // the saved country, so opening this sheet cannot submit both.
  const savedKeys = (["countryCode", "jobType", "workModel", "level", "datePosted", "salaryMin"] as const).filter(
    (k) => !draft[k] && savedDisplay?.[k] && !(k === "countryCode" && draft.location)
  );
  const shown: JobFilterValues = { ...draft };
  for (const k of savedKeys) shown[k] = savedDisplay![k] as string;
  const isSaved = (k: "countryCode" | "jobType" | "workModel" | "level" | "datePosted" | "salaryMin") => savedKeys.includes(k);
  const savedTitle = "From your saved preferences. It ranks your results; confirm it to filter strictly.";
  const toggle = (key: "jobType" | "workModel" | "level", value: string) =>
    setDraft((d) => {
      // A saved value starts selected; touching the control makes it an explicit filter for this visit.
      const base = split(d[key] || (key === "level" ? "" : savedDisplay?.[key]) || "");
      return {
        ...d,
        [key]: base.includes(value) ? base.filter((v) => v !== value).join(", ") : [...base, value].join(", "),
      };
    });
  const closePicker = () => {
    setPicker(null);
    setQuery("");
  };
  const launch = (key: Picker) => {
    pickerTrigger.current = key;
    setPicker(key);
    setQuery("");
  };
  const choiceList = (
    key: "jobType" | "workModel" | "level",
    title: string,
    options: Array<[string, string]>
  ) => (
    <fieldset className="cm-vf-field">
      <legend>
        {title}
        <button type="button" onClick={() => set(key, "")}>
          Clear all
        </button>
      </legend>
      <div className="cm-vf-options">
        {options.map(([id, label]) => (
          <label key={id}>
            <input
              type="checkbox"
              checked={split(String(shown[key] || "")).includes(id)}
              onChange={() => toggle(key, id)}
            />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
  const picked = (key: Picker) =>
    key === "countryCode"
      ? SUPPORTED_COUNTRIES.find((c) => c.code === shown.countryCode)?.name || shown.countryCode
      : key === "category"
        ? CATEGORIES.find((c) => c[0] === draft.category)?.[1] || draft.category
        : draft[key];
  const listField = (key: Picker) => (
    <div className="cm-vf-field">
      <div className="cm-vf-label">{LABELS[key]}</div>
      {draft[key] && (
        <div className="cm-vf-tags">
          <span className="cm-vf-tag">
            {picked(key)}
            <button type="button" aria-label={`Remove ${LABELS[key]}`} onClick={() => set(key, "")}>
              <X size={12} />
            </button>
          </span>
        </div>
      )}
      <button
        className="cm-vf-add"
        type="button"
        data-picker-trigger={key}
        onClick={() => launch(key)}
      >
        <Plus size={13} />
        {draft[key] ? "Change" : "Add"}
      </button>
    </div>
  );
  const textList = (key: ListKey) => (
    <div className="cm-vf-field">
      <div className="cm-vf-label">{LIST_LABELS[key]}</div>
      {!!savedListTerms?.some((t) => t.key === key && !(draft[key] ?? []).some((v) => v.toLowerCase() === t.value.toLowerCase())) && (
        <div className="cm-vf-tags">
          {savedListTerms!
            .filter((t) => t.key === key && !(draft[key] ?? []).some((v) => v.toLowerCase() === t.value.toLowerCase()))
            .map((t) => (
              <span key={`saved-${t.value}`} className="cm-vf-tag" data-saved="true" title={savedTitle}>
                {t.value}
                <button type="button" aria-label={`Hide saved ${LIST_LABELS[key]} ${t.value}`} onClick={() => onDismissSaved?.(`${key}:${t.value}`)}>
                  <X size={12} />
                </button>
              </span>
            ))}
        </div>
      )}
      {!!draft[key]?.length && (
        <div className="cm-vf-tags">
          {draft[key]!.map((v) => (
            <span className="cm-vf-tag" key={v}>
              {v}
              <button
                type="button"
                aria-label={`Remove ${LIST_LABELS[key]} ${v}`}
                onClick={() => set(key, (draft[key] ?? []).filter((x) => x !== v))}
              >
                <X size={12} />
              </button>
            </span>
          ))}
        </div>
      )}
      <form
        className="cm-vf-inline-add"
        onSubmit={(e) => {
          e.preventDefault();
          const input = e.currentTarget.elements.namedItem("value") as HTMLInputElement;
          set(key, normalizeTextList([...(draft[key] ?? []), input.value]));
          input.value = "";
        }}
      >
        <input name="value" aria-label={`Add ${LIST_LABELS[key]}`} maxLength={100} />
        <button type="submit">
          <Plus size={13} />
          Add
        </button>
      </form>
    </div>
  );
  const chips: Array<{ key: keyof JobFilterValues; value: string; label: string; saved?: boolean }> = [];
  for (const key of ["excludedTitles", "includedCompanies", "excludedCompanies"] as const)
    for (const value of draft[key] ?? []) chips.push({ key, value, label: LIST_CHIP[key] + value });
  for (const key of [
    "countryCode",
    "location",
    "category",
    "jobType",
    "workModel",
    "level",
    "datePosted",
    "salaryMin",
    "sourceType",
    "company",
    "experience",
  ] as const) {
    const raw = String(shown[key] || "");
    if (!raw || raw === "all") continue;
    const values = ["jobType", "workModel", "level"].includes(key) ? split(raw) : [raw];
    for (const value of values) {
      const label =
        key === "countryCode"
          ? picked("countryCode") || value
          : key === "category"
            ? picked("category") || value
            : key === "level"
              ? EXPERIENCE_LEVEL_LABELS[value as keyof typeof EXPERIENCE_LEVEL_LABELS] || value
              : key === "jobType"
                ? filterValueLabel(JOB_TYPE_FILTER_LABELS, value)
                : key === "workModel"
                  ? filterValueLabel(WORK_MODEL_FILTER_LABELS, value)
                  : key === "datePosted"
                    ? filterValueLabel(DATE_POSTED_FILTER_LABELS, value)
                    : key === "sourceType"
                      ? filterValueLabel(SOURCE_TYPE_FILTER_LABELS, value)
                      : key === "salaryMin"
                        ? `USD ${Number(value).toLocaleString()}+`
                        : value;
      const saved =
        (key === "countryCode" ||
          key === "jobType" ||
          key === "workModel" ||
          key === "level" ||
          key === "datePosted" ||
          key === "salaryMin") &&
        isSaved(key);
      chips.push({ key, value, label, saved });
    }
  }
  const removeChip = (key: keyof JobFilterValues, value: string) => {
    if (key === "excludedTitles" || key === "includedCompanies" || key === "excludedCompanies")
      set(key, (draft[key] ?? []).filter((x) => x !== value));
    else if (key === "jobType" || key === "workModel" || key === "level") toggle(key, value);
    else setDraft((d) => ({ ...d, [key]: "" }));
  };
  const keydown = (e: React.KeyboardEvent) => {
    if (e.key === "Escape") {
      e.preventDefault();
      e.stopPropagation();
      if (picker) closePicker();
      else closeRef.current();
    }
    if (e.key === "Tab") {
      const nodes = Array.from(
        panel.current?.querySelectorAll<HTMLElement>("button:not([disabled]),input,select") || []
      ).filter((n) => n.getClientRects().length && !n.closest("[inert]"));
      const first = nodes[0],
        last = nodes[nodes.length - 1];
      if (
        e.shiftKey &&
        (document.activeElement === first || !panel.current?.contains(document.activeElement))
      ) {
        e.preventDefault();
        last?.focus();
      } else if (
        !e.shiftKey &&
        (document.activeElement === last || !panel.current?.contains(document.activeElement))
      ) {
        e.preventDefault();
        first?.focus();
      }
    }
  };
  const apply = () => {
    const salary = String(draft.salaryMin ?? "").trim();
    if (salary && (!Number.isFinite(Number(salary)) || Number(salary) < 0)) {
      setSalaryError("Enter a valid annual amount of zero or more.");
      setExpanded("compensation");
      return;
    }
    onApply({ ...draft, salaryMin: salary, hidden: false });
    closeRef.current();
  };
  const unavailable = (text: string) => (
    <p className="cm-vf-unavailable">{text} Not available in Jobs filters yet.</p>
  );
  const pickerOptions =
    picker === "category"
      ? CATEGORIES
      : picker === "countryCode"
        ? SUPPORTED_COUNTRIES.map((c) => [c.code, c.name])
        : [];
  return (
    <div
      className="cm-vf-root cm-phone-job-filters"
      data-state={exiting ? "closing" : "open"}
      aria-hidden={exiting || undefined}
      ref={(e) => {
        if (e) e.inert = exiting;
      }}
    >
      <button
        className="cm-vf-backdrop"
        type="button"
        tabIndex={-1}
        aria-label="Close filters backdrop"
        onClick={onClose}
      />
      {/* Dialog handles keyboard events from all controls. */}
      {/* eslint-disable-next-line jsx-a11y/no-noninteractive-element-interactions */}
      <div
        className="cm-vf-panel"
        ref={panel}
        role="dialog"
        aria-modal="true"
        aria-label={picker ? LABELS[picker] : "Filter positions"}
        onKeyDown={keydown}
      >
        <header className="cm-vf-header">
          <h2>
            {picker ? LABELS[picker] : "Preference"}
            {!picker && <span aria-label={`${chips.length} selected filters`}>{chips.length}</span>}
          </h2>
          <div>
            {!picker && (
              <button className="cm-vf-update" type="button" onClick={apply}>
                Update
              </button>
            )}
            <button
              type="button"
              aria-label={picker ? "Back to filters" : "Close filter settings"}
              onClick={picker ? closePicker : onClose}
            >
              <X size={16} />
            </button>
          </div>
        </header>
        {picker ? (
          <div className="cm-vf-picker" key={picker}>
            {draft[picker] && (
              <div className="cm-vf-tags">
                <span className="cm-vf-tag">
                  {picked(picker)}
                  <button
                    type="button"
                    aria-label={`Remove selected ${LABELS[picker]}`}
                    onClick={() => set(picker, "")}
                  >
                    <X size={12} />
                  </button>
                </span>
              </div>
            )}
            <label className="cm-vf-search">
              <Search size={15} />
              <input
                type="search"
                aria-label={`Search ${LABELS[picker]}`}
                placeholder={`Search ${LABELS[picker].toLowerCase()}`}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
              />
            </label>
            <div className="cm-vf-picker-scroll">
              {picker === "countryCode" || picker === "category" ? (
                <div className="cm-vf-picker-options">
                  {pickerOptions
                    .filter(([, label]) => label.toLowerCase().includes(query.toLowerCase()))
                    .map(([id, label]) => (
                      <button
                        key={id || "all"}
                        type="button"
                        aria-pressed={(draft[picker] || "") === id}
                        onClick={() => set(picker, id)}
                      >
                        {label}
                        {(draft[picker] || "") === id && <span aria-hidden="true">✓</span>}
                      </button>
                    ))}
                </div>
              ) : (
                <div className="cm-vf-free-add">
                  <p>
                    {picker === "company"
                      ? "Matches company names containing this text."
                      : "Matches the city or area text on the job listing."}
                  </p>
                  <button
                    type="button"
                    disabled={!query.trim()}
                    onClick={() => {
                      set(picker, query.trim());
                      setQuery("");
                    }}
                  >
                    Use {query.trim() || "selection"}
                  </button>
                </div>
              )}
            </div>
          </div>
        ) : (
          <>
            <div className="cm-vf-summary">
              {chips.slice(0, 6).map((c) => (
                <span key={`${c.key}-${c.value}`} data-saved={c.saved ? "true" : undefined} title={c.saved ? savedTitle : undefined}>
                  {c.label}
                  <button
                    type="button"
                    aria-label={c.saved ? `Hide saved filter ${c.label}` : `Remove filter ${c.label}`}
                    onClick={() => (c.saved ? onDismissSaved?.(c.key as "countryCode" | "jobType" | "workModel" | "level" | "datePosted" | "salaryMin") : removeChip(c.key, c.value))}
                  >
                    <X size={10} />
                  </button>
                </span>
              ))}
              {chips.length > 6 && <span>+{chips.length - 6}</span>}
            </div>
            <div className="cm-vf-scroll">
              {savedPriorities && (
                <SavedPrioritiesNote
                  where="phone"
                  summary={savedPriorities.summary}
                  narrowing={savedPriorities.narrowing}
                  onEdit={savedPriorities.onEdit}
                />
              )}
              {GROUPS.map(([id, title, summary]) => (
                <section className="cm-vf-group" key={id}>
                  <h3>
                    <button
                      type="button"
                      aria-expanded={expanded === id}
                      aria-controls={`phone-filter-${id}`}
                      onClick={() => {
                        setExpanded(expanded === id ? null : id);
                        panel.current?.querySelector(".cm-vf-scroll")?.scrollTo?.({ top: 0 });
                      }}
                    >
                      <span>
                        {title}
                        {expanded !== id && <small>{summary}</small>}
                      </span>
                      <ChevronDown size={15} className={expanded === id ? "cm-vf-rotated" : ""} />
                    </button>
                  </h3>
                  <div
                    className="cm-vf-expand"
                    id={`phone-filter-${id}`}
                    data-expanded={expanded === id}
                    aria-hidden={expanded !== id}
                    ref={(e) => {
                      if (e) e.inert = expanded !== id;
                    }}
                  >
                    <div>
                      <div className="cm-vf-group-body">
                        {id === "basic" && (
                          <>
                            {choiceList("jobType", "Job type", [
                              ["full-time", "Full-time"],
                              ["contract", "Contract"],
                              ["part-time", "Part-time"],
                              ["internship", "Internship"],
                            ])}
                            {choiceList("workModel", "Work model", [
                              ["onsite", "Onsite"],
                              ["hybrid", "Hybrid"],
                              ["remote", "Remote"],
                            ])}
                            {listField("countryCode")}
                            {listField("location")}
                            {choiceList(
                              "level",
                              "Experience level",
                              CANONICAL_EXPERIENCE_LEVELS.map((l) => [
                                l,
                                EXPERIENCE_LEVEL_LABELS[l],
                              ])
                            )}
                            <fieldset className="cm-vf-field">
                              <legend>
                                Date posted
                                <button type="button" onClick={() => set("datePosted", "")}>
                                  Clear all
                                </button>
                              </legend>
                              <div className="cm-vf-options">
                                {[
                                  ["24h", "Past 24 hours"],
                                  ["3d", "Past 3 days"],
                                  ["7d", "Past week"],
                                  ["30d", "Past month"],
                                ].map(([v, label]) => (
                                  <label key={v}>
                                    <input
                                      type="radio"
                                      name="phone-filter-date"
                                      checked={String(shown.datePosted || "") === v}
                                      onChange={() => set("datePosted", v)}
                                    />
                                    {label}
                                  </label>
                                ))}
                              </div>
                            </fieldset>
                            {listsEnabled && textList("excludedTitles")}
                            {unavailable(
                              `Multiple job functions, required years of experience, Director / Executive level and search radius${listsEnabled ? "" : ", and excluded titles (off until enabled by the owner)"}.`
                            )}
                          </>
                        )}
                        {id === "compensation" && (
                          <>
                            {isSaved("salaryMin") && (
                              <div className="cm-vf-tags">
                                <span className="cm-vf-tag" data-saved="true" title={savedTitle}>
                                  {`From your saved preferences: ${Number(shown.salaryMin) / 1000}k+`}
                                  <button
                                    type="button"
                                    aria-label="Hide saved minimum salary"
                                    onClick={() => onDismissSaved?.("salaryMin")}
                                  >
                                    <X size={12} />
                                  </button>
                                </span>
                              </div>
                            )}
                            <label className="cm-vf-field">
                              Minimum annual salary (USD)
                              <input
                                className="cm-vf-salary"
                                aria-label="Minimum annual salary USD"
                                type="number"
                                min="0"
                                step="1000"
                                value={draft.salaryMin ?? ""}
                                onChange={(e) => {
                                  set("salaryMin", e.target.value);
                                  setSalaryError("");
                                }}
                                aria-invalid={!!salaryError}
                              />
                            </label>
                            {salaryError && <p role="alert">{salaryError}</p>}
                            {unavailable(
                              "Visa sponsorship, clearance and citizenship restrictions."
                            )}
                          </>
                        )}
                        {id === "interests" && (
                          <>
                            {listField("category")}
                            {unavailable("Industry, skills and IC / manager role type.")}
                          </>
                        )}
                        {id === "company" && (
                          <>
                            {isPro ? (
                              listField("company")
                            ) : (
                              <div className="cm-vf-field">
                                <div className="cm-vf-label">Company</div>
                                <div className="flex items-center gap-2 text-[13px] text-[#94A3B8]">
                                  <Lock className="w-3.5 h-3.5 shrink-0" />
                                  <span>Pro feature</span>
                                </div>
                              </div>
                            )}
                            {listsEnabled && (isPro ? textList("includedCompanies") : (
                              <div className="cm-vf-field">
                                <div className="cm-vf-label">{LIST_LABELS.includedCompanies}</div>
                                <div className="flex items-center gap-2 text-[13px] text-[#94A3B8]">
                                  <Lock className="w-3.5 h-3.5 shrink-0" />
                                  <span>Pro feature</span>
                                </div>
                              </div>
                            ))}
                            {listsEnabled && textList("excludedCompanies")}
                            <fieldset className="cm-vf-field">
                              <legend>
                                Job source
                                <button type="button" onClick={() => set("sourceType", "")}>
                                  Clear all
                                </button>
                              </legend>
                              <div className="cm-vf-options">
                                {[
                                  ["ats", "Direct portals"],
                                  ["direct", "Employer"],
                                  ["aggregator", "Aggregator"],
                                ].map(([v, label]) => (
                                  <label key={v}>
                                    <input
                                      type="radio"
                                      name="phone-filter-source"
                                      checked={draft.sourceType === v}
                                      onChange={() => set("sourceType", v)}
                                    />
                                    {label}
                                  </label>
                                ))}
                              </div>
                            </fieldset>
                            {unavailable(
                              `Company stage and staffing-agency exclusion${listsEnabled ? "" : ", and company include / exclude lists (off until enabled by the owner)"}.`
                            )}
                          </>
                        )}
                      </div>
                    </div>
                  </div>
                </section>
              ))}
              <button
                type="button"
                className="cm-vf-reset"
                onClick={() => {
                  setDraft(reset(filters.sort));
                  setSalaryError("");
                }}
              >
                Reset filters
              </button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}
