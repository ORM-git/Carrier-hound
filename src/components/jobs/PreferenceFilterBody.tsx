"use client";

import React, { useRef, useState } from "react";
import { ChevronDown, Lock, Plus, Search, X } from "lucide-react";

/**
 * One filter body for both surfaces.
 *
 * Owner, 18 Dec: the PC All Filters drawer should look and behave like the phone Preference sheet - tapping the
 * filter control should give the same shape on either device. This module is that shape, in one place: the
 * Preference header with its count and UPDATE, the card list (each card a collapsible `section`), the selected
 * filter strip and the Reset filters footer. The phone sheet keeps its full-screen shell and renders this body.
 * It is an extraction from the phone sheet, not a shared adoption: the PC drawer still renders its own inline
 * sections, so nothing here should be read as the two having one body today.
 *
 * What each surface supplies is its own card content, because the two do not hold the same controls: the PC
 * drawer keeps every control it has today (industry include/exclude, preferred and excluded skills, role type,
 * the years-of-experience control, the experience buckets, the staffing-agency exclusion and the hidden-positions
 * switch), and the phone sheet has no home for several of those. The fields both surfaces do share are the
 * primitives below, so a shared control renders identically on either device.
 */

export type PreferenceCardId = "category" | "basic" | "interests" | "company" | "hidden";

export interface PreferenceCard {
  id: PreferenceCardId;
  title: string;
  /** Shown under the title while the card is minimised. */
  summary: string;
  content: React.ReactNode;
}

export interface PreferenceChip {
  key: string;
  value: string;
  label: string;
}

export interface PreferencePicker {
  /** The picker's own name: it replaces "Preference" in the header while a picker is open. */
  label: string;
  onBack: () => void;
  content: React.ReactNode;
}

interface PreferenceFilterBodyProps {
  cards: PreferenceCard[];
  /** The header's count badge. The phone sheet counts chips; the PC drawer counts filter groups, the same number
   *  its All Filters trigger shows, so the two can never disagree. */
  count: number;
  /** The phone sheet's selected-filter strip, rendered by the body from these chips. */
  chips?: PreferenceChip[];
  onRemoveChip?: (chip: PreferenceChip) => void;
  /** A surface that renders its own strip (the PC drawer's chip row and saved-priorities banner). */
  strip?: React.ReactNode;
  /** The phone sheet's sentence explaining the locked rows. Absent = no sentence. */
  locknote?: React.ReactNode;
  picker?: PreferencePicker | null;
  onUpdate: () => void;
  updateDisabled?: boolean;
  onClose: () => void;
  onReset: () => void;
  /** Prefix for the card/panel ids the collapse control points at. */
  idPrefix: string;
  /** Extra attributes on a card (the PC drawer keeps `data-section` and its accessible name). */
  sectionAttrs?: (id: PreferenceCardId) => Record<string, string>;
}

