"use client";
// How long the score area waits on a resume read before it settles on the unavailable sentence.
const SCORE_LOADING_SETTLE_MS = 2500;
import { applyDestinationLabel, feedSourceAttribution, UNVERIFIED_APPLY_LABEL } from "@/lib/jobs/applyDestination";

/** Owner (3 Dec): the unverified label is never shown; the caution text stays either way. */
function applyLinkTitle(applyUrl: string | null | undefined): string {
  const label = applyDestinationLabel(applyUrl);
  return label === UNVERIFIED_APPLY_LABEL
    ? "Initial URL only; ownership and redirects not verified."
    : `${label}. Initial URL only; ownership and redirects not verified.`;
}
import { extendedDescriptionSections, structuredDescriptionList } from "@/lib/jobs/descriptionSections";
import { SHARE_KEYS, SHARE_LABELS } from "@/lib/jobs/shareKeys";
import { descriptionStateOf } from "@/lib/jobs/descriptionRead";

import { copyTextToClipboard } from "@/lib/clipboard";
import React, { useMemo, useState, useEffect, useCallback } from "react";
import Link from "next/link";
import { LiveJob, isEarlyApplicant } from "@/lib/jobs/service";
import { jobFacts } from "@/lib/jobs/jobFacts";
import { inferJobLevel } from "@/lib/jobs/jobLevel";
import { SETTLE_BOUND_MS } from "@/lib/jobs/feedBootstrapGate";
import { useSettlesAfter } from "@/lib/ui/useSettlesAfter";
import { CandidateProfile } from "@/lib/resume/types";
import { computeFitDiagnostics, displayMatchScore, FitDiagnosticsResult, isMatchScoreSuppressed, toFitInput } from "@/lib/matcher/scoring";
import { formatWholeNumber } from "@/lib/formatWholeNumber";

import { barsHaveEvidence } from "@/lib/matcher/prefPartsEvidence";
import { companySourceLabel } from "@/lib/company-profile/industryTags";
import { sanitizeExternalUrl } from "@/lib/security/xss";
import { jobDescriptionText } from "@/lib/jobs/descriptionText";
import { getSiteUrl } from "@/lib/siteUrl";
import CompanyLogo from "@/components/CompanyLogo";
import { useCookieNoticeHeight } from "@/components/CookieNotice";
import type { CompanyFactKey } from "@/lib/company-profile/types";
import type { ResumePresenceState } from "@/lib/resume/presenceRules";
import type { User } from "@supabase/supabase-js";
import {
  ArrowLeft,
  ArrowUpRight,
  DollarSign,
  FileText,
  Heart,
  ExternalLink,
  Lock,
  MapPin,
  Sparkles,
  CheckCircle2,
  AlertCircle,
  Clock,
  Briefcase,
  Share2,
  Flag,
  X,
  RotateCw,
  Laptop,
  TrendingUp,
  Calendar,
  Globe,
  ChevronRight,
} from "lucide-react";

import JobAiToolsPanel from "@/components/jobs/JobAiToolsPanel";
import { MATCH_TIER_SENTENCE_LABEL, NO_MATCH_LABEL, matchTier } from "@/lib/jobs/matchLabel";
import { FLOOR_PART_LABEL, floorPartValue } from "@/lib/jobs/floorPart";
import type { RequirementCheck } from "@/lib/matcher/requirementChecklist";
import { postedAgeLabel } from "@/lib/jobs/cardAge";
import { companyTypeFit } from "@/lib/matcher/companyTypeFit";

export const VERIFIED_SUPPORT_EMAIL = "support@careermonke.com";

export function getCanonicalJobUrl(jobId: string): string {
  const base =
    typeof window !== "undefined" && window.location.origin && window.location.origin !== "null"
      ? window.location.origin
      : getSiteUrl();
  return `${base}/jobs?id=${encodeURIComponent(jobId)}`;
}

/** `locked`: the employer is hidden from this viewer, so it never goes into the link (support resolves it from the Job ID). */
export function getReportJobMailto(job: { id: string; title: string; company?: string }, locked = false): string {
  const canonicalUrl = getCanonicalJobUrl(job.id);
  const subject = encodeURIComponent(`[Job Issue] ${job.title} (${job.id})`);
  const company = locked ? "Locked" : job.company || "N/A";
  const body = encodeURIComponent(
    `Job ID: ${job.id}\nJob Title: ${job.title}\nCompany: ${company}\nURL: ${canonicalUrl}\n\nPlease describe the issue with this job posting:`
  );
  return `mailto:${VERIFIED_SUPPORT_EMAIL}?subject=${subject}&body=${body}`;
}

export function formatRelativeTime(dateStr?: string | null): string {
  // One renderer, and the future clamp with it: a posted_at in the future used to render as
  // "Just now" here too (owner report 9 Dec).
  return postedAgeLabel(dateStr);
}

interface JobDetailViewProps {
  job: LiveJob;
  candidate: CandidateProfile | null;
  user: User | null;
  isPro: boolean;
  /** The plan answer is not known yet: plan-gated facts render neither a value nor a lock. */
  planUnknown?: boolean;
  isSaved: boolean;
  isApplied?: boolean;
  trackedStage?: "saved" | "applied" | "interview" | "offer" | "rejected" | null;
  isUpdatingApplied?: boolean;
  onSave: () => void;
  onApply: (e?: React.MouseEvent) => void;
  onToggleApplied?: () => void;
  onBack: () => void;
  onRetryUnlock?: () => void;
  isRetryingUnlock?: boolean;
  /** The read of the full job is still running, so an empty description means nothing yet. */
  descriptionLoading?: boolean;
  similarJobs?: LiveJob[];
  onSelectJob?: (job: LiveJob) => void;
  /** Row 44 rollout: a Similar card whose logo has no source left to render reports its job id so the
   * caller can hide it (same settled hide policy as the jobs list). Wired only when the employer is shown. */
  onSimilarLogoUnresolved?: (jobId: string) => void;
  isExpired?: boolean;
  onLoadCompanyProfile?: () => Promise<void> | void;
  /** Where the viewer's resume stands. Omitted: derived from `candidate` (confirmed / unconfirmed / none). */
  resumeState?: ResumeState;
  /** One tick/cross/neutral state per requirement, computed where the candidate profile lives. Null: judge nothing. */
  requirementChecks?: RequirementCheck[] | null;
  /** The company types the reader targets (companies.category ids). Drives the Company type part. */
  preferredCompanyTypes?: string[];
}

export type ResumeState = "loading" | ResumePresenceState;

type ScoreTile = { label: string; value: number | null; overall?: boolean };

/** Match Score: four tiles in one row, large percentage on top, label below; the overall tile is highlighted and
 * carries the match label. Locked viewers see masked values only. */
// Masked rows carry a server placeholder; never present masking as a verification claim.
function displayCompany(unlocked: boolean, company?: string | null): string {
  return unlocked && company && company !== "Verified Employer" ? company : "Company hidden";
}

function MatchScoreTiles({ tiles, matchLabel, isUnlocked, testId, className = "", floored = false }: {
  tiles: ScoreTile[]; matchLabel: string; isUnlocked: boolean; testId: string; className?: string; floored?: boolean;
}) {
  return (
    <section data-testid={testId} aria-labelledby={`${testId}-heading`} className={`space-y-2.5 ${className}`}>
      <h2 id={`${testId}-heading`} className="text-[16px] font-bold text-[#0F172A]">Match Score</h2>
      <dl className="grid grid-cols-4 gap-1.5 sm:gap-2">
        {tiles.map(({ label, value, overall }) => (
          <div
            key={label}
            data-testid={overall ? "match-tile-overall" : "match-tile"}
            className={`flex flex-col overflow-hidden rounded-xl border min-w-0 ${overall ? "border-[#93C5FD] bg-white shadow-sm" : "border-[#E2E8F0] bg-white"}`}
          >
            <dd className="flex-1 flex items-baseline justify-center gap-px px-1 pt-3 pb-2.5 leading-none text-[#0F172A]">
              {(isUnlocked || overall) && value !== null ? (
                <>
                  <span className={`${overall ? "font-black" : "font-semibold"} text-[22px] min-[360px]:text-[26px] sm:text-[30px] tabular-nums`}>{formatWholeNumber(value)}</span>
                  <span className="text-[11px] sm:text-xs font-semibold text-[#475569]">%</span>
                </>
              ) : (
                <span className="select-none text-[18px] sm:text-[22px] font-bold text-slate-400">{isUnlocked ? "—" : "••%"}</span>
              )}
            </dd>
            <dt className={`flex items-center justify-center text-center px-1 py-1.5 min-h-[40px] text-[11px] sm:text-xs leading-tight break-words ${overall ? "bg-[#DBEAFE] text-[#1D4ED8] font-extrabold uppercase tracking-wide" : "bg-[#F1F5F9] text-[#334155] font-semibold"}`}>
              {overall ? matchLabel : label}
            </dt>
          </div>
        ))}
      </dl>
      {floored ? <FloorMark testId="mobile-floor-mark" /> : null}
    </section>
  );
}

// Resume-less preference breakdown (owner 9 Dec): the same server score's preference parts, each shown as a whole
// percent of its own maximum (Role /40, Location /30, Level /20, Job type /10, Recency /5). A separate block from
// MatchScoreTiles on purpose: the four-column resume tiles row is pinned by scripts/test-job-detail-redesign.ts.
/** The floor mark, one shape for every surface that prints the number (walk, 23 Dec, mobile: the desktop panel
 * said MINIMUM and all three phone blocks printed the floored number with nothing saying so). */
function FloorMark({ testId }: { testId: string }) {
  return (
    // 11px rather than the ten the desktop mark uses: the score panel's readability cell refuses the two smallest
    // sizes (owner, 14 Dec), and the phone blocks are inside the region it checks.
    <div data-testid={testId} className="text-[11px] font-semibold uppercase tracking-wider text-[#64748B]">minimum</div>
  );
}

function PrefMatchScore({ overall, parts, matchLabel, testId, className = "", floored = false }: {
  overall: number | null;
  parts: { label: string; value: number | null; unknownLabel?: string; valueText?: string; note?: string }[];
  matchLabel: string; testId: string; className?: string; floored?: boolean;
}) {
  // Owner, 14 Dec (second shape): the overall is the headline, and the row under it is the four parts - always four,
  // always the same order, whatever their values. A part the job does not state keeps its tile and shows its own
  // words ("Not stated") rather than shortening the row: the row used to draw the three parts that contributed most,
  // so which tiles appeared changed from job to job, which is exactly what he ruled out.
  return (
    <section data-testid={testId} aria-labelledby={`${testId}-heading`} className={`space-y-2.5 ${className}`}>
      <h2 id={`${testId}-heading`} className="text-[16px] font-bold text-[#0F172A]">Match Score</h2>
      {floored ? <FloorMark testId="mobile-floor-mark" /> : null}
      <dl>
        <div data-testid="match-tile-overall" className="flex items-baseline gap-1 text-[#0F172A]">
          <dd className="flex items-baseline gap-px leading-none">
            {overall !== null ? (
              <>
                <span className="font-black text-[26px] tabular-nums">{formatWholeNumber(overall)}</span>
                <span className="text-[12px] font-semibold text-[#475569]">%</span>
              </>
            ) : (
              <span className="font-semibold text-[26px] text-[#94A3B8]">—</span>
            )}
          </dd>
          <dt className="ml-1 text-[11px] font-bold uppercase tracking-wide text-[#1E3A8A]">{matchLabel}</dt>
        </div>
      </dl>
      <dl className={`grid ${parts.length === 5 ? "grid-cols-5" : "grid-cols-4"} gap-1.5 sm:gap-2`}>
        {parts.map(({ label, value, unknownLabel, valueText, note }: { label: string; value: number | null; unknownLabel?: string; valueText?: string; note?: string }) => (
          <div
            key={label}
            data-testid="match-tile"
            className="flex flex-col overflow-hidden rounded-xl border min-w-0 border-[#E2E8F0] bg-white"
          >
            <dd className="flex-1 flex items-baseline justify-center gap-px px-1 pt-3 pb-2.5 leading-none text-[#0F172A]">
              {value !== null ? (
                <>
                  <span className="font-semibold text-[22px] min-[360px]:text-[26px] sm:text-[30px] tabular-nums">{formatWholeNumber(value)}</span>
                  <span className="text-[11px] sm:text-xs font-semibold text-[#475569]">%</span>
                </>
              ) : valueText ? (
                // The job's own level stands in for a part the reader's side cannot answer: a fact, not a gap.
                <span className="font-semibold text-[13px] sm:text-sm text-[#0F172A]">{valueText}</span>
              ) : unknownLabel ? (
                // A dash, never a sentence: the words belong on the line under the tile (owner, 15 Dec).
                <span className="font-semibold text-[13px] sm:text-sm text-[#94A3B8]">{unknownLabel}</span>
              ) : (
                <span className="font-semibold text-[22px] min-[360px]:text-[26px] sm:text-[30px] text-[#94A3B8]">—</span>
              )}
            </dd>
            <dt className="px-0 sm:px-1 pb-2 text-center text-[11px] font-semibold leading-tight truncate text-[#475569]">
              {label}
            </dt>
            {value === null && note ? (
              <dd data-testid="match-tile-note" className="px-1 pb-2 -mt-1 text-center text-[11px] leading-tight text-[#94A3B8]">
                {note}
              </dd>
            ) : null}
          </div>
        ))}
      </dl>
    </section>
  );
}

