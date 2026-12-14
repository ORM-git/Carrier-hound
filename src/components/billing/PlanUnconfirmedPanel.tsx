"use client";

// The billing read did not answer, so the plan is unknown. This is the honest page for that state: it says
// the plan could not be confirmed, offers the retry that resolves it, and paints no plan furniture at all -
// no upgrade CTA, no prices, no lock, and no spinner that never stops. Parent, 14 Dec: unknown is silent.
import React, { useEffect, useState } from "react";

export default function PlanUnconfirmedPanel({
  onRetry,
  testId,
  what = "your plan",
}: {
  onRetry: () => void;
  testId: string;
  what?: string;
}) {
  // A retry is in flight until the page's own load finishes and replaces this panel.
  const [retrying, setRetrying] = useState(false);

  useEffect(() => {
    if (!retrying) return;
    const t = setTimeout(() => setRetrying(false), 15000);
    return () => clearTimeout(t);
  }, [retrying]);

  return (
    <div className="flex-1 flex items-center justify-center min-h-[60vh] p-6" data-testid={testId}>
      <div className="text-center space-y-3" role="alert">
        <p className="text-sm font-semibold text-slate-700">We couldn&apos;t confirm {what}.</p>
        <p className="text-xs text-slate-500">
          Nothing has changed on your account. Try again to load it.
        </p>
        <button
          type="button"
          onClick={() => {
            setRetrying(true);
            onRetry();
          }}
          disabled={retrying}
          data-testid={`${testId}-button`}
          className="px-4 py-2 rounded-full text-xs font-bold text-white bg-blue-600 hover:bg-blue-700 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-blue-600 focus-visible:ring-offset-2"
        >
          {retrying ? "Trying again..." : "Try again"}
        </button>
      </div>
    </div>
  );
}
