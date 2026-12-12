"use client";

import React from "react";
import Link from "next/link";
import { FileText, X } from "lucide-react";

/**
 * One inline prompt on the feed for a signed-in user who has no resume on file (owner, 11 Dec).
 *
 * Deliberately not a block and not a modal: /jobs is public, the guest feed is the product, and the
 * gate lives at onboarding. This closes the loop for someone who reached the feed another way
 * (a bookmark, a typed URL, a back button) without putting a resume lookup on the hot path - the
 * server already knows whether it loaded a resume profile for this request and says so.
 */
export default function ResumeNudge({ onDismiss }: { onDismiss?: () => void }) {
  return (
    <div
      data-testid="resume-nudge"
      role="status"
      className="flex items-start gap-3 rounded-2xl border border-[#0082FF]/30 bg-[#E6F2FF]/60 dark:bg-brand-900/20 dark:border-brand-700/40 px-4 py-3 mb-4"
    >
      <FileText className="w-4 h-4 mt-0.5 flex-shrink-0 text-[#0020B0] dark:text-brand-300" aria-hidden="true" />
      <p className="flex-1 text-xs sm:text-sm leading-relaxed text-zinc-700 dark:text-zinc-200">
        Add your resume and these matches will use your real skills and experience instead of your preferences alone.
      </p>
      <Link
        href="/onboarding?mode=edit"
        data-testid="resume-nudge-cta"
        className="flex-shrink-0 rounded-full bg-[#0082FF] px-3 py-1.5 text-xs font-bold text-[#0F172A] hover:bg-[#0039F5] hover:text-white transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0082FF]"
      >
        Add resume
      </Link>
      {onDismiss && (
        <button
          type="button"
          onClick={onDismiss}
          aria-label="Dismiss resume prompt"
          data-testid="resume-nudge-dismiss"
          className="-mr-1 -mt-1 rounded-full p-1.5 text-zinc-500 hover:text-zinc-800 dark:hover:text-zinc-200 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#0082FF]"
        >
          <X className="w-3.5 h-3.5" aria-hidden="true" />
        </button>
      )}
    </div>
  );
}
