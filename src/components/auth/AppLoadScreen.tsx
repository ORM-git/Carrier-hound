"use client";

import React from "react";
import BrandIcon from "@/components/BrandIcon";
import { Loader2 } from "lucide-react";

export interface AppLoadScreenProps {
  /** What is happening, in the reader's words. Also the screen's accessible name. */
  label: string;
  /** One short line under the label. Optional: the label alone is enough for a fast transition. */
  detail?: string;
  testId?: string;
}

/**
 * The full-screen load screen a reader sees after signing in, while the app works out where they go next
 * (owner, 14 Dec, verbatim: "After signin - load screen").
 *
 * It is deliberately one component: /login, /auth/callback and /onboarding all hand off to each other in a chain,
 * and three differently drawn loaders made that chain look like three different sites. Full screen, brand mark,
 * one line of copy, no layout shift when the destination paints.
 */
export default function AppLoadScreen({ label, detail, testId = "app-load-screen" }: AppLoadScreenProps) {
  return (
    <div
      data-testid={testId}
      role="status"
      aria-live="polite"
      aria-label={label}
      className="min-h-screen w-full bg-white dark:bg-zinc-950 flex flex-col items-center justify-center gap-4 px-6 text-center"
    >
      <BrandIcon variant="full" height={44} className="h-11 w-auto" priority />
      <Loader2 className="w-6 h-6 animate-spin text-[#2563EB]" aria-hidden="true" />
      <div className="space-y-1.5">
        <p className="text-[15px] font-bold text-[#0F172A] dark:text-zinc-100">{label}</p>
        {detail ? (
          <p className="text-[13px] leading-relaxed text-[#475569] dark:text-zinc-400 max-w-xs mx-auto">{detail}</p>
        ) : null}
      </div>
    </div>
  );
}
