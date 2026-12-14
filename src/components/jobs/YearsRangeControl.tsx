"use client";
import React from "react";
import { REQUIRED_YEARS_SLIDER_TOP, normalizeRequiredYearsRange, type RequiredYearsRange } from "@/lib/jobs/requiredYears";

const TOP = REQUIRED_YEARS_SLIDER_TOP;
const fmt = (n: number) => String(Math.round(n * 10) / 10);

/** Stored range to slider positions (0..TOP). Display only: stored values are never rewritten from these. */
export function handlesFromRange(range: RequiredYearsRange | null | undefined): [number, number] {
  const r = normalizeRequiredYearsRange(range);
  const lo = r.min === null ? 0 : Math.min(TOP, Math.round(r.min));
  const hi = r.max === null ? TOP : Math.min(TOP, Math.max(0, Math.round(r.max)));
  return [lo, Math.max(lo, hi)];
}

/** True when a saved bound cannot sit on an integer slider position (decimals or values above the slider top). */
export function isCustomRange(range: RequiredYearsRange | null | undefined): boolean {
  const r = normalizeRequiredYearsRange(range);
  const off = (v: number | null) => v !== null && (!Number.isInteger(v) || v > TOP);
  return off(r.min) || off(r.max);
}

/** Label for the EXACT stored range. */
export function describeRange(range: RequiredYearsRange | null | undefined): string {
  const r = normalizeRequiredYearsRange(range);
  const lo = r.min ?? 0;
  if (lo <= 0 && r.max === null) return "Any";
  if (r.max === null) return `${fmt(lo)}+ years`;
  if (r.min === null || r.min === 0) return `0 to ${fmt(r.max)} years`;
  return r.min === r.max ? `${fmt(r.max)} years` : `${fmt(r.min)} to ${fmt(r.max)} years`;
}

// One track, two overlaid range inputs: the thumbs alone take pointer events, so each handle drags
// independently on touch and mouse. The inputs keep their own ids/labels for assistive tech and tests.
const TRACK_INPUT =
  "pointer-events-none absolute inset-x-0 top-1/2 h-11 w-full -translate-y-1/2 appearance-none bg-transparent " +
  "[&::-webkit-slider-thumb]:pointer-events-auto [&::-webkit-slider-thumb]:h-[26px] [&::-webkit-slider-thumb]:w-[26px] [&::-webkit-slider-thumb]:appearance-none [&::-webkit-slider-thumb]:rounded-full [&::-webkit-slider-thumb]:border-[2.5px] [&::-webkit-slider-thumb]:border-[#0B1437] [&::-webkit-slider-thumb]:bg-[radial-gradient(circle,#0B1437_0_3.5px,#fff_4px)] [&::-webkit-slider-thumb]:shadow-md " +
  "[&::-moz-range-thumb]:pointer-events-auto [&::-moz-range-thumb]:h-[21px] [&::-moz-range-thumb]:w-[21px] [&::-moz-range-thumb]:rounded-full [&::-moz-range-thumb]:border-[2.5px] [&::-moz-range-thumb]:border-[#0B1437] [&::-moz-range-thumb]:bg-[radial-gradient(circle,#0B1437_0_3.5px,#fff_4px)] " +
  "[&::-moz-range-track]:bg-transparent";

/**
 * Two-handle years range on ONE track, 0 to TOP+ (top = no upper bound). Presentational: the parent owns
 * persistence and must only render this once the saved fields exist.
 * Only the handle the user moves changes its bound. The other bound keeps its exact saved value, including
 * decimals and values beyond the slider. onChange gets the stored range, or null for 0..top.
 */
export default function YearsRangeControl({
  value,
  onChange,
  disabled = false,
  action,
  idPrefix = "pref-years",
}: {
  value: RequiredYearsRange | null | undefined;
  onChange: (next: RequiredYearsRange | null) => void;
  disabled?: boolean;
  action?: React.ReactNode;
  /** Two surfaces can render this control; the input ids must not collide (All Filters uses af-years). */
  idPrefix?: string;
}) {
  const r = normalizeRequiredYearsRange(value);
  const [lo, hi] = handlesFromRange(r);
  const custom = isCustomRange(r);
  const emit = (min: number | null, max: number | null) => onChange((min === null || min === 0) && max === null ? null : { min, max });
  // Handles at the same spot: the later (max) input covers the min thumb. Max stays on top only while it can
  // still move up; with both at the top end the min input rises instead, so the pair can always be split.
  const minOnTop = lo >= hi && hi >= TOP;
  return (
    <fieldset disabled={disabled}>
      <div className="flex items-center justify-between gap-2">
        <legend className="min-w-0 flex-1 text-[13px] font-bold text-[#0F172A]">{`Required Experience 0-${TOP} Years`}</legend>
        {action}
      </div>
      <div className="text-[12px] font-semibold text-[#334155]" data-testid="years-summary">{describeRange(r)}</div>
      <div className="relative mt-1 h-11">
        <div className="absolute inset-x-2 top-1/2 h-2 -translate-y-1/2 rounded-full bg-[#E3E7EF]" aria-hidden="true" />
        <div
          className="absolute top-1/2 h-2 -translate-y-1/2 rounded-full bg-[#1C41BA]"
          style={{ left: `calc(0.5rem + (100% - 1rem) * ${lo / TOP})`, right: `calc(0.5rem + (100% - 1rem) * ${(TOP - hi) / TOP})` }}
          aria-hidden="true"
        />
        <input
          id={`${idPrefix}-min`}
          aria-label="Minimum years of experience"
          type="range"
          min={0}
          max={TOP}
          step={1}
          value={lo}
          className={minOnTop ? `${TRACK_INPUT} z-10` : TRACK_INPUT}
          onChange={(e) => {
            // The dragged minimum cannot pass the untouched maximum.
            const cap = r.max === null ? TOP : Math.floor(r.max);
            emit(Math.min(Number(e.target.value), cap), r.max);
          }}
        />
        <input
          id={`${idPrefix}-max`}
          aria-label="Maximum years of experience"
          type="range"
          min={0}
          max={TOP}
          step={1}
          value={hi}
          aria-valuetext={r.max === null ? `${TOP}+ years, no upper limit` : undefined}
          className={TRACK_INPUT}
          onChange={(e) => {
            const v = Number(e.target.value);
            const floor = r.min === null ? 0 : Math.ceil(r.min);
            emit(r.min, v >= TOP ? null : Math.max(v, floor));
          }}
        />
      </div>
      <div className="flex justify-between px-2 text-[11px] text-[#64748B]" aria-hidden="true"><span>0</span><span>{TOP}+</span></div>
      {custom && (
        <p className="mt-1 text-[12px] text-[#64748B]">Saved range is shown exactly. Moving a slider changes only that bound; use Clear to start over.</p>
      )}
    </fieldset>
  );
}
