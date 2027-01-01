"use client";

import React, { useState, useMemo } from "react";
import Link from "next/link";
import { Sparkles, Target, Zap } from "lucide-react";
import dynamic from "next/dynamic";
import { computeFitDiagnostics, displayMatchScore, FitDiagnosticsResult, StandardJobScoringInput } from "@/lib/matcher/scoring";
import { formatWholeNumber } from "@/lib/formatWholeNumber";
import { CandidateProfile } from "@/lib/resume/types";
import { useSharedCandidateProfile } from "@/lib/resume/useCandidateProfile";
import ResumeGateLink from "@/components/billing/ResumeGateLink";

const FitDiagnosticsModal = dynamic(() => import("./FitDiagnosticsModal"), { ssr: false });

interface MatchScoreBadgeProps {
  /** matchScore is the row's server display score; when present it wins over the local fit fallback. */
  job: StandardJobScoringInput & { matchScore?: number | null };
  candidateProfile?: CandidateProfile | null;
  size?: "xs" | "sm" | "md";
  showLabel?: boolean;
  /**
   * A score the calling surface already resolved under its own gates (the tracker badge mirrors getJobMatchScore).
   * When set it is printed as-is, and a confirmed resume is not required to print it, because some surfaces show the
   * server score to a user who has none. Without a confirmed resume there are no diagnostics, so the chip renders
   * without a click target instead of inviting a breakdown that does not exist.
   */
  resolvedScore?: number | null;
}

export default function MatchScoreBadge({
  job,
  candidateProfile,
  size = "sm",
  showLabel = true,
  resolvedScore,
}: MatchScoreBadgeProps) {
  // Read from shared memoized store or parent-passed candidateProfile
  const candidate = useSharedCandidateProfile(candidateProfile);

  // Synchronous, stable memoized diagnostics based on primitive job attributes
  const diagnostics = useMemo<FitDiagnosticsResult | null>(() => {
    if (!candidate || !candidate.confirmedAt) return null;
    return computeFitDiagnostics(candidate, job);
  }, [
    candidate,
    job?.id,
    job?.title,
    job?.company,
    job?.location,
    job?.remote_scope,
    job?.category,
    job?.skills?.length,
    job?.evidencedSkills,
    job?.lean,
    job?.description?.length,
  ]);

  const [isDiagnosticsOpen, setIsDiagnosticsOpen] = useState(false);

  // A score the calling surface already resolved wins, and it is printed on its own: those surfaces own the gates and
  // the number, and a modal that recomputed a different score one click in would contradict the badge. So the resolved
  // path gets the plain chip, with no breakdown behind it to disagree with.
  const isResolved = typeof resolvedScore === "number" && !Number.isNaN(resolvedScore);
  const hasBreakdown = !isResolved && Boolean(candidate && candidate.confirmedAt && diagnostics);
  const breakdownScore = hasBreakdown
    ? displayMatchScore(job, diagnostics as FitDiagnosticsResult) ?? (diagnostics as FitDiagnosticsResult).score
    : null;
  const score = isResolved ? (resolvedScore as number) : breakdownScore;

  if (score === null) {
    return (
      <ResumeGateLink
        href="/resume"
        onClick={(e) => e.stopPropagation()}
        className="inline-flex items-center gap-1 font-semibold rounded-lg border border-slate-200 bg-slate-50 hover:bg-slate-100 text-slate-500 hover:text-slate-700 transition text-[10px] px-2 py-0.5 shadow-2xs"
        title="Add and confirm your resume facts to see your personalized match score"
      >
        <Sparkles className="w-3 h-3 text-slate-400" />
        <span>Add resume to see match</span>
      </ResumeGateLink>
    );
  }

  // Owner, 13 Dec: a computed 0 is not a score worth a chip. No chip at all reads as "no score yet"; a chip reading
  // "0% Match" (or just "Match") reads as broken. The null case above keeps its resume prompt - that is not a score
  // chip - but a zero never becomes one.
  if (score === 0) return null;
  const formattedScore = formatWholeNumber(score);

  // The one displayed score (scoring.ts displayMatchScore): the job's server score when the row carries one,
  // else the remapped fit fallback. Same job object and candidate print the same number as the feed card and
  // the detail header, instead of this component's own raw fit score.
  let colorClasses = "bg-blue-50 text-blue-700 border-blue-200 hover:bg-blue-100";
  let ringClasses = "focus:ring-blue-400";
  let dotColor = "bg-blue-500";

  if (score >= 80) {
    colorClasses = "bg-[#DBEAFE] text-[#1E3A8A] border-[#BFDBFE] hover:bg-blue-100";
    ringClasses = "focus:ring-[#93C5FD]";
    dotColor = "bg-[#2563EB]";
  } else if (score >= 50) {
    colorClasses = "bg-[#EFF6FF] text-[#1D4ED8] border-[#BFDBFE] hover:bg-[#DBEAFE]";
    ringClasses = "focus:ring-[#93C5FD]";
    dotColor = "bg-[#1D4ED8]";
  } else {
    colorClasses = "bg-[#F1F5F9] text-[#475569] border-[#E2E8F0] hover:bg-[#E2E8F0]";
    ringClasses = "focus:ring-slate-300";
    dotColor = "bg-[#94A3B8]";
  }

  const sizeClasses =
    size === "xs"
      ? "text-[10px] px-1.5 py-0.5 gap-1"
      : size === "md"
      ? "text-xs px-3 py-1.5 gap-1.5"
      : "text-xs px-2.5 py-1 gap-1.5"; // sm

  if (!hasBreakdown) {
    return (
      <span
        className={`inline-flex items-center font-bold rounded-lg border shadow-2xs ${colorClasses} ${sizeClasses}`}
        title={`Fit Score: ${formattedScore}% match.`}
      >
        <span className={`w-1.5 h-1.5 rounded-full ${dotColor} shrink-0`} />
        <span>{formattedScore}%</span>
        {showLabel && <span className="font-medium text-[11px] opacity-90">Match</span>}
      </span>
    );
  }

  return (
    <>
      <button
        type="button"
        onClick={(e) => {
          e.stopPropagation();
          setIsDiagnosticsOpen(true);
        }}
        className={`inline-flex items-center font-bold rounded-lg border transition-all cursor-pointer shadow-2xs focus:outline-hidden focus:ring-2 ${colorClasses} ${ringClasses} ${sizeClasses}`}
        title={`Fit Score: ${formattedScore}% match. Click to view honest skill & requirement breakdown.`}
      >
        <span className={`w-1.5 h-1.5 rounded-full ${dotColor} shrink-0`} />
        <span>{formattedScore}%</span>
        {showLabel && <span className="font-medium text-[11px] opacity-90">Match</span>}
      </button>

      {/* Diagnostics Modal */}
      {isDiagnosticsOpen && diagnostics && candidate && (
        <FitDiagnosticsModal
          open={isDiagnosticsOpen}
          onOpenChange={setIsDiagnosticsOpen}
          diagnostics={diagnostics}
          candidate={candidate}
          job={{
            ...job,
            company: job.company || "",
          }}
        />
      )}
    </>
  );
}
