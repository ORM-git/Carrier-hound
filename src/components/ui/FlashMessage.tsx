"use client";

import React, { useEffect, useState } from "react";
import { consumeFlashMessage } from "@/lib/ui/flashMessage";

/**
 * Shows the sentence a previous page queued before replacing the document (see lib/ui/flashMessage).
 *
 * It lives in the root layout rather than on any one page, so whichever page the reader lands on shows it: the exits
 * that queue it go to "/", but nothing here depends on that. Read once, cleared on read, so a refresh does not repeat
 * it, and it disappears on its own so it cannot become furniture.
 */
export default function FlashMessage() {
  const [text, setText] = useState<string | null>(null);

  useEffect(() => {
    const queued = consumeFlashMessage();
    if (!queued) return;
    setText(queued);
    const timer = setTimeout(() => setText(null), 12_000);
    return () => clearTimeout(timer);
  }, []);

  if (!text) return null;

  return (
    <div
      role="status"
      aria-live="polite"
      data-testid="cm-flash-message"
      className="fixed inset-x-0 bottom-4 z-[9500] mx-auto w-[min(92vw,32rem)] rounded-xl border border-slate-200 bg-white px-4 py-3 text-sm text-slate-800 shadow-lg dark:border-slate-700 dark:bg-slate-900 dark:text-slate-100"
    >
      <div className="flex items-start gap-3">
        <p className="flex-1">{text}</p>
        <button
          type="button"
          onClick={() => setText(null)}
          aria-label="Dismiss message"
          className="shrink-0 rounded-md px-2 py-1 text-xs font-semibold text-slate-500 hover:bg-slate-100 hover:text-slate-800 dark:text-slate-400 dark:hover:bg-slate-800"
        >
          Dismiss
        </button>
      </div>
    </div>
  );
}
