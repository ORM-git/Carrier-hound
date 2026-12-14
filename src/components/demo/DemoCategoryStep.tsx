"use client";

/**
 * Demo step 1: the category, and nothing else.
 *
 * Owner, 14 Dec: "demo ka pehle step unko category select ka option, not pills, only category" - a plain list of
 * categories, so the feed they are about to tour is about something they picked. No pills, no other filters, and the
 * rest of the filter bar is not rendered at all on this step (demoFiltersHidden).
 *
 * The list is the feed's own catalog (GET /api/jobs/categories), so a category exists here only when the data has
 * jobs behind it and carries the data's own label. It reads with the admin client, so a guest gets the same list.
 */

import React from "react";
import { useCategoryCatalog } from "@/components/jobs/useCategoryCatalog";

export default function DemoCategoryStep({ onPick, notice }: { onPick: (category: string) => void; notice?: string }) {
  const { options, loading, degraded } = useCategoryCatalog({});

  return (
    <div
      className="fixed inset-0 z-[60] flex flex-col bg-white"
      role="dialog"
      aria-modal="true"
      aria-labelledby="demo-category-title"
      data-testid="demo-category-step"
    >
      <div className="mx-auto flex w-full max-w-xl flex-1 flex-col overflow-y-auto px-5 py-8 sm:py-12">
        <h1 id="demo-category-title" className="text-[22px] font-bold tracking-tight text-[#0F172A] sm:text-[26px]">
          Choose a category
        </h1>
        <p className="mt-1.5 text-[14px] leading-6 text-[#475569]">
          The jobs you see next all come from the category you pick.
        </p>

        {notice ? (
          <p
            data-testid="demo-category-notice"
            role="status"
            className="mt-4 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-3 text-[13px] leading-5 text-[#7C2D12]"
          >
            {notice}
          </p>
        ) : null}

        <div className="mt-6 flex flex-col gap-2" data-testid="demo-category-list">
          {loading &&
            !options.length &&
            [0, 1, 2, 3, 4].map((row) => (
              <div key={row} className="h-[58px] animate-pulse rounded-xl border border-[#E2E8F0] bg-[#F8FAFC]" />
            ))}

          {!loading && degraded && (
            <div className="rounded-xl border border-[#E2E8F0] bg-[#F8FAFC] p-4" data-testid="demo-category-degraded">
              <p className="text-[14px] font-semibold text-[#0F172A]">We could not load the categories just now.</p>
              <button
                type="button"
                onClick={() => {
                  if (typeof window !== "undefined") window.location.reload();
                }}
                className="mt-3 inline-flex min-h-[44px] items-center justify-center rounded-full bg-[#1C41BA] px-5 text-[14px] font-semibold text-white"
              >
                Try again
              </button>
            </div>
          )}

          {options.map((option) => (
            <button
              key={option.id}
              type="button"
              onClick={() => onPick(option.id)}
              data-testid="demo-category-option"
              data-category={option.id}
              className="flex h-[58px] w-full items-center justify-between gap-3 rounded-xl border border-[#E2E8F0] bg-white px-4 text-left transition-colors hover:border-[#1C41BA] hover:bg-[#F8FAFC] focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-[#1C41BA]"
            >
              {/* One line per row, whatever the label: a wrapped row breaks the list's rhythm (card lane render, 14
                  Dec: three labels wrapped at 390 and those rows stood 71px against 58px). The count keeps its room. */}
              <span className="min-w-0 flex-1 truncate text-[15px] font-semibold text-[#0F172A]">{option.label}</span>
              <span className="shrink-0 whitespace-nowrap text-[13px] text-[#64748B]">
                {option.count.toLocaleString("en-US")} {option.count === 1 ? "job" : "jobs"}
              </span>
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
