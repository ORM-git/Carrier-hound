"use client";
import React from "react";

interface Props {
  summary: string;
  onEdit: () => void;
  /** Where it is shown, for the test id only. */
  where: "bar" | "drawer";
}

/**
 * Persistent (not hover-only) statement of what saved onboarding choices do: they narrow the Recommended feed,
 * because the pool reads them when a control has no explicit value. They are not copied into a draft and not
 * applied from here; removing one on the bar stops using it for this search without changing what is saved.
 */
export default function SavedPrioritiesNote({ summary, onEdit, where }: Props) {
  return (
    <div data-testid={`saved-priorities-note-${where}`} className="flex items-start justify-between gap-3 rounded-lg border border-dashed border-[#BFDBFE] bg-[#EFF6FF] px-3 py-2 text-[13px] text-[#1E40AF]">
      <p className="min-w-0">
        <span className="font-semibold">Saved priorities narrow your feed: {summary}.</span>{" "}
        They show as selected in the filters. Remove a dashed one to stop using it for this search; your saved priorities stay as they are.
      </p>
      <button type="button" onClick={onEdit} className="shrink-0 font-bold text-[#2563EB] underline-offset-2 hover:underline focus-visible:outline focus-visible:outline-2 focus-visible:outline-[#2563EB]">
        Edit saved priorities
      </button>
    </div>
  );
}