export default function PreferenceFilterBody({
  cards,
  count,
  chips,
  onRemoveChip,
  strip,
  locknote,
  picker,
  onUpdate,
  updateDisabled = false,
  onClose,
  onReset,
  idPrefix,
  sectionAttrs,
}: PreferenceFilterBodyProps) {
  // Every card starts open (owner, 12 Dec: the lists must not be closed at all) and the header still folds one
  // away. The body is mounted only while its sheet is on screen, so a new open starts with everything expanded.
  const [collapsed, setCollapsed] = useState<ReadonlySet<PreferenceCardId>>(() => new Set<PreferenceCardId>());
  const scrollRef = useRef<HTMLDivElement | null>(null);

  const toggle = (id: PreferenceCardId) => {
    setCollapsed((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
    scrollRef.current?.scrollTo?.({ top: 0 });
  };

  return (
    <>
      <header className="cm-vf-header">
        <h2>
          {picker ? picker.label : "Preference"}
          {!picker && <span aria-label={`${count} selected filters`}>{count}</span>}
        </h2>
        <div>
          {!picker && (
            <button
              className="cm-vf-update"
              type="button"
              onClick={onUpdate}
              // For a locked reader only the category is editable. An empty draft still changes an applied category.
              disabled={updateDisabled}
            >
              Update
            </button>
          )}
          <button
            type="button"
            aria-label={picker ? "Back to filters" : "Close filter settings"}
            onClick={picker ? picker.onBack : onClose}
          >
            <X size={16} />
          </button>
        </div>
      </header>
      {!picker && locknote}
      {picker ? (
        picker.content
      ) : (
        <>
          {chips && (
            <div className="cm-vf-summary">
              {chips.slice(0, 6).map((c) => (
                <span key={`${c.key}-${c.value}`}>
                  {c.label}
                  <button type="button" aria-label={`Remove filter ${c.label}`} onClick={() => onRemoveChip?.(c)}>
                    <X size={10} />
                  </button>
                </span>
              ))}
              {chips.length > 6 && <span>+{chips.length - 6}</span>}
            </div>
          )}
          {strip}
          <div className="cm-vf-scroll" ref={scrollRef}>
            {cards.map((card) => (
              <section className="cm-vf-group" key={card.id} {...(sectionAttrs?.(card.id) ?? {})}>
                <h3>
                  <button
                    type="button"
                    aria-expanded={!collapsed.has(card.id)}
                    aria-controls={`${idPrefix}-${card.id}`}
                    onClick={() => toggle(card.id)}
                  >
                    <span>
                      {card.title}
                      {collapsed.has(card.id) && <small>{card.summary}</small>}
                    </span>
                    <ChevronDown size={15} className={collapsed.has(card.id) ? "" : "cm-vf-rotated"} />
                  </button>
                </h3>
                <div
                  className="cm-vf-expand"
                  id={`${idPrefix}-${card.id}`}
                  data-expanded={!collapsed.has(card.id)}
                  aria-hidden={collapsed.has(card.id)}
                  ref={(e) => {
                    if (e) e.inert = collapsed.has(card.id);
                  }}
                >
                  <div>
                    <div className="cm-vf-group-body">{card.content}</div>
                  </div>
                </div>
              </section>
            ))}
            <button type="button" className="cm-vf-reset" onClick={onReset}>
              Reset filters
            </button>
          </div>
        </>
      )}
    </>
  );
}

/** One locked row for every field the reader cannot use: the label it would have had, a lock, and a tap that opens
 *  the paywall instead of nothing. */
export function PreferenceLockedField({
  label,
  onLockedFilterTap,
}: {
  label: string;
  onLockedFilterTap?: (label: string) => void;
}) {
  return (
    <div className="cm-vf-field">
      {/* Live walk, 18 Dec: the sheet says "Tap any of them to see the plans", and only the small Pro pill was a
          button - the row's own label did nothing. The label and the pill are one control now, so a tap anywhere on
          the row does what the sentence promises. */}
      <button
        type="button"
        onClick={() => onLockedFilterTap?.(label)}
        aria-label={`${label}: Pro feature`}
        className="flex w-full items-center justify-between gap-2 text-left cursor-pointer min-h-[44px]"
      >
        <span className="cm-vf-label">{label}</span>
        <span className="flex items-center gap-2 text-[13px] text-[#94A3B8]">
          <Lock className="w-3.5 h-3.5 shrink-0" />
          <span>Pro</span>
        </span>
      </button>
    </div>
  );
}

/** A multi-select group: one checkbox per option, with the group's own Clear all. */
export function PreferenceChoiceList({
  title,
  options,
  selected,
  onToggle,
  onClear,
}: {
  title: string;
  options: Array<[string, string]>;
  selected: readonly string[];
  onToggle: (id: string) => void;
  onClear: () => void;
}) {
  return (
    <fieldset className="cm-vf-field">
      <legend>
        {title}
        <button type="button" onClick={onClear}>
          Clear all
        </button>
      </legend>
      <div className="cm-vf-options">
        {options.map(([id, label]) => (
          <label key={id}>
            <input type="checkbox" checked={selected.includes(id)} onChange={() => onToggle(id)} />
            {label}
          </label>
        ))}
      </div>
    </fieldset>
  );
}

/** A single-value field shown as a chip with Add/Change, opening the picker. */
export function PreferencePickerField({
  label,
  value,
  hasValue,
  onClear,
  onLaunch,
  triggerKey,
  bare = false,
}: {
  label: string;
  /** The chosen value's display text. May be absent while nothing is chosen - `hasValue` decides that, not this. */
  value?: string;
  /** Whether anything is chosen. Separate from `value`: a country field shows "Worldwide" as its empty label. */
  hasValue: boolean;
  onClear: () => void;
  onLaunch: () => void;
  triggerKey: string;
  /** Drops the field's own label where the card header already names it. */
  bare?: boolean;
}) {
  return (
    <div className="cm-vf-field">
      {!bare && <div className="cm-vf-label">{label}</div>}
      {hasValue && (
        <div className="cm-vf-tags">
          <span className="cm-vf-tag">
            {value}
            <button type="button" aria-label={`Remove ${label}`} onClick={onClear}>
              <X size={12} />
            </button>
          </span>
        </div>
      )}
      <button className="cm-vf-add" type="button" data-picker-trigger={triggerKey} onClick={onLaunch}>
        <Plus size={13} />
        {hasValue ? "Change" : "Add"}
      </button>
    </div>
  );
}

/** A free-text list saved as chips: type a value, Add, remove with the chip's x. */
export function PreferenceTextList({
  label,
  values,
  onAdd,
  onRemove,
}: {
  label: string;
  values: readonly string[];
  onAdd: (raw: string) => void;
  onRemove: (value: string) => void;
}) {
  return (
    <div className="cm-vf-field">
      <div className="cm-vf-label">{label}</div>
      {values.length > 0 && (
        <div className="cm-vf-tags">
          {values.map((v) => (
            <span className="cm-vf-tag" key={v}>
              {v}
              <button type="button" aria-label={`Remove ${label} ${v}`} onClick={() => onRemove(v)}>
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
          onAdd(input.value);
          input.value = "";
        }}
      >
        <input name="value" aria-label={`Add ${label}`} maxLength={100} />
        <button type="submit">
          <Plus size={13} />
          Add
        </button>
      </form>
    </div>
  );
}

/** The picker's own screen: a search box over a list, or a free-text value where no list exists. */
export function PreferencePickerPanel({
  value,
  options,
  query,
  onQuery,
  onPick,
  freeText,
}: {
  value: string;
  options?: Array<[string, string]>;
  query: string;
  onQuery: (q: string) => void;
  onPick: (id: string) => void;
  freeText?: { hint: string; use: string };
}) {
  const q = query.trim().toLowerCase();
  return (
    <div className="cm-vf-picker">
      <label className="cm-vf-search">
        <Search size={15} />
        <input
          type="search"
          aria-label="Search options"
          placeholder="Search"
          value={query}
          onChange={(e) => onQuery(e.target.value)}
        />
      </label>
      <div className="cm-vf-picker-scroll">
        {options ? (
          <div className="cm-vf-picker-options">
            {options
              .filter(([, label]) => label.toLowerCase().includes(q))
              .map(([id, label]) => (
                <button key={id || "all"} type="button" aria-pressed={value === id} onClick={() => onPick(id)}>
                  {label}
                  {value === id && <span aria-hidden="true">✓</span>}
                </button>
              ))}
          </div>
        ) : (
          <div className="cm-vf-free-add">
            <p>{freeText?.hint}</p>
            <button type="button" disabled={!query.trim()} onClick={() => onPick(query.trim())}>
              Use {query.trim() || "selection"}
            </button>
          </div>
        )}
      </div>
    </div>
  );
}
