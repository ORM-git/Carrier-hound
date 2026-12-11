"use client";
import React from "react";

interface Props {
  /** Saved values shown as pre-selected on the controls (empty when there are none). */
  summary?: string;
  /** The saved filters with no control of their own that are narrowing this feed, as one sentence ("" when none). */
  narrowing?: string;
  onEdit: () => void;
  /** Where it is shown, for the test id only. */
  where: "bar" | "drawer" | "phone";
}

/**
 * Persistent (not hover-only) statement of what saved onboarding choices do. The dashed controls rank and are shown
 * selected; the saved filters with no control of their own are named here, because they narrow the feed and the reader
 * cannot otherwise see or turn them off. Nothing here is applied, counted or copied into a draft from this row.
 */
export default function SavedPrioritiesNote({ summary, narrowing, onEdit, where }: Props) {
  return (
    <div data-testid={`saved-priorities-note-${where}`} className="flex items-start justify-between gap-3 rounded-lg border border-dashed border-[#BFDBFE] bg-[#EFF6FF] px-3 py-2 text-[13px] text-[#1E40AF]">
      <div className="min-w-0 space-y-1">
        {summary ? (
          <p>
            <span className="font-semibold">Saved priorities rank your feed first: {summary}.</span>{" "}
            Other relevant jobs still show. Dashed filters are display only; clearing one does not change your saved priorities.
          </p>
        ) : null}
        {narrowing ? <p data-testid={`saved-narrowing-${where}`}>{narrowing}.</p> : null}
      </div>
      <button type="button" onClick={onEdit} className="shrink-0 font-bold text-[#2563EB] underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#2563EB]">
        Edit saved priorities
      </button>
    </div>
  );
}