/** Honest non-score states. Never shows a percentage. */
/** One desktop sub-score row: label, masked-or-real % and a bar of the same value. The bar never renders a
 *  width for a locked or unavailable score (empty track), so the mask cannot leak through styling. */
/** The one line that explains a total whose preference parts are all zero. Both surfaces print this exact sentence. */
function scoreBasisLine(matchScore: number | null): string {
  return (matchScore ?? 0) > 0
    ? "None of your preference parts matched this job, so this score comes from your resume and skills."
    : "Nothing in your preferences, resume or skills matched this job.";
}

function SubScoreBar({ label, value, isUnlocked, unknownLabel = "—", valueText, note, credited }: {
  label: string; value: number | null; isUnlocked: boolean; unknownLabel?: string; valueText?: string; note?: string;
  /** True when the number is the scorer's credit for a part the posting does not state, not a measurement. */
  credited?: boolean;
}) {
  const shown = isUnlocked && value !== null;
  return (
    <div className="text-[#334155]">
      <div className="flex items-center justify-between">
        <span>{label}</span>
        <span className="text-[15px] font-semibold text-[#0F172A] tabular-nums">
          {isUnlocked ? (value !== null ? `${formatWholeNumber(value)}%` : valueText ?? unknownLabel) : "••%"}
        </span>
      </div>
      {value === null && note ? (
        <div data-testid="sub-score-note" className="text-[11px] leading-tight text-[#94A3B8]">{note}</div>
      ) : null}
      {/* An unknown part has no value: omit aria-valuenow rather than announcing 0, and say so in words, so a screen
          reader hears "Unknown" instead of "0 percent" for a part nobody recorded. */}
      <div
        className="mt-1 h-1.5 rounded-full bg-[#E2E8F0] overflow-hidden"
        role="progressbar"
        aria-label={`${label} sub-score`}
        aria-valuemin={0}
        aria-valuemax={100}
        {...(shown && Number.isFinite(value) ? { "aria-valuenow": Number(formatWholeNumber(value as number)) } : { "aria-valuetext": isUnlocked ? unknownLabel : "Masked" })}
      >
        {/* Owner, 21 Dec (option (a)): the same device as the card. A credited share is drawn in a lighter fill, so the
            length is what the posting's silence was worth and the shade says it was credit rather than a measurement. */}
        <div
          className={`h-full rounded-full ${credited ? "bg-[#e8ffa0]" : "bg-[#d8ff49]"}`}
          style={{ width: `${shown ? value : 0}%` }}
          data-credited={credited ? "true" : undefined}
        />
      </div>
    </div>
  );
}

function MatchScorePrompt({ state, testId, className = "" }: {
  state: "loading" | "none" | "unconfirmed" | "unavailable"; testId: string; className?: string;
}) {
  if (state === "loading") {
    return (
      <div data-testid={testId} data-state="loading" role="status" aria-busy="true" className={`flex items-center gap-2 min-h-[44px] text-xs font-semibold text-[#64748B] ${className}`}>
        <Sparkles className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
        <span>Checking your resume for a match…</span>
      </div>
    );
  }
  if (state === "unavailable") {
    return (
      <div data-testid={testId} data-state="unavailable" className={`flex items-center gap-2 min-h-[44px] text-xs font-semibold text-[#475569] ${className}`}>
        <Sparkles className="w-4 h-4 text-slate-400 shrink-0" aria-hidden="true" />
        <span>Match details aren&apos;t available for this job yet</span>
      </div>
    );
  }
  return (
    <Link href="/resume" data-testid={testId} data-state={state} className={`flex items-center gap-2 min-h-[44px] text-xs font-bold text-[#1D4ED8] hover:underline ${className}`}>
      <Sparkles className="w-4 h-4 text-blue-600 shrink-0" aria-hidden="true" />
      <span>{state === "unconfirmed" ? "Confirm your resume to get the score." : "Upload your resume to get the score."}</span>
    </Link>
  );
}

