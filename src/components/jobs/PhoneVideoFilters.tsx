"use client";
import React, { useEffect, useRef, useState } from "react";
import { X, ChevronDown, Plus, Search, Lock } from "lucide-react";
import { SUPPORTED_COUNTRIES } from "@/lib/countries";
import type { CountryOptionWithCount } from "@/lib/jobs/countryCatalog";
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
import "./phone-video-filters.css";
import { focusSearchUnlessTouch } from "@/lib/ui/touchFocus";
import { useCategoryCatalog } from "./useCategoryCatalog";
import { filtersLocked } from "@/lib/jobs/filterLock";

type Group = "category" | "basic" | "interests" | "company";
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
const GROUPS: Array<[Group, string, string]> = [
  // Owner, 14 Dec: category is the one filter a free reader keeps, so it is the first group on the sheet rather
  // than a row below seven locks. A control the reader can use must not sit under the fold.
  ["category", "Job category \u00b7 free", "Free on every plan"],
  ["basic", "Basic Job Criteria", "Job type / Work model / Location / Level"],
  ["interests", "Areas of Interests", ""],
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
  experience: "",
  excludedTitles: [],
  includedCompanies: [],
  excludedCompanies: [],
  hidden: false,
  sort,
});

/** Phone-only browse filters. Update uses the existing transient Jobs callback, never profile storage. */
export default function PhoneVideoFilters({
  isOpen,
  onClose,
  filters,
  onApply,
  triggerRef,
  isPro = true,
  planUnknown = false,
  onLockedFilterTap,
}: {
  isOpen: boolean;
  onClose: () => void;
  filters: JobFilterValues;
  onApply: (d: JobFilterValues) => void;
  triggerRef?: React.RefObject<HTMLButtonElement | null>;
  /** Owner, 6 Dec: the company filter (single + include list) is paid-only. False shows a lock note. */
  isPro?: boolean;
  /** The plan answer is not known yet: nothing is drawn locked while it is unknown (a lock that unlocks is a wrong claim). */
  planUnknown?: boolean;
  /**
   * Owner, 14 Dec: a guest or Free reader may use the job category and nothing else. Every other field renders as a
   * locked row whose tap calls this, and the page opens the paywall. Absent = nothing locked.
   */
  onLockedFilterTap?: (label: string) => void;
}) {
  const locked = filtersLocked(isPro, planUnknown) && Boolean(onLockedFilterTap);
  // One locked row shape for every field the reader cannot use: same label it would have had, the same lock note the
  // company field already drew, and a tap that lands on the paywall instead of nothing.
  const lockedField = (label: string) => (
    <div className="cm-vf-field" key={label}>
      <div className="cm-vf-label">{label}</div>
      <button
        type="button"
        onClick={() => onLockedFilterTap?.(label)}
        aria-label={`${label}: Pro feature`}
        className="flex w-full items-center gap-2 text-left text-[13px] text-[#94A3B8] cursor-pointer min-h-[44px]"
      >
        <Lock className="w-3.5 h-3.5 shrink-0" />
        <span>Pro</span>
      </button>
    </div>
  );
  const { present, exiting } = useSheetPresence(isOpen);
  // Owner flag (default off): when off the list params are never sent, so their controls are not shown.
  const listsEnabled = savedFeedConstraintsEnforced();
  const [draft, setDraft] = useState<JobFilterValues>(filters);
  // The same category list the desktop drawer reads (owner report, 12 Dec: the two hand-kept lists had drifted, and
  // neither offered Data). Called unconditionally, above the early return, or the hook order changes between renders.
  // Counted under the draft's own filters, so an option with nothing behind it never appears.
  const categoryCatalog = useCategoryCatalog({ countryCode: draft.countryCode, jobType: draft.jobType });
  // Every group starts open (owner, 12 Dec: the lists must not be closed at all). This sheet is what a phone
  // reader without saved preferences gets from the filter button, so it carries the same requirement as
  // PreferencesSheet: nothing behind a tap, and the collapse control still folds a group away.
  const [collapsed, setCollapsed] = useState<ReadonlySet<Group>>(() => new Set<Group>());
  const [picker, setPicker] = useState<Picker | null>(null);
  const [query, setQuery] = useState("");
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
    setCollapsed(new Set<Group>());
    setPicker(null);
    setQuery("");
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
  // Countries from the data (owner, 14 Dec): every country with active jobs, most first. The static list is the
  // fallback while the request is in flight or if it fails.
  const [liveCountries, setLiveCountries] = useState<CountryOptionWithCount[] | null>(null);
  useEffect(() => {
    // These hooks sit above the `!present` return, so the fetch asks for the sheet's own state rather than running
    // against a closed sheet: nothing is requested until the sheet is on screen.
    if (!present) return;
    let cancelled = false;
    fetch("/api/jobs/countries")
      .then((r) => (r.ok ? r.json() : null))
      .then((d) => { if (!cancelled && Array.isArray(d?.countries) && d.countries.length) setLiveCountries(d.countries); })
      .catch(() => {});
    return () => { cancelled = true; };
  }, [present]);
  if (!present) return null;
  const set = <K extends keyof JobFilterValues>(key: K, value: JobFilterValues[K]) =>
    setDraft((d) => ({ ...d, [key]: value }));
  const toggle = (key: "jobType" | "workModel" | "level", value: string) =>
    setDraft((d) => ({
      ...d,
      [key]: split(d[key]).includes(value)
        ? split(d[key])
            .filter((v) => v !== value)
            .join(", ")
        : [...split(d[key]), value].join(", "),
    }));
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
              checked={split(draft[key]).includes(id)}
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
      ? SUPPORTED_COUNTRIES.find((c) => c.code === draft.countryCode)?.name || draft.countryCode
      : key === "category"
        ? categoryCatalog.options.find((c) => c.id === draft.category)?.label || draft.category
        : draft[key];
  // `bare` drops the field's own label: the job-category group already names itself in its header, and two labels
  // for one control on the first group a free reader sees reads as a stutter (owner, 14 Dec).
  const listField = (key: Picker, bare = false) => (
    <div className="cm-vf-field">
      {!bare && <div className="cm-vf-label">{LABELS[key]}</div>}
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
  const chips: Array<{ key: keyof JobFilterValues; value: string; label: string }> = [];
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
    const raw = String(draft[key] || "");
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
      chips.push({ key, value, label });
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
    // No salary control in this sheet any more (the Compensation & Sponsorship group is gone): a salaryMin that
    // came in from the bar is carried through unchanged rather than validated here.
    onApply({ ...draft, hidden: false });
    closeRef.current();
  };
  // A guest sees one honest sentence where the saved-preference controls would be: these are profile settings,
  // not something the product cannot do. It links to sign-in, which is what opens the Preferences sheet.
  const signInLine = (what: string) => (
    <p className="cm-vf-field">
      <span className="cm-vf-label">Saved filters</span>
      <span>
        {`Sign in to set ${what} on your profile. `}
        <a href={`/signup?next=${encodeURIComponent("/jobs")}`} className="underline">Sign in</a>
      </span>
    </p>
  );
  const unavailable = (text: string) => (
    <p className="cm-vf-unavailable">{text} Not available in Jobs filters yet.</p>
  );
  const countryChoices: Array<[string, string]> = liveCountries && liveCountries.length
    ? liveCountries.map((c) => [c.code, c.count ? `${c.name} (${c.count})` : c.name] as [string, string])
    : SUPPORTED_COUNTRIES.map((c) => [c.code, c.name] as [string, string]);
  const pickerOptions =
    picker === "category"
      ? categoryCatalog.options.map((c) => [c.id, c.label] as [string, string])
      : picker === "countryCode"
        ? countryChoices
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
              <button
                className="cm-vf-update"
                type="button"
                onClick={apply}
                // Owner, 14 Dec: for a locked reader the only editable control is the job category, so Update stays
                // disabled until one is picked instead of inviting a tap that cannot change anything.
                disabled={locked && !draft.category}
              >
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
        {/* Load-bearing copy, not decoration (owner, 14 Dec): the locked rows below are seven identical shapes, and
            this sentence is the only thing that says what they are and that a tap opens the plans. Do not tidy it
            away in a later pass over this screen. */}
        {locked && !picker && (
          <p className="cm-vf-locknote">
            Filters are part of Career Monke Pro. Tap any of them to see the plans.
          </p>
        )}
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
                <span key={`${c.key}-${c.value}`}>
                  {c.label}
                  <button
                    type="button"
                    aria-label={`Remove filter ${c.label}`}
                    onClick={() => removeChip(c.key, c.value)}
                  >
                    <X size={10} />
                  </button>
                </span>
              ))}
              {chips.length > 6 && <span>+{chips.length - 6}</span>}
            </div>
            <div className="cm-vf-scroll">
              {GROUPS.map(([id, title, summary]) => (
                <section className="cm-vf-group" key={id}>
                  <h3>
                    <button
                      type="button"
                      aria-expanded={!collapsed.has(id)}
                      aria-controls={`phone-filter-${id}`}
                      onClick={() => {
                        setCollapsed((prev) => {
                          const next = new Set(prev);
                          if (next.has(id)) next.delete(id);
                          else next.add(id);
                          return next;
                        });
                        panel.current?.querySelector(".cm-vf-scroll")?.scrollTo?.({ top: 0 });
                      }}
                    >
                      <span>
                        {title}
                        {collapsed.has(id) && <small>{summary}</small>}
                      </span>
                      <ChevronDown size={15} className={collapsed.has(id) ? "" : "cm-vf-rotated"} />
                    </button>
                  </h3>
                  <div
                    className="cm-vf-expand"
                    id={`phone-filter-${id}`}
                    data-expanded={!collapsed.has(id)}
                    aria-hidden={collapsed.has(id)}
                    ref={(e) => {
                      if (e) e.inert = collapsed.has(id);
                    }}
                  >
                    <div>
                      <div className="cm-vf-group-body">
                        {id === "basic" && (
                          locked ? (
                            <>
                              {lockedField("Job type")}
                              {lockedField("Work model")}
                              {lockedField("Country")}
                              {lockedField("City or specific area")}
                              {lockedField("Experience level")}
                              {lockedField("Date posted")}
                              {listsEnabled && lockedField("Excluded title")}
                            </>
                          ) : (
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
                                      checked={draft.datePosted === v}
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
                          )
                        )}
                        {id === "category" && listField("category", true)}
                        {id === "interests" && <>{signInLine("industry, skills and role type")}</>}
                        {id === "company" && (
                          locked ? (
                            <>
                              {lockedField("Company")}
                              {listsEnabled && lockedField("Include company")}
                              {listsEnabled && lockedField("Exclude company")}
                              {lockedField("Job source")}
                            </>
                          ) : (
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
                            {signInLine("company stage and staffing agencies")}
                          </>
                          )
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
