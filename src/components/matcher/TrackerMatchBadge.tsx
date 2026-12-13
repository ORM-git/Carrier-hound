"use client";

import React from "react";
import MatchScoreBadge from "@/components/matcher/MatchScoreBadge";
import { jobMatchScore } from "@/lib/matcher/displayScore";
import type { LiveJob } from "@/lib/jobs/service";
import type { TrackedApplication } from "@/lib/tracker/types";

/**
 * The tracker prints the same number as every other surface: the server's score for the row, resolved through the same
 * getLiveJobById path the /jobs applied tab uses, and printed by the one component that owns the display contract.
 * No server score means no badge. A client-side fit score computed from a tracked stub is not that number.
 *
 * The gates are jobMatchScore (src/lib/matcher/displayScore.ts), the same function the feed card uses, so the tracker
 * can never print what the card deliberately hides. The tracker passes candidate: null and allowLocalFit: false
 * because a tracked stub has no full row to score; the card passes its candidate and allowLocalFit: true. One
 * function, one number, no second copy to drift.
 */
export default function TrackerMatchBadge({
  app,
  row,
  isPro,
  signedIn,
}: {
  app: TrackedApplication;
  row?: LiveJob;
  isPro: boolean;
  signedIn: boolean;
}) {
  const score = row ? jobMatchScore(row, null, isPro, signedIn, { allowLocalFit: false }) : null;
  if (score === null) return null;
  return (
    <MatchScoreBadge
      job={{
        id: app.id,
        title: app.title,
        company: app.company,
        location: app.location,
        salary_text: app.salaryText,
        apply_url: app.applyUrl,
        matchScore: row?.matchScore ?? null,
      }}
      resolvedScore={score}
      size="xs"
    />
  );
}