export default function JobDetailView({
  job,
  candidate,
  user,
  isPro,
  planUnknown = false,
  isSaved,
  isApplied = false,
  trackedStage = null,
  isUpdatingApplied = false,
  onSave,
  onApply,
  onToggleApplied,
  onBack,
  onRetryUnlock,
  isRetryingUnlock = false,
  descriptionLoading = false,
  similarJobs,
  onSelectJob,
  onSimilarLogoUnresolved,
  isExpired = false,
  onLoadCompanyProfile,
  resumeState: resumeStateProp,
  requirementChecks = null,
  preferredCompanyTypes,
}: JobDetailViewProps) {
  const isUnlocked = isPro && !job.proUnlockError;
  // Row 334: what the server said about its own read of the body, so the absence below is worded for what it is.
  // Absent on any payload built before the state existed; those keep the older sentence rather than guessing.
  const descriptionState = descriptionStateOf(job);
  // A read that never answers must not say "loading" for ever.
  const descriptionSettled = useSettlesAfter(descriptionLoading, SETTLE_BOUND_MS);
  // With no text on the page, only "empty" says that none is stored. Any other state, a failed read or a read that never
  // answered says that it did not reach us.
  const descriptionUnavailable = descriptionSettled || (descriptionState ? descriptionState !== "empty" : Boolean(job.proUnlockError));
  // A failed read is not a plan: only a 403 is the server saying that this reader has no Pro.
  const readsDescriptions = isPro && job.proUnlockError?.status !== 403;
  // Unknown plan: the plan-gated facts render neither a value nor a lock, so nothing in that slot until the answer.
  const hidePlanSlots = planUnknown === true;
  // While the plan is unread the lock chrome is not rendered either: a lock that unlocks is the same wrong claim
  // the silent state exists to prevent, so the unknown window behaves like the pre-answer shape for these too.
  const planLocked = !isUnlocked && !planUnknown;
  // Location and salary show to everyone, but only Pro sees the real value; non-Pro gets a blurred
  // placeholder so no real value ships in their DOM (owner, 5 Dec).
  // Owner (5 Dec): location/salary stay blurred when the plan hides them OR the server masked the
  // row (comp_masked), never inferred from the value being present. comp_masked gates only these
  // two fields; the rest of the unlock (scores, sections) is untouched.
  const canSeeLocation = isUnlocked && job.comp_masked !== true;
  const canSeeSalary = isUnlocked && job.comp_masked !== true;
  // Location is visible to every signed-in user (Free or Pro); only guests see the lock.
  // Salary is visible to every signed-in user (Free or Pro); only guests see the mask. (owner, 24 Nov)
  const resumeStateRaw: ResumeState = resumeStateProp ?? (candidate?.confirmedAt ? "confirmed" : candidate ? "unconfirmed" : "none");
  // Owner, 13 Dec: no element in the score area may wait forever. A resume read that does not resolve inside this window
  // settles on the unavailable sentence, which is a true, final answer; a permanent "checking" reads as broken.
  const [loadingSettled, setLoadingSettled] = useState(false);
  useEffect(() => {
    if (resumeStateRaw !== "loading") { setLoadingSettled(false); return; }
    const timer = setTimeout(() => setLoadingSettled(true), SCORE_LOADING_SETTLE_MS);
    return () => clearTimeout(timer);
  }, [resumeStateRaw]);
  const resumeState: ResumeState = resumeStateRaw;
  // Two different questions that used to be one. `resumeFeedsScore` is "a resume is ranking this score", which the
  // onboarding store answers with no candidate row at all. `hasConfirmedResume` is "we hold the rich fields the
  // browser breakdown needs", which only a confirmed candidate profile gives.
  const resumeFeedsScore = resumeState === "confirmed";
  const hasConfirmedResume = resumeFeedsScore && Boolean(candidate && candidate.confirmedAt);
  const cookieNoticeHeight = useCookieNoticeHeight();

  const [activeTab, setActiveTab] = useState<"overview" | "company">("overview");
  const [isScrolled, setIsScrolled] = useState(false);
  const [shareStatus, setShareStatus] = useState<"idle" | "success" | "error">("idle");
  const [companyProfileLoading, setCompanyProfileLoading] = useState(false);
  // A company read that never answers must not leave the panel saying "Loading company jobs…" for ever.
  const companyProfileSettled = useSettlesAfter(companyProfileLoading, SETTLE_BOUND_MS);
  const [companyScrollVersion, setCompanyScrollVersion] = useState(0);

  const scrollToCompany = useCallback(() => {
    const target = document.getElementById("company-section");
    if (!target) return;
    const stickyHeader = document.querySelector<HTMLElement>('[role="region"][aria-label="Job header"]');
    const stickyHeight = stickyHeader?.getBoundingClientRect().height ?? 0;
    const stickyTop = stickyHeader ? Number.parseFloat(window.getComputedStyle(stickyHeader).top) || 0 : 0;
    const safeAreaTop = window.visualViewport?.offsetTop || 0;
    const stickyBottom = stickyTop + stickyHeight + safeAreaTop;
    const top = Math.max(0, target.getBoundingClientRect().top + window.scrollY - stickyBottom - 12);
    window.scrollTo({ top, behavior: window.matchMedia("(prefers-reduced-motion: reduce)").matches ? "instant" : "smooth" });
  }, []);

  useEffect(() => {
    if (activeTab !== "company") return;
    const frame = window.requestAnimationFrame(scrollToCompany);
    return () => window.cancelAnimationFrame(frame);
  }, [activeTab, companyScrollVersion, scrollToCompany]);

  useEffect(() => {
    if (activeTab !== "company") return;
    const onResize = () => setCompanyScrollVersion((version) => version + 1);
    window.addEventListener("resize", onResize, { passive: true });
    return () => window.removeEventListener("resize", onResize);
  }, [activeTab]);

  const openCompanyTab = useCallback(async () => {
    setActiveTab("company");
    setCompanyScrollVersion((version) => version + 1);
    setCompanyProfileLoading(true);
    try { await onLoadCompanyProfile?.(); }
    finally {
      setCompanyProfileLoading(false);
      setCompanyScrollVersion((version) => version + 1);
    }
  }, [onLoadCompanyProfile]);

  useEffect(() => {
    const handleScroll = () => {
      setIsScrolled(window.scrollY > 80);
    };
    window.addEventListener("scroll", handleScroll, { passive: true });
    return () => window.removeEventListener("scroll", handleScroll);
  }, []);

  const handleShare = async () => {
    const canonicalUrl = getCanonicalJobUrl(job.id);
    try {
      if (!(await copyTextToClipboard(canonicalUrl))) {
        throw new Error("Could not copy link in this browser context");
      }
      setShareStatus("success");
      setTimeout(() => {
        setShareStatus((cur) => (cur === "success" ? "idle" : cur));
      }, 2500);
    } catch {
      setShareStatus("error");
    }
  };

  const scoreSuppressed = isMatchScoreSuppressed(job);
  // Owner, 15 Dec: no visible "broader match" copy on the detail either; the provenance stays in the payload.
  const diagnostics: FitDiagnosticsResult | null = useMemo(() => {
    if (scoreSuppressed || !hasConfirmedResume || !candidate) return null;
    try {
      return computeFitDiagnostics(candidate, toFitInput(job));
    } catch {
      return null;
    }
  }, [hasConfirmedResume, candidate, job, scoreSuppressed]);

  // Locked viewers (guest, Free, or a Pro row that failed to unlock) get only the server's Free-tier number (revision ".f.", non-paid
  // inputs); never the browser fit fallback or a stale Pro score. Breakdown tiles stay masked. Owner 28 Nov.
  const freeServerScore = typeof job.matchScore === "number" && !Number.isNaN(job.matchScore) && typeof job.scoreRevision === "string" && job.scoreRevision.includes(".f.")
    ? displayMatchScore(job, null) : null;
  const matchScore = isUnlocked ? displayMatchScore(job, diagnostics) : freeServerScore;
  // Owner, 14 Dec: a computed 0 is a score and the panel prints it. Treating it as "unavailable" made the card (0%) and
  // the panel ("not available") disagree about the same number, and under the four-part rule a zero is common - a resume
  // that does not match the job's field earns one. What the 13 Dec rule was really about was the contradiction of
  // "0% / Fair match", so the label for a zero comes from its own word (NO_MATCH_LABEL), never from the band table.
  const hasComputedScore = matchScore !== null;
  // Real percentages need a confirmed resume AND usable diagnostics; anything else gets an honest state, never a number.
  const scoreState: "loading" | "none" | "unconfirmed" | "unavailable" | "ready" =
    !isUnlocked && hasComputedScore ? "ready"
    // Owner 9 Dec: a viewer with no confirmed resume still sees the real (server, preference-based) percentage; the upload prompt is a secondary nudge below it.
    : hasComputedScore && !hasConfirmedResume ? "ready"
    // A read that has overstayed the window settles on the unavailable sentence rather than checking forever.
    : resumeState === "loading" ? (loadingSettled ? "unavailable" : "loading")
    : resumeState === "failed" ? "unavailable"
    : resumeState === "unconfirmed" ? "unconfirmed"
    : !hasConfirmedResume ? "none"
    : diagnostics && hasComputedScore ? "ready"
    : "unavailable";

  const subScore = (points: number, max: number) => Math.min(100, Math.max(0, Math.round((points / max) * 100)));
  // Component maxima from computeFitDiagnostics: experience 15, skill 50, title 25. A real 0 stays 0.
  const expSubScore = diagnostics ? subScore(diagnostics.breakdown.experienceScore, 15) : null;
  const skillSubScore = diagnostics ? subScore(diagnostics.breakdown.skillScore, 50) : null;
  // Role Match = the title-match dimension. There is no industry dimension in FitDiagnosticsResult.
  const roleSubScore = diagnostics ? subScore(diagnostics.breakdown.titleScore, 25) : null;

  // Preference-based parts of the same server score (role, location, level, job type, recency), each as % of its own maximum.
  //
  // Owner 10 Dec: the total and the bars beside it must come from ONE scorer. When the row carries the server score, the
  // number at the top IS that score (displayMatchScore returns it as-is), so its bars must be that score's own parts, even
  // for a viewer with a confirmed resume. The resume fit sub-scores below come from a different formula (skill/50, title/25,
  // experience/15) and only belong on screen when the total itself came from them, which happens only when the row carries
  // no server score and displayMatchScore fell back to the fit diagnostics. Locked viewers keep the masked tile row.
  const serverScore = typeof job.matchScore === "number" && !Number.isNaN(job.matchScore);
  // The tiles are only drawn from the source that produced the ring: the server score with its own breakdown, or the
  // browser fit with its own sub-scores. The 13 Dec 95-over-80.45 panel was not this guard failing - it was the server
  // adopting the feed's number over the detail's breakdown, closed by making the revision cover the answers.
  // Owner, 14 Dec (second shape): the tiles are the four the score is made of - the resume against the job on skills,
  // experience, seniority and industry. He rejected Role / Job type / Location on the live page: those were the saved
  // preference filters, not the resume. A part the job does not state reads "Not stated" rather than a zero, because a
  // zero there would be a verdict on data the posting never gave.
  // Which side was silent, when a part is unstated. The scorer records it at the moment it gives up on the part
  // (breakdown.unstated), so the tile repeats that rather than working it out again from what the row happens to
  // carry: a reader told "not stated by your resume" on a job that did state a level is being told something false
  // about their own resume. Falls back to the plain words when the field is absent, which is what an older row sends.
  // Owner, 15 Dec: no sentence in the value slot. A part nobody can measure shows a dash, and the plain words
  // move to the line under it, naming only the side that is actually silent.
  // Owner, 21 Dec: the "plan" side is gone with the strip that produced it - the Free lane now scores the same row a Pro
  // reader gets, so a part is unstated because one of the two sides is silent, never because the plan hid it. The type
  // still allows the word, and this branch was the only thing that rendered it; it is deleted rather than left as an
  // unreachable paywall string in a file that would be re-wired by accident six weeks from now.
  const unstatedNote = (side: "job" | "resume" | "plan" | undefined): string =>
    side === "job" ? "Posting doesn't list this"
      : side === "resume" ? "Your resume doesn't state this"
      : "Not stated";
  // A job that says Senior is a fact about the job, and hiding it behind a dash was his complaint ("idhar senior diya
  // he tume fir b zero likha he"). When the reader's own level is the silent side, the tile shows the job's level and
  // says where it came from. "Mid-Senior" is inferJobLevel's fallback for a title with no level word, so it states
  // nothing and is not shown.
  const jobTitleLevel = inferJobLevel(job.title || "");
  const jobStatesLevel = jobTitleLevel !== "Mid-Senior";
  const unstated = job.matchBreakdown?.unstated;
  // Owner, 21 Dec (option (a)): the panel draws the same four shares the card draws, so the bars add up to the number
  // here as well. A row served before the shares existed falls back to its own parts, so an old response is not blank.
  // The panel draws from the same key list the shares do (26 Dec 2026), so a part the scorer records cannot be left
  // undrawn here while it is counted in the number above.
  const shareOf = (key: (typeof SHARE_KEYS)[number]): number | null => {
    const shares = job.matchBreakdown?.shares;
    if (shares && typeof shares[key] === "number") return shares[key];
    if (key === "role") return null;
    return job.matchBreakdown ? job.matchBreakdown[key] : null;
  };
  const creditedPart = (key: (typeof SHARE_KEYS)[number]): boolean =>
    Boolean(job.matchBreakdown?.shares && job.matchBreakdown?.credited?.[key as "skills" | "experience" | "seniority" | "industry"]);
  const prefParts = job.matchBreakdown && ((isUnlocked && serverScore) || !hasConfirmedResume || !diagnostics)
    ? [
        { label: "Skills", value: shareOf("skills"), unknownLabel: "—", note: unstatedNote(unstated?.skills), credited: creditedPart("skills") },
        { label: "Experience", value: shareOf("experience"), unknownLabel: "—", note: unstatedNote(unstated?.experience), credited: creditedPart("experience") },
        {
          label: "Seniority",
          value: shareOf("seniority"),
          unknownLabel: "—",
          valueText: unstated?.seniority === "resume" && jobStatesLevel ? jobTitleLevel : undefined,
          note: unstated?.seniority === "resume" && jobStatesLevel ? "from the job title" : unstatedNote(unstated?.seniority),
          credited: creditedPart("seniority"),
        },
        { label: "Industry", value: shareOf("industry"), unknownLabel: "—", note: unstatedNote(unstated?.industry), credited: creditedPart("industry") },
        // The title's credit is a part of its own, drawn only on a row that has one, so today's four-part panel is
        // unchanged for every other row.
        ...(typeof shareOf("role") === "number"
          ? [{ label: SHARE_LABELS.role, value: shareOf("role"), unknownLabel: "—", note: "", credited: false }]
          : []),
      ]
    : null;
  // The bars always follow the source that produced the total, and a score with no breakdown keeps the fit
  // bars rather than rendering nothing: matchBreakdown only lands with the unlocked row (service.ts:1615), so
  // a Pro viewer with a confirmed resume would otherwise lose the panel until the unlock arrives.
  // A fit that found nothing must not draw five zero bars under the floored total (owner report, 10 Dec), for Pro and
  // Free alike: the zeros are the same measurement whoever is reading. The total keeps its 9 Dec floor, and the masked
  // tile row is untouched, because its values are null rather than zero and Free is meant to see the placeholders.
  const prefPartsHaveEvidence = prefParts ? barsHaveEvidence(prefParts.map((p) => p.value)) : true;
  // Owner, 25 Dec 2026 ("floor as a part, decided"): on a floored row the points the display floor added are a part of
  // their own, after the four, so the visible parts add up to the printed number exactly. Display only: nothing is
  // rescored. No part when the floor added nothing. Evidence above is judged on the four measured parts alone, so the
  // floor cannot turn a row with nothing measured into one that draws bars.
  const floorPart = prefParts ? floorPartValue(matchScore, job.matchBreakdown) : null;
  if (prefParts && floorPart !== null) prefParts.push({ label: FLOOR_PART_LABEL, value: floorPart, unknownLabel: "—", note: "", credited: false });
  const showResumeNudge = scoreState === "ready" && !resumeFeedsScore && resumeState !== "failed";

  // One threshold table for every surface (owner report 9 Dec: 95 used to read "Great match" here
  // and "STRONG MATCH" on the card).
  const matchTierValue = hasComputedScore ? matchTier(matchScore) : null;
  const matchLabel = matchScore === 0 ? NO_MATCH_LABEL : matchTierValue ? MATCH_TIER_SENTENCE_LABEL[matchTierValue] : "";

  // One posted-age label, computed once. A date that exists but does not parse (a literal "recently"
  // from a feed) renders nothing at all: no dangling "· " in the header and no empty pill on mobile.
  // postedAt only. A tracked job has none on purpose, and its `date` is the day the reader applied.
  const postedAge = formatRelativeTime(job.postedAt);

  const sections = useMemo(() => {
    const derived = extendedDescriptionSections(job.description);
    const source = job as typeof job & Record<string, unknown>;
    for (const key of ["requirements", "responsibilities", "benefits", "preferred"] as const) {
      const explicit = structuredDescriptionList(source[key] || (key === "preferred" ? source.preferred_qualifications : null));
      if (explicit.length) derived[key] = explicit;
    }
    return derived;
  }, [job]);
  const requirementsList = sections.requirements;
  // Requirement tick-cross list (owner, 13 Dec). The verdicts are computed where the candidate profile already lives
  // and arrive as states: this view renders a public posting and must not read the candidate's skills array at all
  // (scripts/test-jobs-list-detail.ts enforces that, and it is right - the Report Issue path has no business holding
  // private candidate data). A null or missing list means nothing is judged, which is what Free sees.
  const preferredList = sections.preferred;
  const responsibilitiesList = sections.responsibilities;
  const benefitsList = sections.benefits;
  // Derived from the description, which is entitled (Pro) data; the server already returns no description to Free
  // and guests, and this keeps the new sections closed on the client even if a description were present.
  const educationList = isUnlocked ? sections.education : [];
  const languagesList = isUnlocked ? sections.languages : [];

  // All six facts come from src/lib/jobs/jobFacts.ts, the same call the card makes, so the two surfaces cannot
  // drift apart on level, experience, salary or the location/work-model dedup again.
  const facts = jobFacts(job);
  const showLocation = !hidePlanSlots && (!canSeeLocation || !facts.locationRepeatsWorkModel);

  const companyProfile = job.companyProfile;
  const companyFacts = companyProfile?.facts || {};
  const rawWebsite = companyFacts.website?.value || null;
  const sanitizedWebsite = sanitizeExternalUrl(rawWebsite);
  const websiteHost = (() => { try { return sanitizedWebsite ? new URL(sanitizedWebsite).hostname : null; } catch { return null; } })();
  const factLabel: Record<CompanyFactKey, string> = {
    overview: "Overview", website: "Website", headquarters: "Headquarters", founded_year: "Founded",
    employee_count_range: "Company size", linkedin_url: "LinkedIn", twitter_url: "X", funding_stage: "Funding",
  };
  const companyFact = (key: CompanyFactKey) => companyFacts[key];
  const hasCompanyDetails = Object.keys(companyFacts).length > 0 || Boolean(companyProfile?.leadership.length || companyProfile?.news.length);
  // Row 190: a posting whose row carries no company_id has no profile to load, so the tab used to open with a
  // heading and nothing under it - indistinguishable from a load that failed. `hasCompanyRecord` is the row's own
  // link (jobs.company_id, carried as companyId), so the message names the real reason: this posting has no company,
  // not "we could not fetch it". A row that has a company keeps the existing states.
  const hasCompanyRecord = Boolean(job.companyId || job.company_id || companyProfile);

  const similarList = similarJobs ? similarJobs.slice(0, 5) : [];
  return (
    <div data-testid="job-detail-shell" className="w-full mx-auto max-w-[880px] lg:max-w-[1240px] lg:flex lg:items-start lg:gap-5">
    <div
      // Mobile: clear the 64px bottom nav (shown during detail, item 16) + 1rem; desktop keeps its 7rem tail.
      style={{ "--cookie-h": `${cookieNoticeHeight}px` } as React.CSSProperties}
      data-testid="mobile-reference-detail"
      className="max-w-[880px] w-full mx-auto lg:mx-0 lg:min-w-0 lg:flex-1 flex flex-col gap-4 sm:gap-3 pb-[calc(var(--cookie-h)+1.5rem)] md:pb-[calc(var(--cookie-h)+7rem)]"
    >
      {/* Expired Job Banner */}
      {(isExpired || job.isExpired) && (
        <div
          data-testid="job-expired-banner"
          role="alert"
          className="bg-amber-50 border border-amber-200 rounded-[14px] p-4 text-xs text-amber-900 flex items-start gap-3 animate-fadeIn"
        >
          <AlertCircle className="w-5 h-5 text-amber-600 shrink-0 mt-0.5" />
          <div className="space-y-1">
            <div className="font-bold text-sm text-amber-950">This job posting has expired</div>
            <p className="text-amber-800 leading-relaxed">
              This position is no longer accepting applications on the employer&apos;s career page. Browse similar active opportunities below.
            </p>
          </div>
        </div>
      )}

      {/* Clipboard Fallback Alert when copy fails */}
      {shareStatus === "error" && (
        <div
          data-testid="share-fallback-container"
          role="alert"
          className="bg-[#FEF2F2] border border-[#FECACA] rounded-[12px] p-3.5 text-xs text-[#991B1B] space-y-2 animate-fadeIn"
        >
          <div className="flex items-center justify-between">
            <span className="font-semibold flex items-center gap-1.5 text-[#B91C1C]">
              <AlertCircle className="w-4 h-4" />
              Unable to copy link automatically
            </span>
            <button
              type="button"
              onClick={() => setShareStatus("idle")}
              aria-label="Dismiss error"
              className="text-[#991B1B] hover:text-[#7F1D1D] p-1 cursor-pointer"
            >
              <X className="w-3.5 h-3.5" />
            </button>
          </div>
          <p className="text-[11px] text-[#B91C1C]">
            Select and copy this link manually:
          </p>
          <div className="flex items-center gap-2">
            <input
              aria-label="Share link URL"
              type="text"
              readOnly
              data-testid="share-fallback-input"
              value={getCanonicalJobUrl(job.id)}
              onFocus={(e) => e.currentTarget.select()}
              className="flex-1 bg-white border border-[#FCA5A5] rounded-lg px-2.5 py-1.5 text-xs text-[#0F172A] select-all focus:outline-none focus:ring-1 focus:ring-[#EF4444]"
            />
          </div>
        </div>
      )}

      {/* (1) STICKY HEADER UNDER TOP BAR (NEVER SCROLLS AWAY) */}
      <div
        role="region"
        aria-label="Job header"
        className="sticky top-14 z-20 bg-white/95 backdrop-blur-md rounded-[16px] ring-1 ring-[#E2E8F0] px-3.5 sm:px-5 py-2.5 shadow-sm transition-all duration-200"
      >
        {/* DESKTOP SINGLE-ROW STRIP (md: and above) */}
        <div className="hidden md:flex md:max-lg:flex-wrap items-center justify-between gap-3">
          {/* Left strip: Back/close, Scrolled Chip OR Tabs + Utility links */}
          <div className="flex items-center gap-3 min-w-0 md:max-lg:w-full md:max-lg:flex-wrap">
            <button
              type="button"
              onClick={onBack}
              aria-label="Back to jobs list"
              className="w-9 h-9 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-lg hover:bg-slate-100 text-[#475569] hover:text-[#0F172A] transition-colors cursor-pointer shrink-0 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
            >
              <ArrowLeft className="w-4 h-4" />
            </button>

            {/* When scrolled: compact logo + job title chip in strip */}
            {isScrolled ? (
              <div
                data-testid="scrolled-header-chip"
                className="flex items-center gap-2 min-w-0 max-w-[260px] sm:max-w-[400px] animate-fadeIn"
              >
                <CompanyLogo
                  company={job.company}
                  locked={planLocked}
                  maskSeed={job.id}
                  applyUrl={job.applyUrl}
                  logoUrl={job.logoUrl}
                  companyLogoUrl={job.companyLogoUrl}
                  domain={job.companyDomain}
                  className="w-6 h-6 rounded object-contain p-0.5 border border-[#E2E8F0] bg-white shrink-0"
                />
                <span className="text-xs sm:text-sm font-bold text-[#0F172A] truncate">
                  {job.title}
                </span>
              </div>
            ) : (
              <div data-testid="strip-chips" className="max-md:hidden flex items-center gap-2 min-w-0 flex-wrap">
                {isEarlyApplicant(job) && (
                  <span className="inline-flex items-center h-8 px-3 rounded-lg bg-[#EFF6FF] text-[#1D4ED8] text-[13px] font-medium">Early applicant</span>
                )}
              </div>
            )}
          </div>

          {/* Right strip: Heart, Apply */}
          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onSave}
              aria-label={isSaved ? "Unlike job" : "Save job"}
              className={`w-9 h-9 min-h-[44px] min-w-[44px] flex items-center justify-center rounded-full border transition cursor-pointer ${
                isSaved
                  ? "border-rose-200 bg-rose-50 text-rose-600"
                  : "border-[#E2E8F0] bg-[#F1F5F9] text-[#475569] hover:bg-[#E2E8F0] hover:text-[#0F172A]"
              }`}
            >
              <Heart className={`w-4 h-4 ${isSaved ? "fill-rose-500 text-rose-500" : ""}`} />
            </button>

            {isExpired || job.isExpired ? (
              <button
                type="button"
                disabled
                className="inline-flex items-center gap-1.5 px-5 py-2 min-h-[44px] rounded-full bg-slate-200 text-slate-500 text-xs font-bold transition shadow-none cursor-not-allowed"
              >
                <span>Position Closed</span>
              </button>
            ) : (isUnlocked || planUnknown) && job.applyUrl ? (
              <a
                title={applyLinkTitle(job.applyUrl)}
                href={job.applyUrl}
                target="_blank"
                rel="noopener noreferrer"
                onClick={onApply}
                className="inline-flex items-center gap-1.5 px-5 py-2 min-h-[44px] rounded-full bg-[#d8ff49] hover:bg-[#c6f02e] active:bg-[#b3e019] text-[#1A2E05] text-xs font-bold transition shadow-none focus:outline-none focus:ring-2 focus:ring-[#93C5FD] focus:ring-offset-1 cursor-pointer"
              >
                <span>Apply</span>
                <ExternalLink className="w-3.5 h-3.5" />
              </a>
            ) : (
              <button
                type="button"
                onClick={onApply}
                className="inline-flex items-center gap-1.5 px-5 py-2 min-h-[44px] rounded-full bg-[#d8ff49] hover:bg-[#c6f02e] active:bg-[#b3e019] text-[#1A2E05] text-xs font-bold transition shadow-none focus:outline-none focus:ring-2 focus:ring-[#93C5FD] focus:ring-offset-1 cursor-pointer"
              >
                {!isUnlocked && !planUnknown && <Lock className="w-3.5 h-3.5" />}
                <span>Apply</span>
              </button>
            )}
          </div>
        </div>

        {/* MOBILE SINGLE-ROW STRIP (md:hidden, stays sticky): X left, Overview/Company tabs centered, "..." menu
            right. The menu carries Share/Report/Hide/Applied on mobile; a Share button fills in when no menu renders. */}
        <div data-testid="mobile-sticky-header-strip" className="md:hidden flex items-center justify-between gap-2 min-w-0">
          <button
            type="button"
            onClick={onBack}
            aria-label="Close job details"
            className="w-9 h-9 min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full hover:bg-slate-100 text-[#475569] hover:text-[#0F172A] transition-colors cursor-pointer shrink-0"
          >
            <X className="w-5 h-5" />
          </button>

          <div className="flex items-center gap-1 bg-[#F1F5F9] p-0.5 rounded-lg shrink-0">
            <button
              type="button"
              aria-pressed={activeTab === "overview"}
              onClick={() => {
                setActiveTab("overview");
                window.scrollTo({ top: 0, behavior: "smooth" });
              }}
              className={`text-xs font-semibold py-1 px-2.5 rounded-md transition-colors ${
                activeTab === "overview"
                  ? "text-[#2563EB] bg-white shadow-xs font-bold"
                  : "text-[#64748B] hover:text-[#0F172A]"
              }`}
            >
              Overview
            </button>
            <button
              type="button"
              aria-pressed={activeTab === "company"}
              onClick={() => {
                void openCompanyTab();
              }}
              className={`text-xs font-semibold py-1 px-2.5 rounded-md transition-colors ${
                activeTab === "company"
                  ? "text-[#2563EB] bg-white shadow-xs font-bold"
                  : "text-[#64748B] hover:text-[#0F172A]"
              }`}
            >
              Company
            </button>
          </div>

          <button
            type="button"
            onClick={handleShare}
            data-testid="mobile-header-share-button"
            aria-label="Share position"
            className="w-9 h-9 min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full text-[#475569] hover:bg-slate-100 transition-colors cursor-pointer shrink-0"
          >
            <Share2 className="w-4 h-4" />
          </button>
        </div>
      </div>

      {/* MATCH INSIGHTS & TRACKER PANEL: on mobile it follows the job content (order) so title, compact score and
          description come first; the expanded explanations stay behind its disclosure. Desktop order unchanged. */}
      <JobAiToolsPanel
        className="max-md:order-2 lg:hidden"
        job={job}
        candidate={candidate}
        user={user}
        isPro={isPro}
        diagnostics={isUnlocked ? diagnostics : null}
        isSaved={isSaved}
        isApplied={isApplied}
        trackedStage={trackedStage}
        isUpdatingApplied={isUpdatingApplied}
        onSave={onSave}
        onToggleApplied={onToggleApplied}
      />

      {/* (2) HEADER BODY CARD */}
      <div data-testid="overview-body" className="bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-5 sm:p-4 shadow-none">
        {/* Desktop tab row: Overview / Company on the left, Share / Report issue / Original Job Post on the right. */}
        <div data-testid="overview-tab-row" className="max-md:hidden flex items-center justify-between gap-4 border-b border-[#E2E8F0] -mx-1 px-1 mb-5">
                <div role="tablist" aria-label="Job sections" className="flex items-center gap-6">
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "overview"}
                    onClick={() => {
                    setActiveTab("overview");
                    window.scrollTo({ top: 0, behavior: "smooth" });
                  }}
                    className={`text-[15px] font-semibold transition-colors py-3 border-b-2 -mb-px ${
                      activeTab === "overview"
                        ? "text-[#0F172A] border-[#2563EB]"
                        : "text-[#94A3B8] border-transparent hover:text-[#0F172A]"
                    }`}
                  >
                    Overview
                  </button>
                  <button
                    type="button"
                    role="tab"
                    aria-selected={activeTab === "company"}
                    onClick={() => {
                      void openCompanyTab();
                    }}
                    className={`text-[15px] font-semibold transition-colors py-3 border-b-2 -mb-px ${
                      activeTab === "company"
                        ? "text-[#0F172A] border-[#2563EB]"
                        : "text-[#94A3B8] border-transparent hover:text-[#0F172A]"
                    }`}
                  >
                    Company
                  </button>
                </div>

                {/* Utility actions (Desktop) */}
                <div className="flex items-center gap-1 text-[13px] text-[#64748B] flex-wrap justify-end">
                  <button
                    type="button"
                    onClick={handleShare}
                    data-testid="share-job-button"
                    className="inline-flex items-center gap-1 text-[#475569] hover:text-[#0F172A] transition-colors py-1.5 px-2 rounded hover:bg-slate-100 cursor-pointer min-h-[36px]"
                  >
                    <Share2 className="w-3.5 h-3.5" />
                    <span>{shareStatus === "success" ? "Link copied" : "Share"}</span>
                  </button>

                  <a
                    href={getReportJobMailto(job, !isUnlocked)}
                    data-testid="report-issue-link"
                    className="inline-flex items-center gap-1 text-[#475569] hover:text-[#2563EB] transition-colors py-1.5 px-2 rounded hover:bg-slate-100 min-h-[36px]"
                  >
                    <Flag className="w-3.5 h-3.5" />
                    <span>Report issue</span>
                  </a>

                  {isUnlocked && job.applyUrl && (
                    <a
                      title={applyLinkTitle(job.applyUrl)}
                      href={job.applyUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      className="inline-flex items-center gap-1 text-[#475569] hover:text-[#2563EB] transition-colors py-1.5 px-2 rounded hover:bg-slate-100 min-h-[36px]"
                    >
                      <ExternalLink className="w-3.5 h-3.5" />
                      <span>Linked Job Post</span>
                    </a>
                  )}
                </div>
        </div>

        {/* Mobile action row: 64px rounded logo, Hide (block icon) circle, heart circle, Apply pill. Desktop keeps these in the sticky strip. */}
        <div data-testid="overview-logo-row" className="md:hidden flex flex-wrap items-center gap-x-2.5 gap-y-2">
          <CompanyLogo
            company={job.company}
            locked={planLocked}
            maskSeed={job.id}
            applyUrl={job.applyUrl}
            logoUrl={job.logoUrl}
            companyLogoUrl={job.companyLogoUrl}
            domain={job.companyDomain}
            className="w-16 h-16 rounded-2xl object-contain p-1.5 border border-[#E2E8F0] bg-white shrink-0"
          />
          <div className="flex-1" />
          <button
            type="button"
            onClick={onSave}
            aria-label={isSaved ? "Unlike job" : "Save job"}
            className={`w-10 h-10 min-h-[40px] min-w-[40px] flex items-center justify-center rounded-full border transition cursor-pointer shrink-0 ${
              isSaved
                ? "border-rose-200 bg-rose-50 text-rose-600"
                : "border-[#E2E8F0] bg-white text-[#475569] hover:bg-[#F1F5F9] hover:text-[#0F172A]"
            }`}
          >
            <Heart className={`w-[18px] h-[18px] ${isSaved ? "fill-rose-500 text-rose-500" : ""}`} />
          </button>
          {isExpired || job.isExpired ? (
            <button
              type="button"
              disabled
              className="inline-flex items-center gap-1 px-4 py-2 min-h-[40px] rounded-full bg-slate-200 text-slate-500 text-sm font-bold transition shadow-none cursor-not-allowed shrink-0"
            >
              <span>Closed</span>
            </button>
          ) : (isUnlocked || planUnknown) && job.applyUrl ? (
            <a
              title={applyLinkTitle(job.applyUrl)}
                href={job.applyUrl}
              target="_blank"
              rel="noopener noreferrer"
              onClick={onApply}
              className="inline-flex items-center gap-1 px-5 max-sm:px-3 max-sm:text-[13px] whitespace-nowrap py-2 min-h-[40px] rounded-full bg-[#d8ff49] hover:bg-[#c6f02e] active:bg-[#b3e019] text-[#1A2E05] text-sm font-bold transition shadow-none cursor-pointer shrink-0"
            >
              <span className="sm:hidden">APPLY NOW</span><span className="hidden sm:inline">Apply</span><ArrowUpRight aria-hidden="true" className="w-5 h-5 sm:hidden max-[400px]:hidden" />
            </a>
          ) : (
            <button
              type="button"
              onClick={onApply}
              className="inline-flex items-center gap-1.5 px-5 max-sm:px-3 max-sm:text-[13px] whitespace-nowrap py-2 min-h-[40px] rounded-full bg-[#d8ff49] hover:bg-[#c6f02e] active:bg-[#b3e019] text-[#1A2E05] text-sm font-bold transition shadow-none cursor-pointer shrink-0"
            >
              {!isUnlocked && !planUnknown && <Lock className="w-3.5 h-3.5" />}
              <span className="sm:hidden">APPLY NOW</span><span className="hidden sm:inline">Apply</span><ArrowUpRight aria-hidden="true" className="w-5 h-5 sm:hidden max-[400px]:hidden" />
            </button>
          )}
        </div>

        <div className="max-md:mt-4 flex flex-col lg:flex-row lg:items-start justify-between gap-5">
          {/* Left / Middle: Logo, Company, Title, 2x3 Metadata */}
          <div className="flex-1 min-w-0 space-y-3 md:space-y-3.5">
            <div className="max-md:hidden flex items-center gap-3">
              <CompanyLogo
                company={job.company}
                locked={planLocked}
                maskSeed={job.id}
                applyUrl={job.applyUrl}
                logoUrl={job.logoUrl}
                companyLogoUrl={job.companyLogoUrl}
                domain={job.companyDomain}
                className="w-12 h-12 rounded-xl shrink-0 object-contain p-1 border border-[#E2E8F0] bg-white"
              />
              <div className="min-w-0 flex-1">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className={`text-[14px] text-[#0F172A] font-semibold ${!isUnlocked ? "filter blur-[4.5px] select-none" : ""}`}>
                    {displayCompany(isUnlocked, job.company)}
                  </span>
                  {postedAge ? (
                    <span className="text-[14px] text-[#475569]">
                      <span aria-hidden="true">· </span>{postedAge}
                    </span>
                  ) : null}
                </div>
              </div>
            </div>

            {/* Mobile pills: posted time + category (real data only) */}
            <div className="md:hidden flex flex-wrap items-center gap-2">
              {postedAge ? (
                <span className="inline-flex items-center h-7 px-2.5 rounded-full bg-[#F1F5F9] text-[#334155] text-[12px] font-semibold">
                  {postedAge}
                </span>
              ) : null}
              {job.category && (
                <span className="inline-flex items-center h-7 px-2.5 rounded-full bg-[#EFF6FF] text-[#1D4ED8] text-[12px] font-semibold capitalize">
                  {job.category}
                </span>
              )}
            </div>

            {/* Title */}
            <h1 className="text-[28px] md:text-[22px] font-bold md:font-semibold text-[#0F172A] leading-tight md:leading-snug break-words">
              {job.title}
            </h1>

            {isUnlocked && job.applyUrl && applyDestinationLabel(job.applyUrl) !== UNVERIFIED_APPLY_LABEL && <p data-testid="detail-apply-destination" className="text-xs text-[#64748B] break-words">{applyDestinationLabel(job.applyUrl)}. Initial URL only; employer ownership and redirects are not verified.</p>}

            {isUnlocked && job.applyUrl && feedSourceAttribution(job.applyUrl) && <p data-testid="detail-feed-source" className="text-xs text-[#64748B]">Source: <a href={feedSourceAttribution(job.applyUrl)!.href} target="_blank" rel="noopener" className="underline">{feedSourceAttribution(job.applyUrl)!.name}</a></p>}

            {/* Mobile meta line: company / skill - skill - ... grey tags, single line, real data only */}
            {(job.company || (job.skills && job.skills.length > 0)) && (
              <p className="md:hidden text-[13px] text-[#64748B] truncate">
                <span className={!isUnlocked ? "filter blur-[3.5px] select-none" : ""}>
                  {displayCompany(isUnlocked, job.company)}
                </span>
                {job.skills && job.skills.length > 0 && ` / ${job.skills.join(" · ")}`}
              </p>
            )}

            {/* Mobile fact list: one icon row per fact (location, job type, work model, level, salary). Location and salary
                are listed for everyone; non-Pro sees a blurred placeholder instead of the real value (owner, 5 Dec). Desktop chips/grid match. */}
            <ul data-testid="mobile-job-facts" aria-label="Job details" className="md:hidden flex flex-col gap-2.5">
              {showLocation && <li className="flex items-center gap-2.5 text-[14px] text-[#0F172A] min-w-0">
                <MapPin className="w-4 h-4 text-[#64748B] shrink-0" />
                {canSeeLocation ? (
                  <span className="truncate">{facts.location}</span>
                ) : (
                  <span className="truncate filter blur-[3px] select-none text-[#64748B]" aria-label="Location locked">••••••••••</span>
                )}
              </li>}
              {facts.jobType && (
                <li className="flex items-center gap-2.5 text-[14px] text-[#0F172A] min-w-0">
                  <Briefcase className="w-4 h-4 text-[#64748B] shrink-0" />
                  <span className="truncate">{facts.jobType}</span>
                </li>
              )}
              <li className="flex items-center gap-2.5 text-[14px] text-[#0F172A] min-w-0">
                <Laptop className="w-4 h-4 text-[#64748B] shrink-0" />
                <span className="truncate">
                  {facts.workModel}
                </span>
              </li>
              {facts.level && (
                <li className="flex items-center gap-2.5 text-[14px] text-[#0F172A] min-w-0">
                  <TrendingUp className="w-4 h-4 text-[#64748B] shrink-0" />
                  <span className="truncate">{facts.level}</span>
                </li>
              )}
              {facts.experience && (
                <li className="flex items-center gap-2.5 text-[14px] text-[#0F172A] min-w-0">
                  <Calendar className="w-4 h-4 text-[#64748B] shrink-0" />
                  <span className="truncate">{facts.experience}</span>
                </li>
              )}
              {!hidePlanSlots && <li data-testid="mobile-job-salary" className="flex items-center gap-2.5 text-[14px] text-[#0F172A] min-w-0">
                <DollarSign className="w-4 h-4 text-[#166534] shrink-0" />
                {canSeeSalary ? (
                  <span className="whitespace-normal break-words min-w-0">
                    {facts.salary}
                  </span>
                ) : (
                  <span className="filter blur-[3px] select-none text-[#64748B]" aria-label="Salary locked">••••••••</span>
                )}
              </li>}
            </ul>

            <div data-testid="overview-chips" className="max-md:hidden lg:hidden flex flex-wrap items-center gap-2 pt-1 pb-1">
              {facts.level && (
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#F1F5F9] text-[#334155] text-xs font-semibold">
                  <TrendingUp className="w-3.5 h-3.5 text-[#64748B]" />
                  <span>{facts.level}</span>
                </div>
              )}
              {job.category && (
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#EFF6FF] text-[#1D4ED8] text-xs font-semibold capitalize">
                  <Briefcase className="w-3.5 h-3.5 text-[#2563EB]" />
                  <span>{job.category}</span>
                </div>
              )}
              {facts.jobType && (
                <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#F1F5F9] text-[#334155] text-xs font-semibold">
                  <Clock className="w-3.5 h-3.5 text-[#64748B]" />
                  <span>{facts.jobType}</span>
                </div>
              )}
              <div className="inline-flex items-center gap-1.5 px-3 py-1 rounded-full bg-[#F1F5F9] text-[#334155] text-xs font-semibold">
                <Globe className="w-3.5 h-3.5 text-[#64748B]" />
                <span>{job.remoteScope || (job.remote ? "Remote (Worldwide)" : "On-site")}</span>
              </div>
            </div>

            {/* Metadata in 2 columns x 3 rows with small icons (only the ones that exist!) */}
            <div className="max-md:hidden grid grid-cols-[repeat(auto-fit,minmax(150px,1fr))] gap-x-8 gap-y-2 pt-1 text-[14px]">
              {/* Col 1: job type, work model */}
              <div className="space-y-2">
                {showLocation && <div className="flex items-center gap-2 min-w-0 py-0.5 text-[#0F172A]">
                  <MapPin className="w-4 h-4 text-[#0F172A] shrink-0" />
                  {canSeeLocation ? (
                    <span className="min-w-0 break-words">{facts.location}</span>
                  ) : (
                    <span className="min-w-0 break-words filter blur-[3px] select-none text-[#64748B]" aria-label="Location locked">••••••••••</span>
                  )}
                </div>}

                {facts.jobType && (
                  <div className="flex items-center gap-2 min-w-0 py-0.5 text-[#0F172A]">
                    <Briefcase className="w-4 h-4 text-[#0F172A] shrink-0" />
                    <span className="min-w-0 break-words">{facts.jobType}</span>
                  </div>
                )}

                <div className="flex items-center gap-2 min-w-0 py-0.5 text-[#0F172A]">
                  <Laptop className="w-4 h-4 text-[#0F172A] shrink-0" />
                  <span className="min-w-0 break-words">{facts.workModel}</span>
                </div>
              </div>

              {/* Col 2: level, experience */}
              <div className="space-y-2">
                {facts.level && (
                  <div className="flex items-center gap-2 min-w-0 py-0.5 text-[#0F172A]">
                    <TrendingUp className="w-4 h-4 text-[#0F172A] shrink-0" />
                    <span className="min-w-0 break-words">{facts.level}</span>
                  </div>
                )}

                {!hidePlanSlots && canSeeSalary && (
                  <div
                    className="flex items-center gap-2 min-w-0 py-0.5 text-[#0F172A]"
                    title={job.salary_original && job.salary_original !== job.salary ? `Original: ${job.salary_original}` : undefined}
                  >
                    <DollarSign className="w-4 h-4 text-[#166534] shrink-0" />
                    <span className="min-w-0 break-words">{facts.salary}</span>
                    {job.salary_original && job.salary_original !== job.salary && (
                      <span className="text-xs text-[#64748B] break-words">({job.salary_original})</span>
                    )}
                  </div>
                )}

                {!hidePlanSlots && !canSeeSalary && (
                  <div className="flex items-center gap-2 min-w-0 py-0.5 text-[#0F172A]">
                    <DollarSign className="w-4 h-4 text-[#166534] shrink-0" />
                    <span className="min-w-0 break-words filter blur-[3px] select-none text-[#64748B]" aria-label="Salary locked">••••••••</span>
                  </div>
                )}

                {facts.experience && (
                  <div className="flex items-center gap-2 min-w-0 py-0.5 text-[#0F172A]">
                    <Calendar className="w-4 h-4 text-[#0F172A] shrink-0" />
                    <span className="min-w-0 break-words">{facts.experience}</span>
                  </div>
                )}
              </div>
            </div>
          </div>

          {/* Right: Match card on the right with total % and sub-scores (Desktop) */}
          {!scoreSuppressed && <div className="hidden lg:block w-[280px] shrink-0">
            {scoreState === "ready" && hasComputedScore ? (
              <div data-testid="desktop-match-score" className="p-1.5 rounded-[18px] bg-gradient-to-b from-[#DBEAFE] to-[#EFF6FF] ring-1 ring-[#BFDBFE]">
                <div className="flex items-end justify-between gap-3 px-3.5 pt-3 pb-3">
                  <div className="text-[34px] font-bold text-[#0F172A] leading-none tabular-nums">
                    {formatWholeNumber(matchScore)}<span className="text-[18px] font-normal text-[#334155]">%</span>
                  </div>
                  <span className="text-[12px] font-bold text-[#1E3A8A] uppercase tracking-wide pb-1">{matchLabel}</span>
                </div>
                {/* Owner, 21 Dec (option (a) with a stated floor): when the number is the display minimum rather than the
                    measured sum, the panel says so, so the bars under it can honestly add up to less. */}
                {job.matchBreakdown?.floorApplied === true ? (
                  <div data-testid="desktop-match-score-floor" className="px-3.5 -mt-2 pb-2 text-[10px] font-semibold uppercase tracking-wider text-[#64748B]">minimum</div>
                ) : null}

                {/* Sub-scores: label + % + bar (PC only). Bars read the same diagnostics.breakdown
                    sub-scores as the numbers; locked users keep the masked value and an empty track,
                    so no score leaks through a width. */}
                {prefParts ? (
                  prefPartsHaveEvidence ? (
                  <div data-testid="desktop-pref-subscores" className="rounded-[14px] bg-white px-3.5 py-3 space-y-2.5 text-[13px]">
                    {/* Owner, 14 Dec (second shape): the four parts the number is made of, in the same order as the
                        phone's tiles - Skills, Experience, Seniority, Industry - and all four, every time. The 13 Dec
                        rule that drew only the three biggest contributors belonged to the six-part score and died with
                        it: under it this card dropped whichever part scored lowest, so the reader saw the number and
                        three quarters of its explanation, and the part they most needed to understand was the missing
                        one. A part the job does not state keeps its row and says so in words. */}
                    {prefParts.map((part) => <SubScoreBar key={part.label} label={part.label} value={part.value} isUnlocked unknownLabel={(part as any).unknownLabel} valueText={(part as any).valueText} note={(part as any).note} credited={(part as any).credited} />)}
                  </div>
                  ) : (
                    // Owner, 13 Dec: the number stays, the contradiction goes. Five empty bars under a total read as an
                    // invented number, so instead of the bars the panel says what the score is actually based on.
                    <p data-testid="desktop-score-basis" className="rounded-[14px] bg-white px-3.5 py-3 text-[12px] text-[#475569] leading-snug">
                      {scoreBasisLine(matchScore)}
                    </p>
                  )
                ) : (
                  <div className="rounded-[14px] bg-white px-3.5 py-3 space-y-2.5 text-[13px]">
                    <SubScoreBar label="Experience Level" value={expSubScore} isUnlocked={isUnlocked} />
                    <SubScoreBar label="Skill" value={skillSubScore} isUnlocked={isUnlocked} />
                    {/* Third named part (owner, 13 Dec). It reads Company type, not the industry wording: the data
                        is the employer's four-bucket type, and calling it by the other name would put a real number under a name
                        that describes something else. Unknown - not 0 - when the row carries no company category. */}
                    <SubScoreBar
                      label="Company type"
                      value={companyTypeFit(job.company_category, preferredCompanyTypes).score}
                      isUnlocked={isUnlocked}
                      unknownLabel="Unknown"
                    />
                    <SubScoreBar label="Role Match" value={roleSubScore} isUnlocked={isUnlocked} />
                  </div>
                )}
                {showResumeNudge && (
                  <MatchScorePrompt state={resumeState === "unconfirmed" ? "unconfirmed" : "none"} testId="desktop-match-resume-nudge" className="px-3.5 pt-1" />
                )}
              </div>
            ) : scoreState === "none" ? (
              <Link
                href="/resume"
                data-testid="desktop-match-resume-prompt"
                className="block p-4 rounded-[18px] bg-gradient-to-b from-[#EFF6FF] to-white ring-1 ring-[#BFDBFE] hover:ring-[#93C5FD] transition-colors text-left space-y-2 group/cta"
              >
                <div className="flex items-center gap-2 text-xs font-bold text-[#1D4ED8]">
                  <Sparkles className="w-4 h-4 text-blue-600" />
                  <span>Upload your resume to get the score</span>
                </div>
                <p className="text-[11px] text-[#475569] leading-snug">
                  The score is your resume against this job - skills, experience, seniority and industry. Without a
                  resume there is nothing to score.
                </p>
              </Link>
            ) : (
              <MatchScorePrompt state={scoreState === "ready" ? "unavailable" : scoreState} testId="desktop-match-state" className="p-4 rounded-[18px] bg-gradient-to-b from-[#EFF6FF] to-white ring-1 ring-[#BFDBFE]" />
            )}
          </div>}
        </div>
        {/* Owner, 15 Dec: no visible label for a widened row, on the detail either. The reason stays in the payload
            (`relaxed`, per-row tierProvenance); it is simply not printed. */}

        {/* Match score below desktop (phones + tablets): heading, four tiles in one row (overall highlighted with its
            match label, then Experience Level, Skill and Role Match). Numbers only with real diagnostics. */}
        {!scoreSuppressed && (scoreState === "ready" ? (
          <>
          {prefParts && prefPartsHaveEvidence ? (
            <PrefMatchScore
              testId="mobile-pref-score"
              className="lg:hidden mt-4 sm:mt-3 pt-4 border-t border-[#E2E8F0]"
              matchLabel={matchLabel}
              overall={matchScore}
              parts={prefParts}
              floored={job.matchBreakdown?.floorApplied === true}
            />
          ) : prefParts ? (
            // Same row, same explanation: the phone prints the ring's number and the same basis sentence the desktop
            // does, rather than a second, different story built from the fit sub-scores (owner, 13 Dec).
            <section data-testid="mobile-score-basis" className="lg:hidden mt-4 sm:mt-3 pt-4 border-t border-[#E2E8F0] space-y-1.5">
              <div className="flex items-baseline gap-1 text-[#0F172A]">
                <span className="font-black text-[26px] tabular-nums">{formatWholeNumber(matchScore)}</span>
                <span className="text-[12px] font-semibold text-[#475569]">%</span>
                <span className="ml-1 text-[11px] font-bold uppercase tracking-wide text-[#1E3A8A]">{matchLabel}</span>
              </div>
              <p className="text-[12px] text-[#475569] leading-snug">{scoreBasisLine(matchScore)}</p>
              {job.matchBreakdown?.floorApplied === true ? <FloorMark testId="mobile-floor-mark" /> : null}
            </section>
          ) : (
          <MatchScoreTiles
            testId="mobile-match-score"
            className="lg:hidden mt-4 sm:mt-3 pt-4 border-t border-[#E2E8F0]"
            isUnlocked={isUnlocked}
            matchLabel={matchLabel}
            floored={job.matchBreakdown?.floorApplied === true}
            tiles={[
              { label: "Overall", value: matchScore, overall: true },
              { label: "Experience Level", value: expSubScore },
              { label: "Skill", value: skillSubScore },
              { label: "Role Match", value: roleSubScore },
            ]}
          />
          )}
          {showResumeNudge && (
            <MatchScorePrompt state={resumeState === "unconfirmed" ? "unconfirmed" : "none"} testId="mobile-match-resume-nudge" className="lg:hidden mt-1" />
          )}
          </>
        ) : (
          <MatchScorePrompt
            state={scoreState}
            testId="mobile-match-resume-prompt"
            className="lg:hidden mt-4 sm:mt-3 pt-3 border-t border-[#E2E8F0]"
          />
        ))}
      </div>

      {/* (3) CONTENT ORDER & (4) RIGHT RAIL */}
      <div className="grid grid-cols-1 lg:grid-cols-12 gap-5 items-start max-md:order-1">
        {/* Left Column: Short summary + tags, Responsibilities, Qualification, Benefits, Company */}
        <div className={`${job.trackerNotes ? "lg:col-span-7" : "lg:col-span-12"} space-y-4 min-w-0`}>
          {/* A read that did not answer is not a lock (28 Dec 2026). The sentence is the one the per-job route already
              uses for the same fact - we could not check the plan - so nothing new enters the product, and the fields
              above are NOT blurred: the list gave this reader their own values and no read contradicted them. */}
          {job.proCheckFailed && !job.proUnlockError && (
            <div
              data-testid="pro-check-failed-banner"
              role="alert"
              className="p-4 rounded-[14px] border border-[#E2E8F0] bg-[#F8FAFC] flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-left"
            >
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 bg-[#EFF6FF] border border-[#BFDBFE] text-[#2563EB]">
                  <RotateCw className="w-4 h-4" />
                </div>
                <div className="text-sm font-semibold text-[#0F172A]">
                  We could not check your plan just now. Please try again.
                </div>
              </div>
              {onRetryUnlock && (
                <button
                  type="button"
                  data-testid="pro-check-retry-btn"
                  onClick={onRetryUnlock}
                  disabled={isRetryingUnlock}
                  className="px-3.5 py-1.5 min-h-[36px] rounded-full text-xs font-semibold border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-[#0F172A] transition cursor-pointer flex items-center gap-1.5 shrink-0 self-end sm:self-center"
                >
                  <RotateCw className={`w-3.5 h-3.5 ${isRetryingUnlock ? "animate-spin" : ""}`} />
                  <span>{isRetryingUnlock ? "Retrying..." : "Retry"}</span>
                </button>
              )}
            </div>
          )}

          {/* Pro Unlock Error Retry Banner */}
          {job.proUnlockError && (
            <div
              data-testid="pro-unlock-error-banner"
              role="alert"
              className="p-4 rounded-[14px] border border-[#E2E8F0] bg-[#F8FAFC] flex flex-col sm:flex-row items-start sm:items-center justify-between gap-3 text-left"
            >
              <div className="flex items-center gap-2.5">
                <div className="w-8 h-8 rounded-full flex items-center justify-center shrink-0 bg-[#EFF6FF] border border-[#BFDBFE] text-[#2563EB]">
                  <Lock className="w-4 h-4" />
                </div>
                <div className="text-sm font-semibold text-[#0F172A]">
                  {onRetryUnlock ? "Details are locked. Retry" : "Details are locked."}
                </div>
              </div>

              {onRetryUnlock && (
                <button
                  type="button"
                  data-testid="pro-unlock-retry-btn"
                  onClick={onRetryUnlock}
                  disabled={isRetryingUnlock}
                  className="px-3.5 py-1.5 min-h-[36px] rounded-full text-xs font-semibold border border-[#CBD5E1] bg-white hover:bg-[#F1F5F9] text-[#0F172A] transition cursor-pointer flex items-center gap-1.5 shrink-0 self-end sm:self-center"
                >
                  <RotateCw className={`w-3.5 h-3.5 ${isRetryingUnlock ? "animate-spin" : ""}`} />
                  <span>{isRetryingUnlock ? "Retrying..." : "Retry"}</span>
                </button>
              )}
            </div>
          )}

          {/* 1. Short summary + tags Card */}
          <div className="bg-white max-md:bg-[#F1F5F9] rounded-[16px] ring-1 ring-[#E2E8F0] max-md:ring-0 p-5 sm:p-6 shadow-none space-y-3.5">
            <h2 className="max-md:hidden text-[18px] font-bold text-[#0F172A]">Job description</h2>
            <p className={`md:hidden text-[15px] font-bold text-[#0F172A] ${!isUnlocked ? "filter blur-[3.5px] select-none" : ""}`}>
              {displayCompany(isUnlocked, job.company)}
            </p>
            {job.description ? (
              <div className="text-[15px] leading-[24px] text-[#0F172A] max-w-[720px] whitespace-pre-wrap break-words">
                {jobDescriptionText(job.description)}
              </div>
            ) : readsDescriptions && descriptionLoading && !descriptionSettled ? (
              <div data-testid="detail-description-loading" role="status" aria-label="Loading job description" className="space-y-3 max-w-[720px] animate-pulse">
                <div className="w-full h-4 bg-slate-100 rounded" />
                <div className="w-5/6 h-4 bg-slate-100 rounded" />
                <div className="w-4/6 h-4 bg-slate-100 rounded" />
              </div>
            ) : readsDescriptions ? (
              // Row 256, then row 334. This block used to print "This posting didn't include a description" for every
              // Pro row without a body, which is a claim about the source made on evidence that was only ever about us:
              // a failed read and a posting that genuinely carries no text arrived here identically. The server now
              // sends the state, so the two are worded for what they are. `empty` still only means "nothing in what we
              // store" - the stronger sentence needs a stored per-row fetch result (row 335), and is not made here.
              <div
                data-testid={descriptionUnavailable ? "detail-description-unavailable" : "detail-description-absent"}
                className="text-[#475569] text-[15px] leading-[24px] space-y-1"
              >
                <p>
                  {descriptionUnavailable
                    ? "We couldn't load this posting's description just now."
                    : descriptionState === "empty"
                      ? "No description is stored for this posting."
                      : "This posting didn't include a description."}
                </p>
                {isUnlocked && job.applyUrl ? (
                  <p>
                    The complete details and application instructions are on{" "}
                    <a
                      href={job.applyUrl}
                      target="_blank"
                      rel="noopener noreferrer"
                      title={applyLinkTitle(job.applyUrl)}
                      className="text-[#2563EB] underline"
                    >
                      the linked posting
                    </a>
                    .
                  </p>
                ) : null}
              </div>
            ) : (
              // The same sentence used to cover this state too, and it is not the same state: the server never sends a
              // description to a non-Pro reader (service.ts:628 gates the field), so on Free and guest every posting
              // reached this block and was described as if its text lived somewhere else. Name the plan instead.
              <p data-testid="detail-description-plan" className="text-[#475569] text-[15px] leading-[24px]">
                Job descriptions are part of Pro.
              </p>
            )}

            {/* Tags row: category & skills */}
            {((job.skills && job.skills.length > 0) || job.category) && (
              <div className="flex flex-wrap items-center gap-1.5 pt-3 border-t border-[#E2E8F0]">
                {job.category && (
                  <span className="text-[12px] font-semibold px-2.5 py-1 rounded-full bg-slate-100 text-[#334155] capitalize">
                    {job.category}
                  </span>
                )}
                {job.skills &&
                  job.skills.map((skill) => (
                    <span
                      key={skill}
                      className="text-[12px] font-medium px-2.5 py-1 rounded-full bg-[#EFF6FF] text-[#1E40AF]"
                    >
                      {skill}
                    </span>
                  ))}
              </div>
            )}
          </div>

          {/* 2. Responsibilities (only if data exists) */}
          {responsibilitiesList.length > 0 && (
            <div className="bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-5 sm:p-4 shadow-none space-y-3">
              <h2 className="text-[18px] font-bold text-[#0F172A]">Responsibilities</h2>
              <ul className="space-y-2 max-w-[720px] text-[15px] leading-[24px] text-[#0F172A]">
                {responsibilitiesList.map((resp, idx) => (
                  <li key={idx} className="flex items-start gap-2.5">
                    <span className="text-[#2563EB] font-bold select-none">•</span>
                    <span className="flex-1 break-words">{resp}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* 3. Qualification (Required, Preferred) (only if data exists) */}
          {(requirementsList.length > 0 || preferredList.length > 0) && (
            <div className="bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-5 sm:p-4 shadow-none space-y-4 sm:space-y-3">
              <h2 className="text-[18px] font-bold text-[#0F172A]">Qualifications</h2>

              {requirementsList.length > 0 && (
                <div className="space-y-2">
                  {preferredList.length > 0 && (
                    <div className="text-xs font-bold text-[#475569] uppercase tracking-wider">
                      Required
                    </div>
                  )}
                  <ul className="space-y-2 max-w-[720px] text-[15px] leading-[24px] text-[#0F172A]">
                    {requirementsList.map((req, idx) => {
                      const check = requirementChecks?.[idx];
                      const mark = check?.verdict === "match" ? "✓" : check?.verdict === "gap" ? "✗" : "•";
                      const tone =
                        check?.verdict === "match" ? "text-[#166534]"
                          : check?.verdict === "gap" ? "text-[#B91C1C]"
                            : "text-[#2563EB]";
                      return (
                        <li key={idx} className="flex items-start gap-2.5" data-testid="job-requirement" data-verdict={check?.verdict ?? "unknown"}>
                          <span
                            className={`${tone} font-bold select-none`}
                            title={check?.verdict === "gap" && check.missing.length ? `Not on your resume: ${check.missing.join(", ")}` : undefined}
                          >
                            {mark}
                          </span>
                          <span className="flex-1 break-words">{req}</span>
                        </li>
                      );
                    })}
                  </ul>
                </div>
              )}

              {preferredList.length > 0 && (
                <div className="space-y-2 pt-2 border-t border-[#E2E8F0]">
                  <div className="text-xs font-bold text-[#475569] uppercase tracking-wider">
                    Preferred
                  </div>
                  <ul className="space-y-2 max-w-[720px] text-[15px] leading-[24px] text-[#0F172A]">
                    {preferredList.map((pref, idx) => (
                      <li key={idx} className="flex items-start gap-2.5">
                        <span className="text-[#64748B] font-bold select-none">•</span>
                        <span className="flex-1 break-words">{pref}</span>
                      </li>
                    ))}
                  </ul>
                </div>
              )}
            </div>
          )}

          {/* 4. Benefits (only if data exists) */}
          {benefitsList.length > 0 && (
            <div className="bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-5 sm:p-4 shadow-none space-y-3">
              <h2 className="text-[18px] font-bold text-[#0F172A]">Benefits</h2>
              <ul className="space-y-2 max-w-[720px] text-[15px] leading-[24px] text-[#0F172A]">
                {benefitsList.map((ben, idx) => (
                  <li key={idx} className="flex items-start gap-2.5">
                    <span className="text-[#166534] font-bold select-none">✓</span>
                    <span className="flex-1 break-words">{ben}</span>
                  </li>
                ))}
              </ul>
            </div>
          )}

          {/* Education / Languages: only when the description has an explicit headed bullet list; never inferred. */}
          {([["Education", educationList], ["Languages", languagesList]] as const).map(([title, list]) =>
            list.length > 0 ? (
              <div key={title} data-testid={`job-${title.toLowerCase()}-section`} className="bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-5 sm:p-4 shadow-none space-y-3">
                <h2 className="text-[18px] font-bold text-[#0F172A]">{title}</h2>
                <ul className="space-y-2 max-w-[720px] text-[15px] leading-[24px] text-[#0F172A]">
                  {list.map((item, idx) => (
                    <li key={idx} className="flex items-start gap-2.5">
                      <span className="text-[#166534] font-bold select-none">✓</span>
                      <span className="flex-1 break-words">{item}</span>
                    </li>
                  ))}
                </ul>
              </div>
            ) : null
          )}

          {/* 5. Company facts and related listings use the existing card style. */}
          {/* The global floating back-to-top button would sit over Company content on phones. */}
          {activeTab === "company" && <style>{`@media (max-width: 767px) { button[data-floating-back-to-top] { display: none; } }`}</style>}
          <div
            id="company-section"
            className="scroll-mt-44 md:scroll-mt-36 bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-5 sm:p-4 shadow-none space-y-4 sm:space-y-3"
          >
            <h2 className="text-[18px] font-bold text-[#0F172A]">Company</h2>
            {/* Live walk, 23 Dec: on a masked posting a Free reader was told "Company details are not available for
                this posting" - which blames the posting for the reader's plan, about data we hold and show on Pro. The
                gate is the plan, so the sentence names the plan, in the same shape as "Job descriptions are part of
                Pro." on this page. */}
            {planLocked ? <p role="status" data-testid="company-details-no-company" className="text-[11px] text-[#64748B]">Company details are part of Pro.</p> : !hasCompanyRecord ? <p role="status" data-testid="company-details-no-company" className="text-[11px] text-[#64748B]">Company details are not available for this posting.</p> : companyProfile && !hasCompanyDetails ? <p role="status" className="text-[11px] text-[#64748B]">Company details are not available yet.</p> : companyProfile?.freshness && companyProfile.freshness !== "fresh" && <p role="status" className="text-[11px] text-[#64748B]">{companyProfile.freshness === "conflict" ? "Some company details have conflicting sources; the previously verified value is shown." : "Company details may be out of date."}</p>}

            <div className="flex items-start gap-3.5">
              <CompanyLogo
                company={job.company}
                locked={planLocked}
                maskSeed={job.id}
                applyUrl={job.applyUrl}
                logoUrl={job.logoUrl}
                companyLogoUrl={job.companyLogoUrl}
                domain={job.companyDomain}
                className="w-12 h-12 rounded-xl shrink-0 object-contain p-1 border border-[#E2E8F0] bg-white"
              />
              <div className="space-y-1 min-w-0 flex-1">
                <div className="font-bold text-[16px] text-[#0F172A] truncate">
                  <span className={!isUnlocked ? "filter blur-[4.5px] select-none" : ""}>
                    {displayCompany(isUnlocked, job.company)}
                  </span>
                </div>
              </div>
            </div>

            {companyFact("overview") && (
              <div className="space-y-1">
                <p className="text-xs sm:text-[13px] text-[#475569] leading-relaxed">{companyFact("overview")?.value}</p>
                <a href={companyFact("overview")?.sourceUrl} target="_blank" rel="noopener noreferrer" className="text-[10px] text-[#64748B] hover:underline">{companySourceLabel(companyFact("overview")?.sourceUrl, companyFact("overview")?.sourceKind)} · checked {new Date(companyFact("overview")!.retrievedAt).toLocaleDateString()}</a>
              </div>
            )}

            {(companyFact("founded_year") || companyFact("headquarters") || companyFact("employee_count_range") || companyFact("website")) && (
              <div className="grid grid-cols-2 sm:grid-cols-4 gap-3 pt-3 border-t border-[#E2E8F0] text-xs">
                {(["founded_year", "headquarters", "employee_count_range", "website"] as const).map((key) => {
                  const fact = companyFact(key);
                  if (!fact) return null;
                  const value = key === "website" ? sanitizedWebsite : fact.value;
                  if (!value) return null;
                  return <div key={key} className="space-y-0.5 min-w-0"><div className="text-[#94A3B8]">{factLabel[key]}</div>{key === "website" ? <a href={value} target="_blank" rel="noopener noreferrer" title={websiteHost || value} className="font-semibold text-[#2563EB] hover:underline break-words block">{websiteHost || value}</a> : <div className="font-semibold text-[#0F172A] break-words">{value}</div>}<a href={fact.sourceUrl} target="_blank" rel="noopener noreferrer" className="text-[10px] text-[#64748B] hover:underline">Source · {new Date(fact.retrievedAt).toLocaleDateString()}</a>{fact.conflict && <a href={fact.conflict.sourceUrl} target="_blank" rel="noopener noreferrer" className="block text-[10px] text-[#64748B] hover:underline">Conflicting report · {fact.conflict.value}</a>}</div>;
                })}
              </div>
            )}

            {(companyFact("linkedin_url") || companyFact("twitter_url")) && <div className="flex flex-wrap gap-x-4 gap-y-2 text-xs">{(["linkedin_url", "twitter_url"] as const).map((key) => { const fact = companyFact(key); const href = fact && sanitizeExternalUrl(fact.value); return href ? <a key={key} href={href} target="_blank" rel="noopener noreferrer" className="font-semibold text-[#2563EB] hover:underline">{factLabel[key]}<span className="block text-[10px] text-[#64748B] font-normal">{companySourceLabel(fact.sourceUrl, fact.sourceKind)} · {new Date(fact.retrievedAt).toLocaleDateString()}</span></a> : null; })}</div>}

            {companyProfile?.leadership.length ? <div className="pt-3 border-t border-[#E2E8F0] space-y-2"><h3 className="text-sm font-bold text-[#0F172A]">Leadership</h3>{companyProfile.leadership.map((leader) => <div key={leader.id} className="text-xs"><span className="font-semibold text-[#0F172A]">{leader.name}</span><span className="text-[#475569]"> · {leader.role}{leader.roleAsOf ? ` (as of ${new Date(leader.roleAsOf).toLocaleDateString()})` : ""}</span><div><a href={leader.sourceUrl} target="_blank" rel="noopener noreferrer" className="text-[10px] text-[#64748B] hover:underline">{companySourceLabel(leader.sourceUrl)} · checked {new Date(leader.retrievedAt).toLocaleDateString()}</a></div></div>)}</div> : null}

            {companyProfile?.news.length ? <div className="pt-3 border-t border-[#E2E8F0] space-y-2"><h3 className="text-sm font-bold text-[#0F172A]">Company news</h3>{companyProfile.news.map((item) => <div key={item.id} className="text-xs"><a href={item.sourceUrl} target="_blank" rel="noopener noreferrer" className="font-semibold text-[#2563EB] hover:underline break-words">{item.headline}</a><div className="text-[10px] text-[#64748B]">{new Date(item.publishedAt).toLocaleDateString()}</div>{item.excerpt && <p className="mt-0.5 text-[#475569] break-words">{item.excerpt}</p>}</div>)}</div> : null}

            <div className="hidden sm:block pt-3 border-t border-[#E2E8F0] space-y-2" data-testid="company-other-jobs">
              <h3 className="text-sm font-bold text-[#0F172A]">Other open jobs at {isUnlocked ? job.company : "this employer"}</h3>
              {/* Same walk, and the sharper case: on Pro the same employer's section renders five real jobs, so
                  "unavailable for this employer" was false about someone else's data - not merely vague. The plan is
                  the reason the section is empty here, and the sentence says so. */}
              {planLocked ? <p role="status" className="text-xs text-[#64748B]">Other open jobs at this company are part of Pro.</p> : companyProfileLoading && !companyProfileSettled ? <p role="status" className="text-xs text-[#64748B]">Loading company jobs…</p> : companyProfileLoading ? <p role="status" data-testid="company-jobs-unavailable" className="text-xs text-[#64748B]">Company jobs are unavailable right now.</p> : companyProfile?.jobs.status === "error" ? <p role="status" className="text-xs text-[#64748B]">Company jobs could not be loaded.</p> : companyProfile?.jobs.status === "ready" && companyProfile.jobs.jobs.length === 0 ? <p className="text-xs text-[#64748B]">No other open jobs found.</p> : companyProfile?.jobs.status === "ready" ? companyProfile.jobs.jobs.map((companyJob) => <button key={companyJob.id} type="button" onClick={() => onSelectJob?.({ ...job, ...companyJob, postedAt: companyJob.postedAt || undefined, date: companyJob.postedAt || "", salary: "", category: job.category, remote: false, country: "", type: job.type, directSource: true, applyUrl: "", description: "", skills: [], companyId: companyProfile.companyId, company_id: companyProfile.companyId, companyProfile: undefined, matchScore: null })} className="w-full min-w-0 text-left p-3 rounded-xl border border-[#E2E8F0] hover:border-[#93C5FD] hover:bg-[#EFF6FF] transition flex items-start gap-3 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"><div className="min-w-0 flex-1"><div className="text-xs font-bold text-[#0F172A] break-words">{companyJob.title}</div></div></button>) : <p className="text-xs text-[#64748B]">Company jobs are unavailable for this employer.</p>}
            </div>

            {/* Secondary report issue link */}
            <div className="pt-3 border-t border-[#E2E8F0] flex items-center justify-between text-xs text-[#64748B]">
              <span>Notice an issue with this job posting?</span>
              <a
                href={getReportJobMailto(job, !isUnlocked)}
                data-testid="report-issue-detail-link"
                className="font-semibold text-[#2563EB] hover:underline cursor-pointer"
              >
                Report issue
              </a>
            </div>
          </div>
        </div>

        {/* (4) RIGHT RAIL: beside the content on desktop; below it on mobile/tablet so Similar jobs and private
            notes are never lost (CM mobile item 20). Renders nothing when neither exists. */}
        <div className={`lg:col-span-5 space-y-3 min-w-0 empty:hidden ${job.trackerNotes ? "" : "lg:hidden"}`}>
          {/* AI tool entry cards (resume tailoring, Interview Pack, Skill What-If) are intentionally
              not offered outside the landing page. */}

          {/* Card 2: Similar jobs Card (only when similar jobs exist) */}
          {similarJobs && similarJobs.length > 0 && (
            <div data-testid="similar-jobs-inline" className="lg:hidden bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-4 shadow-none space-y-3">
              <h2 className="text-[16px] font-bold text-[#0F172A]">Similar jobs</h2>
              <div className="space-y-2.5">
                {similarJobs.slice(0, 5).map((simJob) => (
                  <button
                    key={simJob.id}
                    type="button"
                    onClick={() => onSelectJob && onSelectJob(simJob)}
                    className="w-full text-left p-3 rounded-xl border border-[#E2E8F0] hover:border-[#93C5FD] hover:bg-[#EFF6FF] transition flex items-start gap-3 cursor-pointer group"
                  >
                    <CompanyLogo
                      company={simJob.company}
                      locked={planLocked}
                      maskSeed={simJob.id}
                      applyUrl={simJob.applyUrl}
                      logoUrl={simJob.logoUrl}
                      companyLogoUrl={simJob.companyLogoUrl}
                      domain={simJob.companyDomain}
                      onUnresolved={isUnlocked && onSimilarLogoUnresolved ? () => onSimilarLogoUnresolved(simJob.id) : undefined}
                      className="w-9 h-9 rounded-lg shrink-0 object-contain p-1 border border-[#E2E8F0] bg-white"
                    />
                    <div className="min-w-0 flex-1">
                      <div className="text-xs font-bold text-[#0F172A] group-hover:text-[#1D4ED8] truncate">
                        {simJob.title}
                      </div>
                      <div className="text-[11px] text-[#475569] truncate">
                        {displayCompany(isUnlocked, simJob.company)}
                      </div>
                    </div>
                  </button>
                ))}
              </div>
            </div>
          )}

          {/* Card 3: Your Notes Card (only if private notes exist) */}
          {job.trackerNotes && (
            <div
              data-testid="tracker-notes-panel"
              className="bg-[#F8FAFC] rounded-[16px] ring-1 ring-[#E2E8F0] p-4 shadow-none space-y-2.5"
            >
              <div className="flex items-center gap-2 text-[#0F172A]">
                <FileText className="w-4 h-4 text-[#2563EB]" />
                <h3 className="text-sm font-bold">Your notes</h3>
              </div>
              <p className="text-[13px] leading-relaxed text-[#334155] whitespace-pre-wrap break-words">
                {job.trackerNotes}
              </p>
              <span className="inline-block text-[11px] text-[#64748B]">
                Private to your account — never shared with employers or external services.
              </span>
            </div>
          )}
        </div>
      </div>

    </div>
    {/* Laptop-only right sidebar (replaces the AI Tools column): real similar jobs, same click behaviour. */}
    <aside
      data-testid="similar-jobs-sidebar"
      aria-label="Job tools and similar jobs"
      className="hidden lg:block w-[320px] shrink-0 sticky top-[72px] self-start max-h-[calc(100vh-88px)] overflow-y-auto pb-6 space-y-4"
    >
      {/* Desktop Save / Applied (same handlers as the hidden panel, so tracking stays available at laptop width). */}
      <div data-testid="desktop-tracker" className="flex items-center gap-2">
        <button
          type="button"
          onClick={onSave}
          data-testid="desktop-save-button"
          aria-pressed={isSaved}
          aria-label={isSaved ? "Remove from saved jobs" : "Save job"}
          className={`inline-flex flex-1 items-center justify-center gap-1.5 px-3 py-2 rounded-full text-[13px] font-semibold border transition cursor-pointer min-h-[40px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] ${isSaved ? "border-rose-200 bg-rose-50 text-rose-700 hover:bg-rose-100" : "border-[#E2E8F0] bg-white text-[#334155] hover:border-[#93C5FD] hover:bg-[#EFF6FF]"}`}
        >
          <Heart className={`w-4 h-4 ${isSaved ? "fill-rose-500 text-rose-500" : "text-[#64748B]"}`} />
          <span>{isSaved ? "Saved" : "Save"}</span>
        </button>
        {onToggleApplied && (
          <button
            type="button"
            onClick={onToggleApplied}
            data-testid="desktop-applied-button"
            disabled={isUpdatingApplied}
            aria-pressed={Boolean(isApplied || (trackedStage && trackedStage !== "saved"))}
            aria-label={isApplied ? "Mark position as unapplied" : "Mark position as applied"}
            className={`inline-flex flex-1 items-center justify-center gap-1.5 px-3 py-2 rounded-full text-[13px] font-semibold border transition cursor-pointer min-h-[40px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB] ${isUpdatingApplied ? "opacity-60 cursor-not-allowed border-[#E2E8F0] bg-slate-50 text-[#64748B]" : isApplied || (trackedStage && trackedStage !== "saved") ? "border-emerald-200 bg-emerald-50 text-emerald-700 hover:bg-emerald-100" : "border-[#E2E8F0] bg-white text-[#334155] hover:border-[#93C5FD] hover:bg-[#EFF6FF]"}`}
          >
            <CheckCircle2 className={`w-4 h-4 ${isApplied || (trackedStage && trackedStage !== "saved") ? "text-emerald-600" : "text-[#64748B]"}`} />
            <span>{isApplied ? "Applied" : "Mark applied"}</span>
          </button>
        )}
      </div>
      {similarList.length > 0 && (
        <section aria-labelledby="similar-jobs-heading">
          <h2 id="similar-jobs-heading" className="px-1 pb-2.5 text-[15px] font-bold text-[#0F172A]">Similar jobs</h2>
          <ul className="space-y-2.5">
            {similarList.map((simJob) => (
              <li key={simJob.id}>
                <button
                  type="button"
                  onClick={() => onSelectJob && onSelectJob(simJob)}
                  className="group w-full text-left rounded-[14px] bg-white ring-1 ring-[#E2E8F0] hover:ring-[#93C5FD] hover:bg-gradient-to-r hover:from-[#DBEAFE] hover:to-[#EFF6FF] px-3.5 py-3 transition flex items-center gap-3 cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#2563EB]"
                >
                  <CompanyLogo
                    company={simJob.company}
                    locked={planLocked}
                    maskSeed={simJob.id}
                    applyUrl={simJob.applyUrl}
                    logoUrl={simJob.logoUrl}
                    companyLogoUrl={simJob.companyLogoUrl}
                    domain={simJob.companyDomain}
                    onUnresolved={isUnlocked && onSimilarLogoUnresolved ? () => onSimilarLogoUnresolved(simJob.id) : undefined}
                    className="w-10 h-10 rounded-lg shrink-0 object-contain p-1 border border-[#E2E8F0] bg-white"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="text-[14px] font-semibold leading-snug text-[#0F172A] group-hover:text-[#1D4ED8] line-clamp-2">{simJob.title}</div>
                    <div className="mt-0.5 text-[12px] leading-tight text-[#64748B] truncate">{displayCompany(isUnlocked, simJob.company)}</div>
                  </div>
                  <ChevronRight aria-hidden="true" className="w-4 h-4 shrink-0 text-[#2563EB]" />
                </button>
              </li>
            ))}
          </ul>
        </section>
      )}
    </aside>
    </div>
  );
}
