"use client";
import React from "react";
import { salaryFloorLabel } from "@/lib/jobs/filterValueLabels";

/**
 * Minimum annual salary, one control for every surface that sets it (the filter bar popover and All Filters).
 *
 * The owner asked for the same control in both places, and the two had already drifted: All Filters carried no salary
 * control at all, only a chip you could remove. This is the single implementation both now render, so the slider, the
 * "Open to all" switch and the wording of what the filter does cannot disagree between them.
 *
 * What the filter does, and therefore what the note says (see lib/salary/minFilter.ts, measured on production):
 * - A job with no stated salary is unknown, not too low. It stays in the feed and reads "Not disclosed" for Pro.
 * - A job whose salary period was only inferred is left out: its number cannot be compared with a yearly floor.
 * - The floor is USD per year, whatever the row's own currency.
 */
export const SALARY_FLOOR_MAX = 250000;
export const SALARY_FLOOR_STEP = 10000;
/** What the switch turns on when it is switched off: a real floor, not a placeholder the reader has to hunt for. */
export const SALARY_FLOOR_DEFAULT = 50000;

/** The stored floor as the one label the rest of the app already uses, or "Any salary" when there is none. */
const floorLabel = (value: number): string => salaryFloorLabel(value) || "Any salary";

export interface MinimumSalaryControlProps {
  /** Stored filter value: a number or numeric string of USD per year; empty/absent means no floor. */
  value?: string | number | null;
  /** Called with the new stored value: "" when the reader opens it to all, otherwise a positive number string. */
  onChange: (next: string) => void;
  /** Rendered above the slider when the host needs its own heading (All Filters uses the drawer's field label). */
  hideHeading?: boolean;
  className?: string;
}

export default function MinimumSalaryControl({ value, onChange, hideHeading = false, className = "" }: MinimumSalaryControlProps) {
  const numeric = Number(value);
  const current = Number.isFinite(numeric) && numeric > 0 ? numeric : 0;
  const openToAll = current === 0;

  return (
    <div className={`space-y-3 ${className}`} data-testid="minimum-salary-control">
      {!hideHeading && <span className="text-[13px] font-semibold text-[#0B1437] block">Minimum annual salary</span>}
      <div className="flex items-center justify-between">
        <span className="text-[13px] text-[#0F172A]" data-testid="minimum-salary-value">
          {floorLabel(current)}
        </span>
        <div className="inline-flex items-center gap-2 text-[13px] text-[#0F172A]">
          <span>Open to all</span>
          <button
            type="button"
            role="switch"
            aria-checked={openToAll}
            aria-label="Open to all salaries"
            onClick={() => onChange(openToAll ? String(SALARY_FLOOR_DEFAULT) : "")}
            className={`w-10 h-[22px] rounded-full transition-colors relative cursor-pointer ${openToAll ? "bg-[#1C41BA]" : "bg-[#C5CCDA]"}`}
          >
            <span className={`block w-[18px] h-[18px] rounded-full bg-white shadow-xs transition-transform ${openToAll ? "translate-x-[20px]" : "translate-x-[2px]"}`} />
          </button>
        </div>
      </div>
      <input
        type="range"
        min={0}
        max={SALARY_FLOOR_MAX}
        step={SALARY_FLOOR_STEP}
        value={current}
        aria-label="Minimum annual salary"
        aria-valuetext={openToAll ? "Any salary" : `${floorLabel(current)} or more per year`}
        onChange={(e) => {
          const v = Number(e.target.value);
          onChange(v > 0 ? String(v) : "");
        }}
        className="w-full accent-[#1C41BA] cursor-pointer"
      />
      <div className="flex justify-between text-[11px] text-[#8A94AE]" aria-hidden="true">
        <span>Any</span>
        <span>${SALARY_FLOOR_MAX / 1000}k+</span>
      </div>
      <p className="text-[11px] leading-snug text-[#8A94AE] italic">
        Hides jobs known to pay below this floor. Jobs with no stated salary stay in and read &quot;Not disclosed&quot; for Pro. A salary whose
        period was only guessed is left out, because it cannot be compared with a yearly floor.
      </p>
    </div>
  );
}
