"use client";
import React, { useEffect, useRef, useState } from "react";
import { X, Search, Lock } from "lucide-react";
import { SUPPORTED_COUNTRIES } from "@/lib/countries";
import type { CountryOptionWithCount } from "@/lib/jobs/countryCatalog";
import { CANONICAL_EXPERIENCE_LEVELS, EXPERIENCE_LEVEL_LABELS } from "@/lib/jobs/experienceLevels";
import {
  DATE_POSTED_FILTER_LABELS,
  JOB_TYPE_FILTER_LABELS,
  SOURCE_TYPE_FILTER_LABELS,
  WORK_MODEL_FILTER_LABELS,
  filterValueLabel,
  salaryFloorBands,
  salaryFloorLabel,
} from "@/lib/jobs/filterValueLabels";
import { resolveFloorCurrency } from "@/lib/salary/floorCurrency";
import { normalizeTextList, savedFeedConstraintsEnforced } from "@/lib/preferences/feedConstraints";
import type { JobFilterValues } from "./JobFilterBar";
import { useSheetPresence } from "./hooks/useSheetPresence";
import "./phone-video-filters.css";
import { focusSearchUnlessTouch } from "@/lib/ui/touchFocus";
import { useCategoryCatalog } from "./useCategoryCatalog";
import { filtersLocked } from "@/lib/jobs/filterLock";
import PreferenceFilterBody, {
  PreferenceChoiceList,
  PreferenceLockedField,
  PreferencePickerField,
  PreferenceTextList,
  type PreferenceCard,
  type PreferenceChip,
} from "./PreferenceFilterBody";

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
  clearedAll: true,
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
  signInHref = `/signup?next=${encodeURIComponent("/jobs")}`,
  signedIn = false,
  salaryCurrency = null,
  savedDateWindow = "",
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
  /**
   * Where the guest's sign-in link goes. A guest on the demo is handed the funnel's own entry - the account first,
   * then the category chooser, then the demo (row 157) - so the surface that knows the reader is in the demo passes it
   * in. Anywhere else this stays the feed, which is where a guest who signs in from a filter expects to land.
   */
  signInHref?: string;
  /**
   * Whether the reader has an account. These two groups are saved preferences, and the sentence told everyone to sign
   * in - including a reader who was already signed in (main, 20 Dec 2026: "he will see that on his own phone"). A
   * signed-in reader is told where the settings live instead; the guest sentence keeps the destination `signInHref`
   * carries, which the demo funnel sets.
   */
  signedIn?: boolean;
  /**
   * The currency the reader's salary floor is expressed in, the same prop and the same source the tablet sheet takes
   * (main, 28 Dec 2026: the phone sheet offered no floor at all, so a phone reader could not set one and the merged
   * ladder fix never reached the surface the complaint came from). Falls back to the selected country's default, then
   * USD - the same resolution the tablet sheet uses, so the two sheets cannot label one floor two ways.
   */
  salaryCurrency?: string | null;
  /**
   * The date window the REQUEST applies when the session has none - the reader's saved one (main, 28 Dec 2026, the
   * same fix as the desktop bar's row 205). This sheet's draft is the session's own value, so a saved "Past 3 days"
   * left the Date posted group reading "Any time" over a filtered list. Shown as the selected option only: not
   * written into the draft, so it is not counted, not sent, and Update cannot turn it into a session filter.
   */
  savedDateWindow?: string;
}) {
  const locked = filtersLocked(isPro, planUnknown) && Boolean(onLockedFilterTap);
  // One locked row shape for every field the reader cannot use: same label it would have had, the same lock note the
  // company field already drew, and a tap that lands on the paywall instead of nothing.
  const lockedField = (label: string) => <PreferenceLockedField label={label} onLockedFilterTap={onLockedFilterTap} />;
  const { present, exiting } = useSheetPresence(isOpen);
  // Owner flag (default off): when off the list params are never sent, so their controls are not shown.
  const listsEnabled = savedFeedConstraintsEnforced();
  const [draft, setDraft] = useState<JobFilterValues>(filters);
  // The same category list the desktop drawer reads (owner report, 12 Dec: the two hand-kept lists had drifted, and
  // neither offered Data). Called unconditionally, above the early return, or the hook order changes between renders.
  // Counted under the draft's own filters, so an option with nothing behind it never appears.
  const categoryCatalog = useCategoryCatalog({ countryCode: draft.countryCode, jobType: draft.jobType });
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
    });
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
    <PreferenceChoiceList
      title={title}
      options={options}
      selected={split(draft[key])}
      onToggle={(value) => toggle(key, value)}
      onClear={() => set(key, "")}
    />
  );
  const picked = (key: Picker) =>
    key === "countryCode"
      ? SUPPORTED_COUNTRIES.find((c) => c.code === draft.countryCode)?.name || draft.countryCode
      : key === "category"
        ? categoryCatalog.options.find((c) => c.id === draft.category)?.label || draft.category
        : draft[key];
  // The floor's currency, resolved the same way the tablet sheet resolves it, from the draft's country so a reader who
  // switches country in this sheet sees that country's bands.
  const floorCurrency = resolveFloorCurrency({ saved: salaryCurrency, countryCode: draft.countryCode }) ?? "USD";
  // `bare` drops the field's own label: the job-category group already names itself in its header, and two labels
  // for one control on the first group a free reader sees reads as a stutter (owner, 14 Dec).
  const listField = (key: Picker, bare = false) => (
    <PreferencePickerField
      label={LABELS[key]}
      value={picked(key)}
      hasValue={Boolean(draft[key])}
      onClear={() => set(key, "")}
      onLaunch={() => launch(key)}
      triggerKey={key}
      bare={bare}
    />
  );
  const textList = (key: ListKey) => (
    <PreferenceTextList
      label={LIST_LABELS[key]}
      values={draft[key] ?? []}
      onAdd={(raw) => set(key, normalizeTextList([...(draft[key] ?? []), raw]))}
      onRemove={(value) => set(key, (draft[key] ?? []).filter((x) => x !== value))}
    />
  );
  const chips: Array<PreferenceChip & { key: keyof JobFilterValues }> = [];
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
                        ? salaryFloorLabel(value, floorCurrency).replace("/year", "") || value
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
    onApply({ ...draft });
    closeRef.current();
  };
  // A guest sees one honest sentence where the saved-preference controls would be: these are profile settings,
  // not something the product cannot do. It links to sign-in, which is what opens the Preferences sheet.
  const signInLine = (what: string) => (
    <p className="cm-vf-field">
      <span className="cm-vf-label">Saved filters</span>
      {signedIn ? (
        <span>
          {`Set ${what} on your profile. `}
          <a href="/profile" className="underline">Profile</a>
        </span>
      ) : (
        <span>
          {`Sign in to set ${what} on your profile. `}
          <a href={signInHref} className="underline">Sign in</a>
        </span>
      )}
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
  // The four cards, in the sheet's order. Same content, same order, same ids as before the body was extracted:
  // the job category first because it is the one filter a free reader keeps (owner, 14 Dec).
  const cards: PreferenceCard[] = [
    {
      id: "category",
      title: "Job category \u00b7 free",
      summary: "Free on every plan",
      content: listField("category", true),
    },
    {
      id: "basic",
      title: "Basic Job Criteria",
      summary: "Job type / Work model / Location / Level",
      content: locked ? (
        <>
          {lockedField("Job type")}
          {lockedField("Work model")}
          {lockedField("Country")}
          {lockedField("City or specific area")}
          {lockedField("Experience level")}
          {lockedField("Date posted")}
          {lockedField("Minimum Base Salary")}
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
              <button type="button" onClick={() => set("datePosted", "all")}>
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
                    checked={(draft.datePosted || savedDateWindow) === v}
                    onChange={() => set("datePosted", v)}
                  />
                  {label}
                </label>
              ))}
            </div>
          </fieldset>
          {/* Minimum base salary (main, 28 Dec 2026): the same bands, the same stored value and the same resolution
              the tablet sheet uses - `salaryFloorBands(floorCurrency)` writes `salaryMin`, which is the field the
              request already carries, and the page sends its currency. No new vocabulary and no new control shape:
              a radio group with the sheet's own fieldset/legend/Clear all, like Date posted above. */}
          <fieldset className="cm-vf-field">
            <legend>
              Minimum Base Salary
              <button type="button" onClick={() => set("salaryMin", "")}>
                Clear all
              </button>
            </legend>
            <div className="cm-vf-options">
              {salaryFloorBands(floorCurrency).map((band) => (
                <label key={band.val}>
                  <input
                    type="radio"
                    name="phone-filter-salary"
                    checked={(draft.salaryMin || "") === band.val}
                    onChange={() => set("salaryMin", band.val)}
                  />
                  {band.label}
                </label>
              ))}
            </div>
            {/* The same sentence the tablet sheet and the desktop popover carry (owner, 30 Dec 2026: "Han usko line
                kardo"). It has to be here as well, and this is the reason: /jobs renders THIS sheet on a phone -
                page.tsx mounts PhoneVideoFilters when mobileFiltersOpen && isPhone - so a line added only to
                MobileFilterSheet is a line a phone reader never sees. Verified on the live build at 390 before this
                was added: the bands ended at Clear all and went straight to Excluded title. */}
            <p className="cm-vf-note">Approximate: some listings quote hourly or monthly pay.</p>
          </fieldset>
          {listsEnabled && textList("excludedTitles")}
          {unavailable(
            `Multiple job functions, required years of experience, Director / Executive level and search radius${listsEnabled ? "" : ", and excluded titles (off until enabled by the owner)"}.`
          )}
        </>
      ),
    },
    {
      id: "interests",
      title: "Areas of Interests",
      summary: "",
      content: signInLine("industry, skills and role type"),
    },
    {
      id: "company",
      title: "Company Insights",
      summary: "Company search / Job source",
      content: locked ? (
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
      ),
    },
  ];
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
        <PreferenceFilterBody
          idPrefix="phone-filter"
          cards={cards}
          count={chips.length}
          chips={chips}
          onRemoveChip={(chip) => removeChip(chip.key as keyof JobFilterValues, chip.value)}
          // Load-bearing copy, not decoration (owner, 14 Dec): the locked rows below are seven identical shapes, and
          // this sentence is the only thing that says what they are and that a tap opens the plans. Do not tidy it
          // away in a later pass over this screen.
          locknote={
            locked ? (
              <p className="cm-vf-locknote">
                Filters are part of Career Monke Pro. Tap any of them to see the plans.
              </p>
            ) : null
          }
          picker={
            picker
              ? {
                  label: LABELS[picker],
                  onBack: closePicker,
                  content: (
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
                            {/* Row 90: choosing a city wrote the draft at once, and then the only forward-labelled
                                control went disabled (it read the query, which choosing clears) while the way back
                                was the header X labelled "Back to filters" - a cancel that was really the confirm.
                                The button now confirms what is actually chosen (the typed text, else the value
                                already on the field) and returns to the filters with it applied; the X stays a
                                back and cancels nothing, because the draft is only read by UPDATE. */}
                            <button
                              type="button"
                              disabled={!query.trim() && !(draft[picker] || "").trim()}
                              onClick={() => {
                                if (query.trim()) set(picker, query.trim());
                                setQuery("");
                                closePicker();
                              }}
                            >
                              Use {query.trim() || (draft[picker] || "").trim() || "selection"}
                            </button>
                          </div>
                        )}
                      </div>
                    </div>
                  ),
                }
              : null
          }
          onUpdate={apply}
          // For a locked reader only the category is editable. An empty draft still changes an applied category.
          updateDisabled={locked && draft.category === filters.category}
          onClose={onClose}
          onReset={() => setDraft(reset(filters.sort))}
        />
      </div>
    </div>
  );
}
