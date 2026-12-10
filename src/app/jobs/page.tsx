"use client";

import { shouldShowUpgradeOnTap } from "@/lib/jobs/tapEntitlement";
import { readFeedSnapshot } from "@/lib/jobs/feedBackRestore";
import React, { useState, useMemo, useCallback, useEffect, useLayoutEffect, useRef, Suspense, startTransition } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { motion, useReducedMotion } from "motion/react";
import { getLiveJobs, getLiveJobById, keepSameJobLogoIdentity, LatestJobSelectionGate, LiveJob, isEarlyApplicant, capJobsPerCompany, type GetJobsResult } from "@/lib/jobs/service";
import { getAuthUser, getUserPreferences, getUserPreferencesWithDeadline, saveUserPreferences } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/client";
import { getCandidateProfile } from "@/lib/resume/storage";
import { CandidateProfile } from "@/lib/resume/types";
import { UserPreferences } from "@/lib/auth/types";
import { TrackedApplication } from "@/lib/tracker/types";
import {
  addApplicationToTracker,
  getTrackedApplications,
  removeApplicationFromTracker,
  updateApplicationStage,
  quickTrackJob,
  isMatchingTrackerJob,
} from "@/lib/tracker/storage";
import { getProAccessStatus } from "@/lib/billing/subscription";
import AppIconRail from "@/components/shell/AppIconRail";
import { useSidebarMode } from "@/lib/sidebar";
import AppTopBar, { TopBarTab } from "@/components/shell/AppTopBar";
import "./mobile-reference.css";
import JobDetailView, { type ResumeState } from "@/components/jobs/JobDetailView";
import ProUpgradeScreen from "@/components/billing/ProUpgradeScreen";
import JobFilterBar, { JobFilterValues } from "@/components/jobs/JobFilterBar";
import { formatJobType } from "@/lib/jobs/formatJobType";
import AllFiltersDrawer from "@/components/jobs/AllFiltersDrawer";
import { matchCountryWithStrictFallback } from "@/lib/countries";
import MobileFilterSheet from "@/components/jobs/MobileFilterSheet";
import PhoneVideoFilters from "@/components/jobs/PhoneVideoFilters";
import PreferencesSheet from "@/components/jobs/PreferencesSheet";
import { activeCount as activePreferenceCount, draftFromPreferences } from "@/lib/preferences/model";
import JobCardContent from "@/components/jobs/JobCardContent";
import { applyLogoHidePolicy, isLogoHidden, welcomeRecommendedCount } from "@/lib/companies/logoDisplayPolicy";
import { phCapture } from "@/lib/analytics/posthog";
import { FAILED_LOGO_TTL_MS } from "@/components/CompanyLogo";

/** Extra network pages (one per automatic continuation) allowed per empty-feed incident under the #44 policy. */
const MAX_AUTO_HIDDEN_FETCHES = 3;
import { jobMatchesExperience } from "@/lib/jobs/leanList";
import { computeFitDiagnostics, FitDiagnosticsResult, compareByRecommendedRanking, shouldApplyRecommendedRanking, displayMatchScore, toFitInput } from "@/lib/matcher/scoring";
import { jobMatchScore } from "@/lib/matcher/displayScore";
import { detailJobForEntitlement, matchScoreSnapshot, reconcileFeedWithDetail, rememberMatchScores } from "@/lib/matcher/scoreCache";
// Rows 12/43 (default OFF): a card row replaced by a newer detail revision records the stale revision it superseded. No screen change.
const SCORE_REVISION_CHECK_ENABLED = process.env.NEXT_PUBLIC_SCORE_REVISION_CHECK_ENABLED === "true";
import type { User } from "@supabase/supabase-js";
import {
  Search,
  RotateCcw,
  Heart,
  Briefcase,
  AlertCircle,
  ArrowLeft,
} from "lucide-react";
import { toast } from "react-toastify";
import { trackFunnelEvent } from "@/lib/analytics/funnel";
import {
  EXPERIENCE_LEVEL_LABELS,
  formatExperienceLevels,
  matchesExperienceLevelFilter,
  parseExperienceLevels,
  type CanonicalExperienceLevel,
} from "@/lib/jobs/experienceLevels";
import { jobFunctionLabel } from "@/lib/jobs/jobFunctions";
import {
  DATE_POSTED_FILTER_LABELS,
  JOB_TYPE_FILTER_LABELS,
  WORK_MODEL_FILTER_LABELS,
  filterValueLabel,
  filterValuesLabel,
} from "@/lib/jobs/filterValueLabels";
import FirstJobsWelcome from "@/components/jobs/FirstJobsWelcome";
import { isRemoteOnlyWorkModel, matchesJobTypeFilter, matchesWorkModelFilter } from "@/lib/jobs/jobFilters";
import { appendPage, createNextPageLoader, FEED_PAGE_SIZE, isStalledCursor, PREFETCH_PAGES, refillTarget, type PageLoadOutcome } from "@/lib/jobs/pagination";
import { datePostedCutoff, savedFeedConstraintsEnforced } from "@/lib/preferences/feedConstraints";
import { useRequiredYearsCapability } from "@/lib/jobs/useRequiredYearsCapability";
import { INHERIT_YEARS, explicitYearsKey, normalizeExplicitYears, yearsFromUrlParam, yearsToUrlParam, type ExplicitYears } from "@/lib/jobs/requiredYears";
import { showsDegradedFeedState } from "@/lib/jobs/degradedVisibility";
import { feedPreferencesChanged, loadFeedContext } from "@/lib/jobs/feedContext";
import { arrivalAgeLabel } from "@/lib/jobs/cardAge";
import { savedControlDisplay, savedPrioritiesSummary, SAVED_CONTROL_KEYS, type SavedControlKey } from "@/lib/preferences/savedControlDisplay";
import JobsProductTour from "@/components/jobs/JobsProductTour";
import {
  consumeFirstRunMarker,
  isTourDismissed,
  markTourDismissed,
  shouldShowFirstJobsWelcome,
} from "@/lib/onboarding/firstJobsExperience";

const PaywallModal = dynamic(() => import("@/components/PaywallModal"), { ssr: false });

const GUEST_HIDDEN_JOBS_KEY = "cm_hidden_jobs_guest";

function getScopedHiddenJobsKey(userId?: string | null): string {
  if (userId && userId.trim()) {
    return `cm_hidden_jobs_${userId.trim()}`;
  }
  return GUEST_HIDDEN_JOBS_KEY;
}

type JobTab = "recommended" | "saved" | "liked" | "applied";

interface SavedFilterPreset {
  name: string;
  category?: string;
  search?: string;
  remoteOnly?: boolean;
}



function trackedAppToLiveJob(app: TrackedApplication, fullJob?: LiveJob): LiveJob {
  if (fullJob) {
    return {
      ...fullJob,
      title: app.title || fullJob.title,
      company: app.company || fullJob.company,
      location: app.location || fullJob.location,
      salary: app.salaryText || fullJob.salary,
      applyUrl: app.applyUrl || fullJob.applyUrl,
      trackerNotes: app.notes || undefined,
    };
  }
  // Missing metadata stays absent or explicitly unavailable without fabrication.
  // Private application notes are stored separately in trackerNotes, never repurposing
  // the employer job description or feeding into external AI / export flows.
  const appDate = app.appliedAt || app.createdAt || "";
  return {
    id: app.jobId || app.id,
    title: app.title || "Position Title Unavailable",
    company: app.company || "Employer not specified",
    location: app.location || "Location not specified",
    salary: app.salaryText || "Pay not disclosed",
    applyUrl: app.applyUrl || "",
    description: "Original job posting details unavailable for this tracked application.",
    trackerNotes: app.notes || undefined,
    date: appDate,
    postedAt: undefined, // Never fabricate a career-page posting date
    type: "",
    category: "",
    country: "",
    directSource: false, // Never fabricate direct-ATS feed badge
    skills: [],
    remote: false,
    remoteScope: undefined,
    remoteEligibility: undefined,
  };
}

function inferJobLevel(title: string): string {
  const t = (title || "").toLowerCase();
  if (t.includes("staff") || t.includes("principal") || t.includes("lead")) return "Staff / Lead";
  if (t.includes("senior") || t.includes("sr.")) return "Senior Level";
  if (t.includes("junior") || t.includes("entry") || t.includes("associate")) return "Entry Level";
  return "";
}

function isPostedUnder24Hours(dateStr?: string): boolean {
  if (!dateStr) return false;
  const s = dateStr.trim().toLowerCase();
  if (s === "today" || s === "just now" || s.includes("minute") || s.includes("sec")) {
    return true;
  }
  const hourMatch = s.match(/^(\d+)\s*(?:h|hour|hours)(?:\s*ago)?$/);
  if (hourMatch) {
    const h = parseInt(hourMatch[1], 10);
    return h >= 0 && h < 24;
  }
  const dayMatch = s.match(/^(\d+)\s*(?:d|day|days)(?:\s*ago)?$/);
  if (dayMatch) {
    const d = parseInt(dayMatch[1], 10);
    return d < 1;
  }
  const timestamp = Date.parse(dateStr);
  if (isNaN(timestamp)) return false;
  const diffMs = Date.now() - timestamp;
  return diffMs >= 0 && diffMs < 24 * 60 * 60 * 1000;
}

function getTagColorClass(text: string): string {
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = (hash << 5) - hash + text.charCodeAt(i);
    hash |= 0;
  }
  const index = Math.abs(hash) % 4;
  const TINTS = [
    "bg-blue-50 text-[#1D4ED8] border-blue-200/70",
    "bg-emerald-50 text-emerald-800 border-emerald-200/70",
    "bg-violet-50 text-violet-800 border-violet-200/70",
    "bg-amber-50 text-amber-800 border-amber-200/70",
  ];
  return TINTS[index];
}

function formatPillLabel(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  if (trimmed.includes("-") && !trimmed.includes(" ")) {
    return trimmed
      .split("-")
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ");
  }
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function getCompanyTagPills(category?: string | null): string[] {
  if (!category || typeof category !== "string") return [];
  const pills: string[] = [];
  const seen = new Set<string>();

  const parts = category.includes("·")
    ? category.split("·")
    : category.includes(",")
    ? category.split(",")
    : [category];

  for (const part of parts) {
    const cleaned = formatPillLabel(part);
    const lower = cleaned.toLowerCase();
    if (cleaned && !seen.has(lower)) {
      seen.add(lower);
      pills.push(cleaned);
    }
  }

  return pills;
}

// Card score: the same displayMatchScore contract as the detail header and Match Insights.
/**
 * The card's gates live in jobMatchScore (src/lib/matcher/displayScore.ts), shared with the tracker badge so the two
 * surfaces cannot print different numbers for the same job. The card is the surface that may compute a local fit
 * fallback, because it holds the full row; that is the only difference, and it is the flag below.
 */
function getJobMatchScore(job: LiveJob, candidate: CandidateProfile | null, isPro: boolean, signedIn = true): number | null {
  return jobMatchScore(job, candidate, isPro, signedIn, { allowLocalFit: true });
}

function getJobDiagnostics(job: LiveJob, candidate: CandidateProfile | null): FitDiagnosticsResult | null {
  if (candidate && candidate.confirmedAt) {
    try {
      const res = computeFitDiagnostics(candidate, toFitInput(job));
      if (res && typeof res.score === "number" && !isNaN(res.score)) {
        return res;
      }
    } catch {}
  }
  return null;
}

function parseJobLocation(locationStr?: string | null): { primary: string; extraCount: number; all: string[] } {
  if (!locationStr || !locationStr.trim()) {
    return { primary: "Location unlisted", extraCount: 0, all: [] };
  }
  const raw = locationStr.trim();
  let parts: string[] = [];
  if (raw.includes(";")) {
    parts = raw.split(";").map((p) => p.trim()).filter(Boolean);
  } else if (raw.includes(" | ")) {
    parts = raw.split(" | ").map((p) => p.trim()).filter(Boolean);
  } else if (raw.includes(" / ")) {
    parts = raw.split(" / ").map((p) => p.trim()).filter(Boolean);
  } else {
    parts = [raw];
  }

  return {
    primary: parts[0] || raw,
    extraCount: Math.max(0, parts.length - 1),
    all: parts,
  };
}


/** The first laid-out job card still on screen and its viewport offset, or null when none is. */
function readScrollAnchor(): { id: string; top: number } | null {
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("[data-job-id]"))) {
    const rect = el.getBoundingClientRect();
    if (rect.height > 0 && rect.bottom > 0) return { id: el.dataset.jobId as string, top: rect.top };
  }
  return null;
}

function JobsPageInner() {
  const { isExpanded } = useSidebarMode();
  const router = useRouter();
  const shouldReduceMotion = useReducedMotion();

  // Active Tab: 'recommended' | 'liked' | 'applied' (the External tab was removed, owner 5 Dec)
  const [activeTab, setActiveTab] = useState<JobTab>("recommended");

  // In-place Selected Job for Detail View
  const [selectedJob, setSelectedJob] = useState<LiveJob | null>(null);
  const jobSelectionGateRef = useRef<LatestJobSelectionGate | null>(null);
  if (!jobSelectionGateRef.current) jobSelectionGateRef.current = new LatestJobSelectionGate();
  const pendingJobIdRef = useRef<string | null>(null);
  const scrollPositionRef = useRef<number>(0);
  const [viewHiddenJobs, setViewHiddenJobs] = useState(false);
  const [isPhone, setIsPhone] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639px)");
    const update = () => setIsPhone(mq.matches);
    update();
    mq.addEventListener?.("change", update);
    return () => mq.removeEventListener?.("change", update);
  }, []);
  const effectiveViewHiddenJobs = viewHiddenJobs && !isPhone;

  // Search & Filter state
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("");
  const [remoteOnly, setRemoteOnly] = useState(false);
  const [selectedLocation, setSelectedLocation] = useState("");
  const [selectedLevel, setSelectedLevel] = useState("");
  const [selectedJobType, setSelectedJobType] = useState("");
  const [selectedDatePosted, setSelectedDatePosted] = useState("");
  const [selectedCountryCode, setSelectedCountryCode] = useState("");
  const [selectedExperience, setSelectedExperience] = useState("");
  const [selectedWorkModel, setSelectedWorkModel] = useState("");
  const [selectedIndustry, setSelectedIndustry] = useState("");
  const [selectedSalaryMin, setSelectedSalaryMin] = useState("");
  const [selectedSourceType, setSelectedSourceType] = useState("");
  const [selectedCompany, setSelectedCompany] = useState("");
  const [selectedExcludedTitles, setSelectedExcludedTitles] = useState<string[]>([]);
  // Explicit required-years range from the All Filters drawer (null = no explicit choice; saved range then applies).
  const [selectedYears, setSelectedYears] = useState<ExplicitYears>(INHERIT_YEARS);
  // Shared readiness (server probe + this bundle's gate) with bounded freshness; unknown or failed = not ready.
  // Commit epoch for async years Apply: any newer Apply/Clear/URL restore/tab change/unmount invalidates a pending commit.
  const yearsEpoch = useRef(0);
  const activeTabRef = useRef<JobTab>("recommended");
  const { ready: yearsFilterReady, checking: yearsChecking, refresh: refreshYearsCapability } = useRequiredYearsCapability();
  // The years choice is applied only on the Recommended feed (saved/applied tabs have no numeric years predicate)
  // and only when the server says it can. Otherwise nothing is sent, nothing counts as active, the URL drops it.
  activeTabRef.current = activeTab;
  useEffect(() => { yearsEpoch.current++; }, [activeTab]);
  useEffect(() => () => { yearsEpoch.current++; }, []);
  // Same-session auth/account change (no remount): invalidate any pending years commit synchronously, drop the
  // session years choice (it belongs to the previous identity), and supersede + redo the capability check.
  useEffect(() => {
    const onAuth = () => {
      yearsEpoch.current++;
      setSelectedYears(INHERIT_YEARS);
      void refreshYearsCapability();
    };
    window.addEventListener("careermonke_auth_updated", onAuth);
    return () => window.removeEventListener("careermonke_auth_updated", onAuth);
  }, [refreshYearsCapability]);
  const effectiveYears: ExplicitYears = activeTab === "recommended" && yearsFilterReady === true ? selectedYears : INHERIT_YEARS;
  const effectiveYearsKey = explicitYearsKey(effectiveYears);
  const [selectedIncludedCompanies, setSelectedIncludedCompanies] = useState<string[]>([]);
  const [selectedExcludedCompanies, setSelectedExcludedCompanies] = useState<string[]>([]);
  const [allFiltersDrawerOpen, setAllFiltersDrawerOpen] = useState(false);
  const allFiltersTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [sortBy, setSortBy] = useState<"match" | "newest">("match");
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  // Saved-preference values the user has cleared or replaced on the controls this visit.
  const [dismissedSaved, setDismissedSaved] = useState<SavedControlKey[]>([]);
  const preferencesTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [_openDropdown, setOpenDropdown] = useState<string | null>(null);

  // Debounced search for server-side execution (300ms)
  useEffect(() => {
    const handler = setTimeout(() => {
      // Mark the filter/render pass as non-urgent so typing stays responsive
      // while the job list re-renders (concurrent feature).
      startTransition(() => {
        setDebouncedSearch(search);
      });
    }, 300);
    return () => clearTimeout(handler);
  }, [search]);

  // User state
  const [user, setUser] = useState<User | null>(null);
  // A different signed-in identity invalidates any pending years commit (the capability refresh is not tied to the account).
  useEffect(() => { yearsEpoch.current++; }, [user?.id]);

  // Hidden jobs list persisted in localStorage
  const [hiddenJobIds, setHiddenJobIds] = useState<string[]>([]);

  useEffect(() => {
    try {
      const storageKey = getScopedHiddenJobsKey(user?.id);
      const stored = localStorage.getItem(storageKey);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed)) {
          setHiddenJobIds(parsed);
          return;
        }
      }
      setHiddenJobIds([]);
    } catch {
      setHiddenJobIds([]);
    }
  }, [user?.id]);

  const [isPro, setIsPro] = useState(false);
  const [isProDefinitive, setIsProDefinitive] = useState(false);
  const [accessContextReady, setAccessContextReady] = useState(false);
  const [candidate, setCandidate] = useState<CandidateProfile | null>(null);
  // Where the viewer's resume stands, so the detail shows an honest state instead of a score (candidate stays null unless confirmed).
  const [resumeState, setResumeState] = useState<ResumeState>("loading");
  const [preferences, setPreferences] = useState<UserPreferences | null>(null);
  // Suggested Searches (owner, 9 Dec): live, per-user suggestions from /api/jobs/suggested-searches.
  // null = not loaded or unavailable: the sidebar section is then simply not rendered (fail-open,
  // never a stale hardcoded list).
  const [suggestedSearches, setSuggestedSearches] = useState<SavedFilterPreset[] | null>(null);
  const [trackedApplications, setTrackedApplications] = useState<TrackedApplication[]>([]);
  const [resolvedJobsMap, setResolvedJobsMap] = useState<Record<string, LiveJob>>({});
  const [savedJobIds, setSavedJobIds] = useState<string[]>([]);
  const [_appliedJobIds, setAppliedJobIds] = useState<string[]>([]);
  const [appliedCount, setAppliedCount] = useState<number>(0);
  const [updatingAppliedJobId, setUpdatingAppliedJobId] = useState<string | null>(null);
  const inFlightAppliedRef = useRef<Set<string>>(new Set());
  const inFlightSaveRef = useRef<Set<string>>(new Set());
  const filtersTriggerRef = useRef<HTMLButtonElement | null>(null);
  const filterDialogRef = useRef<HTMLDivElement | null>(null);
  const hasInitializedFromUrl = useRef(false);
  const [isPaywallOpen, setIsPaywallOpen] = useState(false);
  const [jobTapUpgradeOpen, setJobTapUpgradeOpen] = useState(false);
  const [isRetryingUnlock, setIsRetryingUnlock] = useState(false);
  const [page, setPage] = useState(1);
  const [hasNextPage, setHasNextPage] = useState<boolean>(false);

  // Live Supabase Jobs Data
  const [liveJobs, setLiveJobs] = useState<LiveJob[]>([]);
  // Authoritative rows for growth checks. The look-ahead chain runs several requests from the
  // closure of the render that started it, so reading the liveJobs state there would compare a new
  // page against stale rows and report growth for an all-duplicate page. This ref is updated
  // synchronously wherever a page is applied.
  const liveJobsRef = useRef<LiveJob[]>([]);
  useEffect(() => {
    liveJobsRef.current = liveJobs;
  }, [liveJobs]);
  // null = unknown (a degraded answer reported no total). Never a row count in place of it.
  const [totalCount, setTotalCount] = useState<number | null>(0);
  const [totalCountScope, setTotalCountScope] = useState<"matched" | "unfiltered_estimate">("matched");
  const [appliedEligibility, setAppliedEligibility] = useState<{ countries: string[]; filteredOut: number } | null>(null);
  const [loadingJobs, setLoadingJobs] = useState<boolean>(true);
  const [isDegraded, setIsDegraded] = useState<boolean>(false);
  const [retryNonce, setRetryNonce] = useState<number>(0);

  // First-run welcome + guided tour: desktop (>=1024px) only; mobile/tablet Jobs is unchanged.
  const [isDesktop, setIsDesktop] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const update = () => setIsDesktop(mq.matches);
    update();
    mq.addEventListener?.("change", update);
    return () => mq.removeEventListener?.("change", update);
  }, []);
  const [welcomeOpen, setWelcomeOpen] = useState(false);
  const [tourActive, setTourActive] = useState(false);
  const welcomeTriggeredRef = useRef(false);

  useEffect(() => {
    // Once per mount; only after the verified user's recommended feed has loaded (not degraded).
    if (welcomeTriggeredRef.current || !isDesktop || loadingJobs || isDegraded || !user?.id) return;
    if (
      shouldShowFirstJobsWelcome({
        userId: user.id,
        isVerifiedUser: true,
        isRecommendedTab: activeTab === "recommended",
      })
    ) {
      welcomeTriggeredRef.current = true;
      setWelcomeOpen(true);
    }
  }, [isDesktop, loadingJobs, isDegraded, user, activeTab]);

  const finishWelcome = (levels: CanonicalExperienceLevel[] | null) => {
    if (user?.id) consumeFirstRunMarker(user.id);
    // Confirm applies the OR Level filter to the current feed/URL only (not an account preference).
    if (levels) {
      setSelectedLevel(formatExperienceLevels(levels));
      setPage(1);
    }
    setWelcomeOpen(false);
    if (user?.id && !isTourDismissed(user.id)) setTourActive(true);
  };

  const endTour = () => {
    if (user?.id) markTourDismissed(user.id);
    setTourActive(false);
  };
  const [apiSimilarJobs, setApiSimilarJobs] = useState<LiveJob[]>([]);
  const [detailLoading, setDetailLoading] = useState<boolean>(false);
  const [detailStatus, setDetailStatus] = useState<"not-found" | "expired" | null>(null);
  const lastQueryKeyRef = useRef<string>("");

  // Static export safe: Read URL query parameters client-side via window.location.search
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const qSearch = params.get("search") || params.get("q") || "";
    const qCategory = params.get("category") || params.get("categories") || "";
    const qRemote = params.get("remote") === "true";
    const qLocation = params.get("location") || "";
    const qLevel = params.get("level") || "";
    const qType = params.get("type") || params.get("jobType") || "";
    const qDate = params.get("datePosted") || params.get("date") || "";
    const qExp = params.get("experience") || params.get("exp") || "";
    const qWorkModel = params.get("workModel") || "";
    const qIndustry = params.get("industry") || "";
    const qCountry = params.get("country") || params.get("countryCode") || params.get("country_code") || "";
    const qSalaryMin = params.get("salaryMin") || params.get("salary") || "";
    const qSourceType = params.get("sourceType") || params.get("source") || "";
    const qCompany = params.get("company") || "";
    const qYears = yearsFromUrlParam(params.get("years"));
    const qHidden = params.get("hidden") === "true";
    const qTab = params.get("tab");
    const qSort = params.get("sort") || params.get("sortBy");
    const qId = params.get("id") || params.get("jobId");

    if (qYears.mode !== "inherit") setSelectedYears(qYears);
    if (qSearch) setSearch(qSearch);
    if (qCategory) setSelectedCategory(qCategory);
    // A stale remote=true next to Remote + Hybrid/Onsite (written by the old handlers) is not a Remote-only link.
    if (qRemote && (!qWorkModel || isRemoteOnlyWorkModel(qWorkModel))) setRemoteOnly(true);
    if (qLocation) setSelectedLocation(qLocation);
    if (qLevel) setSelectedLevel(qLevel);
    if (qType) setSelectedJobType(qType);
    if (qDate) setSelectedDatePosted(qDate);
    if (qExp) setSelectedExperience(qExp);
    if (qWorkModel) setSelectedWorkModel(qWorkModel);
    if (qIndustry) setSelectedIndustry(qIndustry);
    if (qSalaryMin) setSelectedSalaryMin(qSalaryMin);
    if (qCountry) setSelectedCountryCode(qCountry);
    if (qSourceType) setSelectedSourceType(qSourceType);
    if (qCompany) setSelectedCompany(qCompany);
    if (qHidden) setViewHiddenJobs(true);
    if (qSort === "match" || qSort === "newest") setSortBy(qSort);

    if (qTab === "liked" || qTab === "saved") {
      setActiveTab("saved");
    } else if (qTab === "applied") {
      setActiveTab("applied");
    } else if (qTab === "recommended" || qTab === "foryou" || qTab === "all") {
      setActiveTab("recommended");
    }

    if (qId) {
      pendingJobIdRef.current = qId;
      setDetailLoading(true);
      setDetailStatus(null);
      getLiveJobById(qId, isPro)
        .then((job) => {
          pendingJobIdRef.current = null;
          setDetailLoading(false);
          if (job) {
            if (job.isExpired || job.status === "expired" || job.status === "closed") {
              setDetailStatus("expired");
            }
            setSelectedJob(job);
          } else {
            setDetailStatus("not-found");
          }
        })
        .catch(() => {
          pendingJobIdRef.current = null;
          setDetailLoading(false);
          setDetailStatus("not-found");
        });
    }

    hasInitializedFromUrl.current = true;
  }, [isPro]);

  // Synchronize state changes back to URL query parameters
  useEffect(() => {
    if (!hasInitializedFromUrl.current) return;
    if (typeof window === "undefined") return;

    const current = new URLSearchParams(window.location.search);
    const syncParam = (key: string, val: string | null | undefined) => {
      if (val && String(val).trim()) {
        current.set(key, String(val).trim());
      } else {
        current.delete(key);
      }
    };

    syncParam("tab", activeTab === "recommended" ? null : activeTab);
    syncParam("search", debouncedSearch);
    syncParam("category", selectedCategory);
    syncParam("location", selectedLocation);
    syncParam("level", selectedLevel);
    syncParam("type", selectedJobType);
    syncParam("datePosted", selectedDatePosted);
    syncParam("experience", selectedExperience);
    syncParam("remote", remoteOnly ? "true" : null);
    syncParam("workModel", selectedWorkModel);
    syncParam("industry", selectedIndustry);
    syncParam("salaryMin", selectedSalaryMin);
    syncParam("sourceType", selectedSourceType);
    syncParam("company", selectedCompany);
    // While readiness is unknown the URL years param is left as is; once known-unavailable it is dropped.
    if (yearsFilterReady !== null) syncParam("years", yearsToUrlParam(effectiveYears));
    syncParam("country", selectedCountryCode);
    syncParam("hidden", viewHiddenJobs ? "true" : null);
    syncParam("sort", sortBy === "newest" ? "newest" : null);
    syncParam("id", selectedJob?.id || pendingJobIdRef.current || null);

    // Clean up legacy aliases
    current.delete("liked");
    current.delete("jobId");
    current.delete("sortBy");
    current.delete("q");

    const qs = current.toString();
    const newUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    if (newUrl !== currentUrl) {
      router.replace(newUrl, { scroll: false });
    }
  }, [
    activeTab,
    debouncedSearch,
    selectedCategory,
    selectedLocation,
    selectedLevel,
    selectedJobType,
    selectedDatePosted,
    selectedExperience,
    remoteOnly,
    viewHiddenJobs,
    effectiveViewHiddenJobs,
    sortBy,
    selectedWorkModel,
    selectedIndustry,
    selectedSalaryMin,
    selectedSourceType,
    selectedCompany,
    effectiveYearsKey,
    yearsFilterReady,
    selectedCountryCode,
    selectedJob,
    router,
  ]);

  // Focus trap, keyboard escape, inert background, and scroll locking for mobile filter sheet
  useEffect(() => {
    if (!mobileFiltersOpen) return;

    const dialog = filterDialogRef.current;
    if (!dialog) return;

    const focusable = dialog.querySelectorAll<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
    );
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    first?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setMobileFiltersOpen(false);
        filtersTriggerRef.current?.focus();
        return;
      }
      if (e.key === "Tab") {
        if (e.shiftKey) {
          if (document.activeElement === first) {
            e.preventDefault();
            last?.focus();
          }
        } else {
          if (document.activeElement === last) {
            e.preventDefault();
            first?.focus();
          }
        }
      }
    };

    dialog.addEventListener("keydown", handleKeyDown);
    const mainEl = document.getElementById("main-content");
    mainEl?.setAttribute("aria-hidden", "true");
    const origOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    return () => {
      dialog.removeEventListener("keydown", handleKeyDown);
      mainEl?.removeAttribute("aria-hidden");
      document.body.style.overflow = origOverflow;
    };
  }, [mobileFiltersOpen]);


  // Synchronize browser back/forward buttons with all filters, tab, and in-place detail view
  useEffect(() => {
    if (typeof window === "undefined") return;

    const handlePopState = (e: PopStateEvent) => {
      const params = new URLSearchParams(window.location.search);
      const qSearch = params.get("search") || params.get("q") || "";
      const qCategory = params.get("category") || params.get("categories") || "";
      const qRemote = params.get("remote") === "true";
      const qLocation = params.get("location") || "";
      const qLevel = params.get("level") || "";
      const qType = params.get("type") || params.get("jobType") || "";
      const qDate = params.get("datePosted") || params.get("date") || "";
      const qExp = params.get("experience") || params.get("exp") || "";
      const qCountry = params.get("country") || params.get("countryCode") || params.get("country_code") || "";
      const qWorkModel = params.get("workModel") || "";
      const qIndustry = params.get("industry") || "";
      const qSalaryMin = params.get("salaryMin") || params.get("salary") || "";
      const qSourceType = params.get("sourceType") || params.get("source") || "";
      const qCompany = params.get("company") || "";
      const qHidden = params.get("hidden") === "true";
      const qTab = params.get("tab");
      const qSort = params.get("sort") || params.get("sortBy");
      const qId = params.get("id") || params.get("jobId");

      // Every history step starts a new selection: a detail still loading for an earlier step must not land on this one.
      const popToken = jobSelectionGateRef.current!.begin();
      const popStillCurrent = () => jobSelectionGateRef.current!.isCurrent(popToken)
        && (new URLSearchParams(window.location.search).get("id") || new URLSearchParams(window.location.search).get("jobId")) === qId;

      yearsEpoch.current++;
      setSelectedYears(yearsFromUrlParam(params.get("years")));
      setSearch(qSearch);
      setSelectedCategory(qCategory);
      setRemoteOnly(qRemote && (!qWorkModel || isRemoteOnlyWorkModel(qWorkModel)));
      setSelectedLocation(qLocation);
      setSelectedLevel(qLevel);
      setSelectedJobType(qType);
      setSelectedDatePosted(qDate);
      setSelectedExperience(qExp);
      setSelectedCountryCode(qCountry);
      setSelectedWorkModel(qWorkModel);
      setSelectedIndustry(qIndustry);
      setSelectedSalaryMin(qSalaryMin);
      setSelectedSourceType(qSourceType);
      setSelectedCompany(qCompany);
      setViewHiddenJobs(qHidden);
      setSortBy(qSort === "newest" ? "newest" : "match");

      if (qTab === "liked" || qTab === "saved") {
        setActiveTab("saved");
      } else if (qTab === "applied") {
        setActiveTab("applied");
      } else {
        setActiveTab("recommended");
      }

      if (qId) {
        pendingJobIdRef.current = qId;
        // A lean list row is not a detail: Back/Forward onto it loads the full record like a row that is not on the page.
        const found = liveJobs.find((j) => j.id === qId && !j.lean);
        if (found) {
          pendingJobIdRef.current = null;
          setDetailLoading(false);
          setDetailStatus(found.isExpired ? "expired" : null);
          setSelectedJob(found);
        } else {
          setDetailLoading(true);
          setDetailStatus(null);
          getLiveJobById(qId, isPro)
            .then((job) => {
              if (!popStillCurrent()) return;
              pendingJobIdRef.current = null;
              setDetailLoading(false);
              if (job) {
                if (job.isExpired || job.status === "expired" || job.status === "closed") {
                  setDetailStatus("expired");
                }
                setSelectedJob(job);
              } else {
                setDetailStatus("not-found");
              }
            })
            .catch(() => {
              if (!popStillCurrent()) return;
              pendingJobIdRef.current = null;
              setDetailLoading(false);
              setDetailStatus("not-found");
            });
        }
      } else {
        pendingJobIdRef.current = null;
        setSelectedJob(null);
        setDetailLoading(false);
        setDetailStatus(null);
        const targetScroll = e.state?.scrollPos ?? scrollPositionRef.current ?? 0;
        requestAnimationFrame(() => {
          window.scrollTo(0, targetScroll);
        });
      }
    };

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [liveJobs, isPro]);

  // Leaving the page cancels any selection still loading, so a late detail never lands on an unmounted page.
  useEffect(() => {
    const gate = jobSelectionGateRef.current!;
    return () => gate.cancel();
  }, []);

  useEffect(() => {
    let cancelled = false;

    // True once any context load (mount or auth-listener recovery) found a signed-in user.
    let hasUser = false;
    let contextLoading = false;
    // Set when a recovery request arrived mid-load; honoured once after the load settles.
    let contextRerunRequested = false;

    async function loadInitialContext() {
      if (contextLoading) {
        // The mount load can still end with u=null (the 5s auth timeout this recovery
        // exists for), so a session event arriving mid-load must not be dropped.
        contextRerunRequested = true;
        return;
      }
      contextLoading = true;
      try {
        // One deadline around the whole account context (lib/jobs/feedContext). Each read inside it is
        // individually bounded, but their sum was not: the subscription read alone can take 10s, and while the
        // gate waited the feed effect issued no request at all, so the page showed skeletons with nothing in
        // flight. On the deadline the load resolves ready with whatever had arrived, and the feed goes out.
        const { context, timedOut, lateApplications, latePreferences } = await loadFeedContext({
          getAuthUser,
          getProAccessStatus,
          getCandidateProfile,
          getTrackedApplications,
          getUserPreferencesWithDeadline,
        });
        if (cancelled) return;
        const u = context.user;
        hasUser = Boolean(u);

        const applyTracked = (list: TrackedApplication[]) => {
          setTrackedApplications(list);
          setSavedJobIds(list.filter((a) => a.stage === "saved").map((a) => a.jobId || "").filter(Boolean));
          const appliedIds = list.filter((a) => a.stage === "applied").map((a) => a.jobId || "").filter(Boolean);
          setAppliedJobIds(appliedIds);
          setAppliedCount(appliedIds.length);
        };

        setUser(u);
        setIsPro(context.isPro);
        setIsProDefinitive(context.isProDefinitive);
        setAccessContextReady(true);
        setCandidate(context.candidate);
        setResumeState(context.resumeState);
        applyTracked(context.applications);
        if (u && context.preferences) setPreferences(context.preferences);
        if (timedOut) {
          // The tracker read missed the deadline. Its rows land here when they arrive instead of being lost;
          // tracker state is not part of the feed query key, so this cannot fire a second page-1 request.
          void lateApplications.then((apps) => {
            if (cancelled || !apps) return;
            applyTracked(apps);
          });
          // Preferences that missed the deadline: apply them only when they differ from what this feed already
          // used. A differing value costs one more page-1 request, and that is the right trade - the feed is
          // otherwise showing jobs that are not the user's search. An identical value changes no key and fires
          // nothing, so the common case stays a single request.
          void latePreferences.then((prefs) => {
            if (cancelled || !prefs) return;
            if (feedPreferencesChanged(context.preferences, prefs)) setPreferences(prefs);
          });
        }
      } catch (err) {
        console.warn("Failed to load initial context on jobs page:", err);
        if (!cancelled) setResumeState("none");
        // The feed gate waits on accessContextReady: a partial context failure must never
        // strand the feed on skeletons, so the context counts as settled even here.
        if (!cancelled) setAccessContextReady(true);
      } finally {
        contextLoading = false;
        if (contextRerunRequested) {
          contextRerunRequested = false;
          if (!cancelled && !hasUser) loadInitialContext();
        }
      }
    }

    loadInitialContext();

    // Cold-boot recovery: on a hard navigation the mount read above can settle before the client
    // finishes restoring the session from cookies (refresh contention, slow network, or the 5s
    // auth timeout). Re-run the load once a session appears so a signed-in user never stays on
    // the guest render until a client-side remount.
    const { data: authListener } = createClient().auth.onAuthStateChange((event: string, session: any) => {
      if (cancelled || event === "SIGNED_OUT") return;
      if (!session?.user || hasUser) return;
      loadInitialContext();
    });

    const handleSubUpdate = () => {
      getProAccessStatus().then((res) => {
        setIsPro(res.isPro);
        setIsProDefinitive(Boolean(res.isDefinitive));
      });
    };

    const handlePreferencesUpdate = () => {
      getAuthUser().then(async (currentUser) => {
        if (!currentUser) return;
        const nextPreferences = await getUserPreferences(currentUser.id);
        if (!cancelled) setPreferences(nextPreferences);
      }).catch((error) => console.warn("Failed to refresh job preferences:", error));
    };

    const handleProfileUpdate = () => {
      handlePreferencesUpdate();
      getCandidateProfile().then((cp) => {
        if (cp && cp.confirmedAt) {
          setCandidate(cp);
        } else {
          setCandidate(null);
        }
        setResumeState(cp?.confirmedAt ? "confirmed" : cp ? "unconfirmed" : "none");
      });
    };

    const handleTrackerUpdate = () => {
      getTrackedApplications(user?.id).then((apps) => {
        if (!cancelled) {
          setTrackedApplications(apps);
          const savedApps = apps.filter((a) => a.stage === "saved");
          setSavedJobIds(savedApps.map((a) => a.jobId || "").filter(Boolean));
          const appliedApps = apps.filter((a) => a.stage === "applied");
          setAppliedJobIds(appliedApps.map((a) => a.jobId || "").filter(Boolean));
          setAppliedCount(appliedApps.length);
        }
      });
    };

    window.addEventListener("careermonke_pro_updated", handleSubUpdate);
    window.addEventListener("careermonke_auth_updated", handleSubUpdate);
    window.addEventListener("careermonke_profile_updated", handleProfileUpdate);
    window.addEventListener("careermonke_preferences_updated", handlePreferencesUpdate);
    window.addEventListener("careermonke_tracker_updated", handleTrackerUpdate);
    return () => {
      cancelled = true;
      authListener.subscription.unsubscribe();
      window.removeEventListener("careermonke_pro_updated", handleSubUpdate);
      window.removeEventListener("careermonke_auth_updated", handleSubUpdate);
      window.removeEventListener("careermonke_profile_updated", handleProfileUpdate);
      window.removeEventListener("careermonke_preferences_updated", handlePreferencesUpdate);
      window.removeEventListener("careermonke_tracker_updated", handleTrackerUpdate);
    };
    // Mount-once bootstrap + event subscriptions. user?.id is read inside the
    // tracker handler via closure; re-running on its change would duplicate
    // the initial load. Intentional empty deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hasConfirmedResume = Boolean(candidate && candidate.confirmedAt);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState(false);
  const [autoLoadPaused, setAutoLoadPaused] = useState(false);
  // One next-page request at a time; reset (abort + stale) when the list query (filters/tab/search/sort) changes.
  const pageLoaderRef = useRef(createNextPageLoader<GetJobsResult>());
  const loadedPageRef = useRef(1);
  const cursorRef = useRef<string | null>(null);
  // Keyset anchor for the feed tail (the cards served past the matched pool): page N+1 continues where N
  // stopped instead of re-reading the newest rows. Cleared with the cursor whenever the query changes.
  const tailCursorRef = useRef<string | null>(null);
  const hasNextPageRef = useRef(false);
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const autoLoadArmedRef = useRef(true);
  // Bounded look-ahead (see refillTarget): the rendered page the reader has read into, the
  // last page the current request chain aims for, and ONE coalesced refill asked for while that
  // chain runs. chainGenRef ends a chain between requests on query reset or unmount.
  const reachedPageRef = useRef(1);
  const refillTargetRef = useRef(1);
  const pendingRefillRef = useRef(false);
  const chainGenRef = useRef(0);
  // Cursors this query has consumed, to detect a server that repeats one instead of advancing.
  const seenCursorsRef = useRef<Set<string>>(new Set());
  // Reader progress: distinct cards that have actually been on screen for this query. Client re-ranking
  // can insert later pages above earlier cards, so page boundaries in the displayed list are not progress.
  const seenJobIdsRef = useRef<Set<string>>(new Set());
  // The card the reader is looking at when a background page is applied, held in place after render.
  const scrollAnchorRef = useRef<{ id: string; top: number } | null>(null);
  // True once the reader has moved the page themselves (wheel, touch, keys, scrollbar drag, jump) since the
  // last background append. Our own anchor correction is excluded, so re-ranked appends never count as reading.
  const readerScrolledRef = useRef(false);
  const programmaticScrollRef = useRef(false);
  const programmaticRafOuterRef = useRef(0);
  const programmaticRafInnerRef = useRef(0);
  useEffect(() => () => {
    cancelAnimationFrame(programmaticRafOuterRef.current);
    cancelAnimationFrame(programmaticRafInnerRef.current);
  }, []);
  // Page 1 of the current query; aborted when the query changes or the page unmounts.
  const firstPageAbortRef = useRef<AbortController | null>(null);
  useEffect(() => () => {
    chainGenRef.current++;
    pendingRefillRef.current = false;
    firstPageAbortRef.current?.abort();
    pageLoaderRef.current.reset();
    // A remount (React StrictMode in dev) must request page 1 again rather than keep the aborted one.
    lastQueryKeyRef.current = "";
  }, []);

  // Scroll offset to return to after a Back restore (row 69); applied once the restored rows are on screen.
  const restoreScrollYRef = useRef<number | null>(null);
  useEffect(() => {
    const y = restoreScrollYRef.current;
    if (y === null || liveJobs.length === 0) return;
    restoreScrollYRef.current = null;
    const id = requestAnimationFrame(() => window.scrollTo(0, y));
    return () => cancelAnimationFrame(id);
  }, [liveJobs]);

  // Fetch live active jobs from Supabase whenever search, category, filters, sorting, or profile updates
  useEffect(() => {
    // Wait for the initial auth/account context before the first page-1 request. Firing as a
    // guest while the cookie session is still restoring dooms that request (owner report 6 Dec:
    // it aborts at ~1.6s and a second, personalized request does the real work, doubling feed
    // load). The skeleton stays up until the context settles; the stall guard bounds slow loads.
    if (!accessContextReady) {
      setLoadingJobs(true);
      return;
    }
    // Owner P0 9 Dec: the feed used to wait here while the billing answer was unknown, so a signed-in
    // user whose subscription read failed never had a request issued at all and the stall guard turned
    // that into the error card. The server decides masking from the subscription and the bearer token,
    // so the feed does not need the client's billing answer in order to be issued.

    const isRecommended = activeTab === "recommended";
    const effectiveSortBy = sortBy;
    const effectiveCandidate = (isRecommended || sortBy === "match") ? candidate : null;
    const effectivePreferences = (isRecommended || sortBy === "match") ? preferences : null;

    // The Applied, Saved and Liked tabs list what the user already stored (trackedApplications, loaded with the
    // account context above) and resolve card details per id in the effect below. None of them runs the feed
    // pipeline (the 1000-row jobs_public pool plus the pro call), which is what made them take 12-22 s.
    // Nothing in the feed query applies to a stored list, so no page-1 request is issued; the sentinel key makes
    // a return to a feed tab fetch fresh instead of trusting a feed that was aborted here.
    if (activeTab === "applied" || activeTab === "saved" || activeTab === "liked") {
      lastQueryKeyRef.current = `tab:${activeTab}`;
      pageLoaderRef.current.reset();
      firstPageAbortRef.current?.abort();
      chainGenRef.current++;
      pendingRefillRef.current = false;
      hasNextPageRef.current = false;
      setHasNextPage(false);
      setLoadingMore(false);
      setLoadMoreError(false);
      setAppliedEligibility(null);
      setLoadingJobs(false);
      return;
    }

    const queryKey = JSON.stringify({
      retryNonce,
      tab: activeTab,
      category: selectedCategory,
      search: debouncedSearch.trim(),
      remoteOnly,
      location: selectedLocation,
      level: selectedLevel,
      jobType: selectedJobType,
      countryCode: selectedCountryCode,
      workModel: selectedWorkModel,
      datePosted: selectedDatePosted,
      experience: selectedExperience,
      salaryMin: selectedSalaryMin,
      // The number carries the currency it was entered in, so the server does not read an INR target as USD.
      salaryCurrency: preferences?.salaryCurrency ?? null,
      sourceType: selectedSourceType,
      company: selectedCompany,
      excludedTitles: selectedExcludedTitles,
      includedCompanies: selectedIncludedCompanies,
      excludedCompanies: selectedExcludedCompanies,
      requiredYears: effectiveYears,
      isPro,
      sortBy: effectiveSortBy,
      candidateUpdated: effectiveCandidate?.updatedAt || null,
      preferencesUpdated: effectivePreferences?.updatedAt || null,
    });

    if (queryKey === lastQueryKeyRef.current) {
      return;
    }
    lastQueryKeyRef.current = queryKey;

    // Row 69: Back from a card tap returns to the saved list and scroll offset instead of reloading page 1.
    const restored = readFeedSnapshot(queryKey);
    if (restored) {
      chainGenRef.current++;
      pendingRefillRef.current = false;
      autoLoadArmedRef.current = false;
      reachedPageRef.current = restored.loadedPage;
      loadedPageRef.current = restored.loadedPage;
      refillTargetRef.current = restored.loadedPage;
      hasNextPageRef.current = restored.hasNextPage;
      cursorRef.current = null;
      tailCursorRef.current = null;
      seenCursorsRef.current = new Set();
      seenJobIdsRef.current = new Set();
      scrollAnchorRef.current = null;
      liveJobsRef.current = restored.rows;
      restoreScrollYRef.current = restored.scrollY;
      setLoadMoreError(false);
      setAutoLoadPaused(false);
      setLoadingMore(false);
      setPage(restored.loadedPage);
      setLiveJobs(restored.rows);
      setTotalCount(restored.totalCount);
      setTotalCountScope(restored.totalCountScope);
      setHasNextPage(restored.hasNextPage);
      setLoadingJobs(false);
      return;
    }

    pageLoaderRef.current.reset();
    firstPageAbortRef.current?.abort();
    const firstPage = new AbortController();
    firstPageAbortRef.current = firstPage;
    chainGenRef.current++;
    // The warm-up supplies the first pages; the tail sentinel waits for a real downward gesture.
    autoLoadArmedRef.current = false;
    pendingRefillRef.current = false;
    reachedPageRef.current = 1;
    refillTargetRef.current = 1;
    seenCursorsRef.current = new Set();
    seenJobIdsRef.current = new Set();
    scrollAnchorRef.current = null;
    setLoadingMore(false);
    setLoadMoreError(false);
    setAutoLoadPaused(false);
    setLoadingJobs(true);
    setPage(1);
    loadedPageRef.current = 1;
    cursorRef.current = null;
    tailCursorRef.current = null;
    hasNextPageRef.current = false;

    getLiveJobs({
      page: 1,
      pageSize: FEED_PAGE_SIZE,
      category: selectedCategory,
      search: debouncedSearch,
      remoteOnly,
      location: selectedLocation,
      level: selectedLevel,
      jobType: selectedJobType,
      countryCode: selectedCountryCode,
      workModel: selectedWorkModel,
      datePosted: selectedDatePosted,
      experience: selectedExperience,
      salaryMin: selectedSalaryMin,
      // The number carries the currency it was entered in, so the server does not read an INR target as USD.
      salaryCurrency: preferences?.salaryCurrency ?? null,
      sourceType: selectedSourceType,
      company: selectedCompany,
      excludedTitles: selectedExcludedTitles,
      includedCompanies: selectedIncludedCompanies,
      excludedCompanies: selectedExcludedCompanies,
      requiredYears: effectiveYears,
      isPro,
      sortBy: effectiveSortBy,
      candidate: effectiveCandidate,
      preferences: effectivePreferences,
      signal: firstPage.signal,
    })
      .then((res) => {
        if (queryKey === lastQueryKeyRef.current && !firstPage.signal.aborted) {
          liveJobsRef.current = res.jobs;
          resetUnresolvedLogos(); // new query/source: logo failures from the previous list do not carry over
          setLiveJobs(res.jobs);
          setTotalCount(res.totalCount);
          setTotalCountScope(res.totalCountScope ?? "matched");
          setHasNextPage(Boolean(res.hasNextPage));
          cursorRef.current = res.nextCursor ?? null;
          tailCursorRef.current = res.tailCursor ?? null;
          if (res.nextCursor) seenCursorsRef.current.add(res.nextCursor);
          hasNextPageRef.current = Boolean(res.hasNextPage);
          // The server's own isPro is authoritative for what it sent us. While the client's billing answer
          // is still unknown, adopt it for rendering so a Pro user is not drawn as Free (and a Free user is
          // never drawn as Pro, since the server masks their rows anyway). A definitive answer is never
          // overridden here.
          if (!isProDefinitive && typeof res.isPro === "boolean") setIsPro(res.isPro);
          setIsDegraded(Boolean(res.isDegraded || res.error === "degraded"));
          setAppliedEligibility(res.appliedEligibility || null);
          setLoadingJobs(false);
          // Page 1 is on screen; warm pages 2-3 in the background, one request after another.
          if (isRecommended && res.hasNextPage && !res.isDegraded && !res.error) {
            refillTargetRef.current = PREFETCH_PAGES;
            void loadAhead();
          }
        }
      })
      .catch((err) => {
        console.warn("Failed to fetch live jobs:", err);
        if (queryKey !== lastQueryKeyRef.current || firstPage.signal.aborted) return;
        // Owner P0 (6 Dec): a failed personalized call must not blank the feed behind the error state
        // when the plain list is fine - retry once without the personalization inputs and keep that
        // list on screen. Only the error state remains if the plain call fails too.
        if (isRecommended && (effectivePreferences || effectiveCandidate)) {
          getLiveJobs({
            page: 1,
            pageSize: FEED_PAGE_SIZE,
            category: selectedCategory,
            search: debouncedSearch,
            remoteOnly,
            location: selectedLocation,
            level: selectedLevel,
            jobType: selectedJobType,
            countryCode: selectedCountryCode,
            workModel: selectedWorkModel,
            datePosted: selectedDatePosted,
            experience: selectedExperience,
            salaryMin: selectedSalaryMin,
            // The number carries the currency it was entered in, so the server does not read an INR target as USD.
            salaryCurrency: preferences?.salaryCurrency ?? null,
            sourceType: selectedSourceType,
            company: selectedCompany,
            excludedTitles: selectedExcludedTitles,
            includedCompanies: selectedIncludedCompanies,
            excludedCompanies: selectedExcludedCompanies,
            requiredYears: effectiveYears,
            isPro,
            sortBy: effectiveSortBy,
            candidate: null,
            preferences: null,
            signal: firstPage.signal,
          })
            .then((res) => {
              if (queryKey === lastQueryKeyRef.current && !firstPage.signal.aborted && !res.error && !res.isDegraded) {
                liveJobsRef.current = res.jobs;
                resetUnresolvedLogos();
                setLiveJobs(res.jobs);
                setTotalCount(res.totalCount);
                setTotalCountScope(res.totalCountScope ?? "matched");
                setHasNextPage(Boolean(res.hasNextPage));
                cursorRef.current = res.nextCursor ?? null;
                tailCursorRef.current = res.tailCursor ?? null;
                if (res.nextCursor) seenCursorsRef.current.add(res.nextCursor);
                hasNextPageRef.current = Boolean(res.hasNextPage);
                setAppliedEligibility(res.appliedEligibility || null);
                setIsDegraded(false);
                setLoadingJobs(false);
              } else if (queryKey === lastQueryKeyRef.current && !firstPage.signal.aborted) {
                setIsDegraded(true);
                setLoadingJobs(false);
              }
            })
            .catch(() => {
              if (queryKey === lastQueryKeyRef.current && !firstPage.signal.aborted) {
                setIsDegraded(true);
                setLoadingJobs(false);
              }
            });
          return;
        }
        setIsDegraded(true);
        setLoadingJobs(false);
      });
    // loadAhead is this render's closure over the same query; queryKey above owns re-running.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    retryNonce,
    selectedCategory,
    debouncedSearch,
    remoteOnly,
    selectedLocation,
    selectedLevel,
    selectedJobType,
    selectedCountryCode,
    selectedWorkModel,
    selectedDatePosted,
    selectedExperience,
    selectedSalaryMin,
    selectedSourceType,
    selectedCompany,
    selectedExcludedTitles,
    selectedIncludedCompanies,
    selectedExcludedCompanies,
    effectiveYearsKey,
    isPro,
    isProDefinitive,
    accessContextReady,
    user,
    sortBy,
    activeTab,
    candidate,
    preferences,
  ]);

  // One ordered request chain toward refillTargetRef, following real continuations one at a time.
  // Short, empty or duplicate-only pages do not stop it while the server reports more; it pauses on a
  // stalled cursor, on a whole chain that added nothing, and on errors (never advancing past the
  // failed continuation). A query reset or unmount ends it between requests.
  const loadAhead = async () => {
    const loader = pageLoaderRef.current;
    if (loader.busy) {
      pendingRefillRef.current = true;
      return;
    }
    const gen = chainGenRef.current;
    const isRecommended = activeTab === "recommended";
    const effectiveSortBy = sortBy;
    const effectiveCandidate = (isRecommended || sortBy === "match") ? candidate : null;
    const effectivePreferences = (isRecommended || sortBy === "match") ? preferences : null;
    setLoadingMore(true);
    setLoadMoreError(false);
    let outcome: PageLoadOutcome = "applied";
    let requested = 0;
    let grew = false;
    let stalled = false;

    try {
    while (!stalled && gen === chainGenRef.current && hasNextPageRef.current && loadedPageRef.current < refillTargetRef.current) {
      const nextPage = loadedPageRef.current + 1;
      const sentCursor = cursorRef.current;
      requested++;
      outcome = await loader.load(
        (signal) =>
          getLiveJobs({
            page: nextPage,
            pageSize: FEED_PAGE_SIZE,
            cursor: sentCursor ?? undefined,
            tailCursor: tailCursorRef.current ?? undefined,
            category: selectedCategory,
            search: debouncedSearch,
            remoteOnly,
            location: selectedLocation,
            level: selectedLevel,
            jobType: selectedJobType,
            countryCode: selectedCountryCode,
            workModel: selectedWorkModel,
            datePosted: selectedDatePosted,
            experience: selectedExperience,
            salaryMin: selectedSalaryMin,
            // The number carries the currency it was entered in, so the server does not read an INR target as USD.
            salaryCurrency: preferences?.salaryCurrency ?? null,
            sourceType: selectedSourceType,
            company: selectedCompany,
            excludedTitles: selectedExcludedTitles,
            includedCompanies: selectedIncludedCompanies,
            excludedCompanies: selectedExcludedCompanies,
            requiredYears: effectiveYears,
            isPro,
            sortBy: effectiveSortBy,
            candidate: effectiveCandidate,
            preferences: effectivePreferences,
            signal,
          }),
        (res) => {
          // Degraded/forbidden pages are failures: nothing is applied and the cursor stays put.
          if (res.isDegraded || res.error) throw new Error(res.error || "degraded");
          // Server order kept; ids already shown or repeated within this page are skipped.
          const prevRows = liveJobsRef.current;
          const nextRows = appendPage(prevRows, res.jobs);
          const added = nextRows.slice(prevRows.length);
          if (added.length) {
            grew = true;
            // Re-ranking may place new cards above the reader; remember their card to hold it in place.
            scrollAnchorRef.current ??= readScrollAnchor();
          }
          stalled = isStalledCursor(sentCursor, res, seenCursorsRef.current);
          if (res.nextCursor) seenCursorsRef.current.add(res.nextCursor);
          liveJobsRef.current = nextRows;
          setLiveJobs(nextRows);
          setHasNextPage(Boolean(res.hasNextPage));
          setPage(nextPage);
          loadedPageRef.current = nextPage;
          cursorRef.current = res.nextCursor ?? null;
          tailCursorRef.current = res.tailCursor ?? null;
          hasNextPageRef.current = Boolean(res.hasNextPage);
          if (res.totalCount) setTotalCount(res.totalCount);
          if (res.totalCountScope) setTotalCountScope(res.totalCountScope);
        }
      );
      if (outcome !== "applied") break;
    }
    } catch {
      // An unexpected throw must end as the Retry state, never leave "Loading Positions..." on screen.
      outcome = "error";
    }
    // A stale chain belongs to an old query or an unmounted page; its reset already cleared state.
    // Superseded by a query reset: the reset owns the flags. A stale outcome on the CURRENT generation clears its own label.
    if (gen !== chainGenRef.current) return;
    setLoadingMore(false);
    if (outcome === "stale") return;
    if (outcome === "error") {
      // Recovery is the Retry button at this same continuation, never a queued refill.
      pendingRefillRef.current = false;
      setLoadMoreError(true);
      return;
    }
    const paused = stalled || (requested > 0 && !grew && hasNextPageRef.current);
    setAutoLoadPaused(paused);
    if (paused) {
      pendingRefillRef.current = false;
    } else if (pendingRefillRef.current) {
      pendingRefillRef.current = false;
      reachPage(reachedPageRef.current);
    }
  };

  // The reader reached rendered page `page` (a page's worth of cards seen, or the tail with a gesture).
  // Repeated reports coalesce: the deepest page wins and a running chain re-checks once it settles.
  const reachPage = (page: number) => {
    reachedPageRef.current = Math.max(reachedPageRef.current, page);
    if (pageLoaderRef.current.busy) {
      pendingRefillRef.current = true;
      return;
    }
    const target = hasNextPageRef.current ? refillTarget(loadedPageRef.current, reachedPageRef.current) : null;
    if (target === null) return;
    refillTargetRef.current = target;
    void loadAhead();
  };

  // Load More / Retry: the user's own intent. Retry resumes the unfinished chain at the failed
  // continuation; otherwise one more bounded refill.
  const handleLoadMore = () => {
    autoLoadArmedRef.current = false;
    if (refillTargetRef.current <= loadedPageRef.current) refillTargetRef.current = loadedPageRef.current + PREFETCH_PAGES;
    void loadAhead();
  };

  // getLiveJobs always reports hasNextPage; a totalCount fallback would show a phantom button once
  // duplicates are dropped (shown < total while the server has no next page).
  const canLoadMore = activeTab === "recommended" && hasNextPage;

  // Keep the feed supplied while scrolling on every screen size. Cards the reader has seen drive the
  // bounded refill; the tail sentinel is the fallback when the reader outruns the network, and it still
  // needs a fresh downward gesture (anchoring after an append is not input).
  useEffect(() => {
    const el = loadMoreSentinelRef.current;
    if (!el || !canLoadMore || loadMoreError || autoLoadPaused || loadingJobs || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (autoLoadArmedRef.current && entries.some((e) => e.isIntersecting)) {
          autoLoadArmedRef.current = false;
          reachPage(loadedPageRef.current);
        }
      },
      { rootMargin: "400px 0px" }
    );
    observer.observe(el);
    // Only cards that are actually on screen count. Initial callbacks of a recreated observer report the
    // same visible cards again, and appended/re-ranked cards land off screen (see the scroll anchor), so
    // neither adds progress; reading past a page's worth of cards does.
    const cardObserver = new IntersectionObserver((entries) => {
      const cardsBefore = Array.from(document.querySelectorAll<HTMLElement>("[data-job-id]"));
      let furthestSeenBefore = -1;
      cardsBefore.forEach((c, i) => {
        if (seenJobIdsRef.current.has(c.dataset.jobId ?? "")) furthestSeenBefore = i;
      });
      for (const e of entries) {
        const id = (e.target as HTMLElement).dataset.jobId;
        if (e.isIntersecting && id) seenJobIdsRef.current.add(id);
      }
      // Depth is the count of distinct cards seen. A reader-driven jump (scrollbar drag, End) lands on cards far
      // below the furthest one seen, skipping the ones between; after reader scrolling those skipped cards count
      // as passed. Measured against the furthest SEEN card in the current order, so re-ranked appends (which move
      // seen cards down) never create a gap, and nothing counts without reader scrolling.
      let depth = seenJobIdsRef.current.size;
      if (readerScrolledRef.current) {
        let furthestVisible = -1;
        for (const e of entries) {
          if (e.isIntersecting) furthestVisible = Math.max(furthestVisible, cardsBefore.indexOf(e.target as HTMLElement));
        }
        // Cards strictly between the previous furthest seen card and the visible ones were skipped, not read.
        const skipped = furthestVisible > furthestSeenBefore ? furthestVisible - furthestSeenBefore - 1 : 0;
        depth += skipped;
      }
      const page = Math.floor((depth - 1) / FEED_PAGE_SIZE) + 1;
      if (page > reachedPageRef.current) reachPage(page);
    });
    document.querySelectorAll("[data-job-id]").forEach((card) => cardObserver.observe(card));
    let frame = 0;
    let touchY: number | null = null;
    // A gesture near the tail during a running chain is not lost: reachPage keeps ONE pending refill.
    const armFromInput = () => {
      autoLoadArmedRef.current = true;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const rect = el.getBoundingClientRect();
        if (autoLoadArmedRef.current && rect.top <= window.innerHeight + 400 && rect.bottom >= -400) {
          autoLoadArmedRef.current = false;
          reachPage(loadedPageRef.current);
        }
      });
    };
    const onWheel = (event: WheelEvent) => { if (event.deltaY > 0) armFromInput(); };
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.repeat || target?.closest("input,textarea,select,[contenteditable=true]")) return;
      if (["End", "PageDown", "ArrowDown", " "].includes(event.key)) armFromInput();
    };
    const onTouchStart = (event: TouchEvent) => { touchY = event.touches[0]?.clientY ?? null; };
    const onTouchMove = (event: TouchEvent) => {
      const nextY = event.touches[0]?.clientY ?? null;
      if (touchY !== null && nextY !== null && nextY < touchY) armFromInput();
      touchY = nextY;
    };
    // Only real reader input arms the jump credit (never a bare scroll event: Chrome's own scroll anchoring and
    // our anchor hold also fire scroll events). Scrollbar drags arrive as a mouse/pointer press on the page.
    const onReaderInput = () => {
      readerScrolledRef.current = true;
      window.clearTimeout(readerInputTimer);
      readerInputTimer = window.setTimeout(() => { readerScrolledRef.current = false; }, 2500);
    };
    let readerInputTimer = 0;
    // A scroll we did not cause (scrollbar drag, programmatic jump, End key) also counts; our own anchor
    // correction is instant (never smooth) and flagged, so it cannot arm this.
    const onScroll = () => { if (!programmaticScrollRef.current) onReaderInput(); };
    window.addEventListener("scroll", onScroll, { passive: true });
    const inputEvents = ["wheel", "touchmove", "pointerdown", "mousedown", "keydown"] as const;
    inputEvents.forEach((n) => window.addEventListener(n, onReaderInput, { passive: true, capture: true }));
    window.addEventListener("wheel", onWheel, { passive: true });
    window.addEventListener("keydown", onKey);
    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: true });
    return () => {
      observer.disconnect();
      cardObserver.disconnect();
      cancelAnimationFrame(frame);
      inputEvents.forEach((n) => window.removeEventListener(n, onReaderInput, { capture: true }));
      window.removeEventListener("scroll", onScroll);
      window.clearTimeout(readerInputTimer);
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
    };
    // Refresh closures when the list changes, but preserve the consumed intent across observers
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canLoadMore, loadMoreError, autoLoadPaused, loadingJobs, loadingMore, liveJobs.length]);

  const savedApps = useMemo(() => trackedApplications.filter((a) => a.stage === "saved"), [trackedApplications]);
  const appliedApps = useMemo(() => trackedApplications.filter((a) => a.stage === "applied"), [trackedApplications]);
  const savedCount = savedApps.length;

  // Background resolution for saved/applied jobs that may not be on the current page of Recommended results
  useEffect(() => {
    if (activeTab !== "saved" && activeTab !== "liked" && activeTab !== "applied") return;
    const targetApps = (activeTab === "saved" || activeTab === "liked") ? savedApps : appliedApps;
    const missingJobIds = targetApps
      .map((a) => a.jobId)
      .filter((id): id is string => Boolean(id) && !liveJobs.some((j) => j.id === id) && !resolvedJobsMap[id!]);

    if (missingJobIds.length === 0) return;

    let cancelled = false;
    Promise.allSettled(
      missingJobIds.slice(0, 15).map(async (id) => {
        const fullJob = await getLiveJobById(id, isPro);
        return { id, job: fullJob };
      })
    ).then((results) => {
      if (cancelled) return;
      const updates: Record<string, LiveJob> = {};
      for (const res of results) {
        if (res.status === "fulfilled" && res.value.job) {
          updates[res.value.id] = res.value.job;
        }
      }
      if (Object.keys(updates).length > 0) {
        setResolvedJobsMap((prev) => ({ ...prev, ...updates }));
      }
    });

    return () => {
      cancelled = true;
    };
  }, [activeTab, savedApps, appliedApps, liveJobs, resolvedJobsMap, isPro]);

  // #44: jobs whose logo has nothing left to show (every candidate failed to load), reported by the rendered cards.
  const [unresolvedLogoIds, setUnresolvedLogoIds] = useState<ReadonlySet<string>>(() => new Set());
  const autoHiddenFetchesRef = useRef(0);
  const [hiddenFetchCapped, setHiddenFetchCapped] = useState(false);
  // Expiry time per unresolved job, drained by ONE sweep timer (kept in a ref and cleared on reset and unmount).
  const logoUnresolvedExpiryRef = useRef<Map<string, number>>(new Map());
  const logoSweepTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleLogoSweep = useCallback((delayMs: number) => {
    if (logoSweepTimerRef.current !== null) clearTimeout(logoSweepTimerRef.current);
    logoSweepTimerRef.current = setTimeout(() => {
      logoSweepTimerRef.current = null;
      const now = Date.now();
      const expired: string[] = [];
      let nextAt = Infinity;
      logoUnresolvedExpiryRef.current.forEach((at, id) => {
        if (at <= now) expired.push(id);
        else if (at < nextAt) nextAt = at;
      });
      expired.forEach((id) => logoUnresolvedExpiryRef.current.delete(id));
      if (expired.length) {
        setUnresolvedLogoIds((prev) => {
          const next = new Set(prev);
          expired.forEach((id) => next.delete(id));
          return next.size === prev.size ? prev : next;
        });
      }
      if (nextAt !== Infinity) scheduleLogoSweep(Math.max(0, nextAt - now));
    }, delayMs);
  }, []);
  const markLogoUnresolved = useCallback((id: string) => {
    setUnresolvedLogoIds((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
    // Same memory as CompanyLogo's failed-image cache: after FAILED_LOGO_TTL_MS the job is shown again and its
    // logo is retried (a fresh failure hides it again).
    if (!logoUnresolvedExpiryRef.current.has(id)) {
      logoUnresolvedExpiryRef.current.set(id, Date.now() + FAILED_LOGO_TTL_MS);
      if (logoSweepTimerRef.current === null) scheduleLogoSweep(FAILED_LOGO_TTL_MS);
    }
  }, [scheduleLogoSweep]);
  const resetUnresolvedLogos = useCallback(() => {
    if (logoSweepTimerRef.current !== null) clearTimeout(logoSweepTimerRef.current);
    logoSweepTimerRef.current = null;
    logoUnresolvedExpiryRef.current.clear();
    autoHiddenFetchesRef.current = 0;
    setHiddenFetchCapped(false);
    setUnresolvedLogoIds((prev) => (prev.size ? new Set() : prev));
  }, []);
  useEffect(() => () => {
    if (logoSweepTimerRef.current !== null) clearTimeout(logoSweepTimerRef.current);
    logoSweepTimerRef.current = null;
  }, []);

  // Filtered Jobs based on activeTab, client-side secondary filters, and hidden ids
  const filteredJobs = useMemo(() => {
    let sourceJobs: LiveJob[];
    const isSavedTab = activeTab === "saved" || activeTab === "liked";
    const isAppliedTab = activeTab === "applied";

    if (isSavedTab) {
      sourceJobs = savedApps.map((app) => {
        const found = liveJobs.find((j) => j.id === app.jobId) || (app.jobId ? resolvedJobsMap[app.jobId] : undefined);
        return trackedAppToLiveJob(app, found);
      });
    } else if (isAppliedTab) {
      sourceJobs = appliedApps.map((app) => {
        const found = liveJobs.find((j) => j.id === app.jobId) || (app.jobId ? resolvedJobsMap[app.jobId] : undefined);
        return trackedAppToLiveJob(app, found);
      });
    } else {
      sourceJobs = liveJobs;
    }

    let result = sourceJobs.filter((job) => {
      if (effectiveViewHiddenJobs) {
        return hiddenJobIds.includes(job.id);
      }
      return !hiddenJobIds.includes(job.id);
    });

    // #44 hide policy: display-only, Pro (employer visible) feed tabs only.
    result = applyLogoHidePolicy(result, { isPro, activeTab, viewingHidden: Boolean(effectiveViewHiddenJobs), unresolvedIds: unresolvedLogoIds });

    if (selectedCountryCode && selectedCountryCode.toLowerCase() !== "all") {
      result = result.filter((job) =>
        matchCountryWithStrictFallback(job.country, job.location, selectedCountryCode)
      );
    }

    if (selectedLocation) {
      result = result.filter((job) =>
        (job.location || "").toLowerCase().includes(selectedLocation.toLowerCase())
      );
    }

    if (selectedWorkModel) {
      result = result.filter((job) => matchesWorkModelFilter(job, selectedWorkModel));
    }

    if (selectedLevel) {
      result = result.filter((job) =>
        matchesExperienceLevelFilter(job, selectedLevel)
      );
    }

    if (selectedJobType) {
      result = result.filter((job) => matchesJobTypeFilter(job.type, selectedJobType));
    }

    // Same window as the server (datePostedCutoff); an unknown posting date never counts as recent.
    const postedCutoff = datePostedCutoff(selectedDatePosted);
    if (postedCutoff) {
      const cutoffMs = new Date(postedCutoff).getTime();
      result = result.filter((job) => {
        const jobTime = job.postedAt ? new Date(job.postedAt).getTime() : NaN;
        return !isNaN(jobTime) && jobTime >= cutoffMs;
      });
    }

    if (selectedExperience) {
      result = result.filter((job) => {
        // Same rules as before; a lean Pro row carries the server-derived buckets instead of the description.
        return jobMatchesExperience(job, selectedExperience);
      });
    }

    // Top matched uses the shared ranking. Most recent preserves server chronological order.
    if (shouldApplyRecommendedRanking(activeTab, sortBy)) {
      const now = Date.now(); // one snapshot for the whole sort pass, not per-comparison
      result = [...result].sort((a, b) =>
        compareByRecommendedRanking(
          a,
          b,
          candidate,
          preferences ? { preferredCountryCode: preferences.countryCode, remotePreference: preferences.remotePreference } : null,
          now
        )
      );
    }

    if (activeTab === "recommended") {
      result = capJobsPerCompany(result, 3, 30);
    }

    return result;
  }, [
    liveJobs,
    activeTab,
    savedApps,
    appliedApps,
    resolvedJobsMap,
    hiddenJobIds,
    viewHiddenJobs,
    effectiveViewHiddenJobs,
    isPro,
    unresolvedLogoIds,
    selectedCountryCode,
    selectedLocation,
    selectedWorkModel,
    selectedLevel,
    selectedJobType,
    selectedDatePosted,
    selectedExperience,
    sortBy,
    candidate,
    preferences,
  ]);

  const displayedJobs = filteredJobs;
  // True when the #44 policy removed something from this feed. An empty page then still has more to fetch, so it
  // must show the continuation tail (sentinel / Retry / Load More), never a false "no jobs" empty state.
  const logoHidAny = useMemo(() => {
    const args = { isPro, activeTab, viewingHidden: Boolean(effectiveViewHiddenJobs), unresolvedIds: unresolvedLogoIds };
    return applyLogoHidePolicy(liveJobs, args).length < liveJobs.length;
  }, [liveJobs, isPro, activeTab, effectiveViewHiddenJobs, unresolvedLogoIds]);
  // Every loaded card was hidden by the policy and more pages exist: fetch the next one ourselves. With no cards on
  // screen there is nothing to scroll, so the sentinel (which needs a fresh scroll gesture) would never fire.
  // Bounded: at most MAX_AUTO_HIDDEN_FETCHES single-page requests per incident, then the Load More button (desktop and
  // phone). Only a deliberate click or a new query re-arms the budget; a click fetches the normal refill batch.
  useEffect(() => {
    if (displayedJobs.length > 0) {
      // The budget is NOT reset here: a card that shows briefly and then fails to load must not re-arm it.
      if (hiddenFetchCapped) setHiddenFetchCapped(false);
      return;
    }
    if (!logoHidAny || !canLoadMore || loadingMore || loadingJobs || loadMoreError || autoLoadPaused || hiddenFetchCapped) return;
    if (autoHiddenFetchesRef.current >= MAX_AUTO_HIDDEN_FETCHES) {
      setHiddenFetchCapped(true);
      return;
    }
    autoHiddenFetchesRef.current += 1; // one increment = exactly one network page requested below
    autoLoadArmedRef.current = false;
    refillTargetRef.current = loadedPageRef.current + 1;
    void loadAhead();
    // handleLoadMore is a fresh closure each render over the same refs; the guards above own re-running.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [logoHidAny, displayedJobs.length, canLoadMore, loadingMore, loadingJobs, loadMoreError, autoLoadPaused, hiddenFetchCapped]);
  const handleLoadMoreClick = () => {
    // A deliberate click buys exactly one normal refill batch; if every card is still hidden afterwards the
    // budget is spent again (no new automatic pages) and the button returns. A new query resets the budget.
    autoHiddenFetchesRef.current = MAX_AUTO_HIDDEN_FETCHES;
    setHiddenFetchCapped(false);
    handleLoadMore();
  };
  // A background page re-ranked into the list must not move the card the reader is looking at: after the
  // DOM updates and before paint, scroll by however far that card moved (a no-op when nothing moved or
  // the browser's own scroll anchoring already held it).
  useLayoutEffect(() => {
    const anchor = scrollAnchorRef.current;
    if (!anchor) return;
    scrollAnchorRef.current = null;
    const card = Array.from(document.querySelectorAll<HTMLElement>("[data-job-id]")).find((el) => el.dataset.jobId === anchor.id);
    const moved = card ? card.getBoundingClientRect().top - anchor.top : 0;
    if (Math.abs(moved) >= 1) {
      programmaticScrollRef.current = true;
      window.scrollBy({ top: moved, left: 0, behavior: "instant" as ScrollBehavior });
      cancelAnimationFrame(programmaticRafOuterRef.current);
      cancelAnimationFrame(programmaticRafInnerRef.current);
      programmaticRafOuterRef.current = requestAnimationFrame(() => {
        programmaticRafInnerRef.current = requestAnimationFrame(() => { programmaticScrollRef.current = false; });
      });
    }
    readerScrolledRef.current = false;
  }, [displayedJobs]);

  // Reset only when entering a detail identity, after React commits the shorter detail DOM.
  // List offsets remain in scrollPositionRef for Back; same-job enrichment must not jump the reader.
  useLayoutEffect(() => {
    if (selectedJob?.id) window.scrollTo({ top: 0, left: 0, behavior: "instant" as ScrollBehavior });
  }, [selectedJob?.id]);

  // Analytics: a job detail view, keyed by identity so same-job enrichment does not double-count.
  useEffect(() => {
    if (selectedJob?.id) phCapture("job_viewed", { jobId: selectedJob.id });
  }, [selectedJob?.id]);

  // Similar jobs: same category first, country only as fallback; API-fetched if direct link
  const similarJobs = useMemo(() => {
    if (!selectedJob) return [];
    const pool = liveJobs.length > 1 ? liveJobs : (apiSimilarJobs.length > 0 ? apiSimilarJobs : liveJobs);
    const sameCategory = pool.filter((j) => j.id !== selectedJob.id && selectedJob.category && j.category && j.category.toLowerCase() === selectedJob.category.toLowerCase());
    const sameCountryFallback = pool.filter((j) => j.id !== selectedJob.id && (!selectedJob.category || !j.category || j.category.toLowerCase() !== selectedJob.category.toLowerCase()) && selectedJob.country && j.country && j.country.toUpperCase() === selectedJob.country.toUpperCase());
    const merged = [...sameCategory, ...sameCountryFallback];
    // Row 44 rollout: the Similar rail is a discovery feed, never the viewer's own records, so the settled hide
    // policy applies on it wherever the employer is shown (Pro with a working unlock), on any list tab.
    const visible = isPro && !selectedJob.proUnlockError
      ? merged.filter((j) => !isLogoHidden(j, { isPro: true, activeTab: "similar", viewingHidden: false, unresolvedIds: unresolvedLogoIds }))
      : merged;
    return visible.slice(0, 5);
  }, [selectedJob, liveJobs, apiSimilarJobs, isPro, unresolvedLogoIds]);

  // When opened by direct link (liveJobs is empty/minimal), fetch similar jobs from API
  useEffect(() => {
    if (!selectedJob || !selectedJob.id) return;
    if (liveJobs.length <= 1) {
      getLiveJobs({
        category: selectedJob.category || undefined,
        pageSize: 6,
      })
        .then((res) => {
          if (Array.isArray(res.jobs)) {
            setApiSimilarJobs(res.jobs.filter((j) => j.id !== selectedJob.id));
          }
        })
        .catch(() => {});
    }
  // Deps are the primitives that actually drive the refetch; depending on the
  // whole selectedJob object would re-fetch on unrelated field changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedJob?.id, selectedJob?.category, liveJobs.length]);

  // Memoize per-card fit diagnostics keyed by confirmed resume facts and job.id
  const confirmedResumeKey = candidate?.confirmedAt || "";
  const cardDiagnosticsMap = useMemo(() => {
    const map = new Map<string, FitDiagnosticsResult | null>();
    for (const job of displayedJobs) {
      map.set(job.id, getJobDiagnostics(job, candidate));
    }
    return map;
  // Keyed on confirmedAt/confirmedResumeKey: the candidate object identity
  // changes every render, so depending on it would defeat the memo.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displayedJobs, candidate?.confirmedAt, confirmedResumeKey]);

  const selectedJobTrackedApp = useMemo(() => {
    if (!selectedJob) return null;
    return (
      trackedApplications.find((a) => isMatchingTrackerJob(a, selectedJob)) || null
    );
  }, [selectedJob, trackedApplications]);

  const handleResetFilters = () => {
    dismissSaved(SAVED_CONTROL_KEYS);
    setSearch("");
    setSelectedCategory("");
    setSelectedCountryCode("");
    setRemoteOnly(false);
    setSelectedLocation("");
    setSelectedLevel("");
    setSelectedJobType("");
    setSelectedWorkModel("");
    setSelectedDatePosted("");
    setSelectedIndustry("");
    setSelectedExperience("");
    setSelectedSalaryMin("");
    setSelectedSourceType("");
    setSelectedCompany("");
    setSelectedExcludedTitles([]);
    setSelectedIncludedCompanies([]);
    setSelectedExcludedCompanies([]);
    yearsEpoch.current++;
    setSelectedYears(INHERIT_YEARS);
    setViewHiddenJobs(false);
    setSortBy("match");
    setPage(1);
    setMobileFiltersOpen(false);
    setAllFiltersDrawerOpen(false);
    setOpenDropdown(null);
    if (typeof window !== "undefined") {
      const p = new URLSearchParams(window.location.search);
      p.delete("search");
      p.delete("category");
      p.delete("categories");
      p.delete("country");
      p.delete("country_code");
      p.delete("remote");
      p.delete("location");
      p.delete("level");
      p.delete("jobType");
      p.delete("workModel");
      p.delete("datePosted");
      p.delete("industry");
      p.delete("experience");
      p.delete("salaryMin");
      p.delete("years");
      p.delete("salary");
      p.delete("sourceType");
      p.delete("source");
      p.delete("company");
      p.delete("hidden");
      p.delete("sort");
      p.delete("sortBy");
      const qs = p.toString();
      const newUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
      router.replace(newUrl, { scroll: false });
    }
  };

  const handleToggleApplied = async (job: LiveJob) => {
    if (!user) {
      handleLockedAction();
      return;
    }
    // Synchronous lock check: immediately aborts duplicate same-tick invocations
    if (inFlightAppliedRef.current.has(job.id)) return;
    inFlightAppliedRef.current.add(job.id);
    setUpdatingAppliedJobId(job.id);

    try {
      const apps = await getTrackedApplications(user.id);
      const existing = apps.find((a) => isMatchingTrackerJob(a, job));

      if (!existing) {
        // No record: create at applied
        await quickTrackJob(
          {
            id: job.id,
            title: job.title,
            company: job.company,
            location: job.location,
            salary_text: job.salary,
            apply_url: job.applyUrl,
          },
          "applied"
        );
        trackFunnelEvent("apply_completed", { path: "/jobs" });
        toast.success(`Marked "${job.title}" as applied! Added to Tracker.`);
      } else if (existing.stage === "saved") {
        // Existing saved record: move to applied, preserving notes, dates, and other fields
        await updateApplicationStage(existing.id, "applied");
        trackFunnelEvent("apply_completed", { path: "/jobs" });
        toast.success(`Marked "${job.title}" as applied! Moved to Tracker Applied tab.`);
      } else if (existing.stage === "applied") {
        // Already applied: clicking again must NOT demote it
        toast.info(`"${job.title}" is already marked as applied in Tracker.`);
      } else {
        // Any other stage (interview, offer, rejected): preserve it, notes, dates and other fields
        const stageLabel = existing.stage.charAt(0).toUpperCase() + existing.stage.slice(1);
        toast.info(`"${job.title}" is currently in ${stageLabel} stage in Tracker.`);
      }

      const updatedApps = await getTrackedApplications(user.id);
      setTrackedApplications(updatedApps);
      const appliedApps = updatedApps.filter((a) => a.stage === "applied");
      setAppliedJobIds(appliedApps.map((a) => a.jobId || "").filter(Boolean));
      setAppliedCount(appliedApps.length);

      const savedApps = updatedApps.filter((a) => a.stage === "saved");
      setSavedJobIds(savedApps.map((a) => a.jobId || "").filter(Boolean));
    } catch {
      toast.error("Could not update application status.");
    } finally {
      inFlightAppliedRef.current.delete(job.id);
      setUpdatingAppliedJobId(null);
    }
  };

  const handleSaveJob = async (job: LiveJob) => {
    if (!user) {
      toast.info("Please create a free account or sign in to like and track jobs.");
      router.push(`/signup?next=${encodeURIComponent("/jobs")}`);
      return;
    }

    // Synchronous lock check (same pattern as handleUpdateApplied):
    // immediately aborts duplicate same-tick invocations (double-click race).
    if (inFlightSaveRef.current.has(job.id)) return;
    inFlightSaveRef.current.add(job.id);

    try {
      if (savedJobIds.includes(job.id)) {
        try {
          await removeApplicationFromTracker(job.id);
          setSavedJobIds((prev) => prev.filter((id) => id !== job.id));
          toast.info(`Removed "${job.title}" from Liked Jobs.`);
        } catch {
          toast.error("Could not update saved job.");
        }
        return;
      }

      try {
        await addApplicationToTracker({
          jobId: job.id,
          title: job.title,
          company: job.company,
          location: job.location,
          salaryText: job.salary,
          applyUrl: job.applyUrl,
          compMasked: job.comp_masked === true,
          stage: "saved",
        });
        setSavedJobIds((prev) => [...prev, job.id]);
        toast.success(`Liked "${job.title}"! Saved to your tracker.`);
      } catch {
        toast.error("Could not save job.");
      }
    } finally {
      inFlightSaveRef.current.delete(job.id);
    }
  };

  const handleRetryUnlock = async (jobId: string) => {
    const selectionToken = jobSelectionGateRef.current!.begin();
    setIsRetryingUnlock(true);
    try {
      const fullJob = await getLiveJobById(jobId, isPro);
      if (fullJob && jobSelectionGateRef.current!.isCurrent(selectionToken)) {
        setSelectedJob((current) => keepSameJobLogoIdentity(fullJob, current));
        if (!fullJob.proUnlockError) {
          toast.success("Job details unlocked!");
        } else {
          toast.error("Retry failed. Details remain locked.");
        }
      }
    } catch {
      toast.error("Retry failed. Please check connection.");
    } finally {
      setIsRetryingUnlock(false);
    }
  };

  const handleLoadCompanyProfile = async () => {
    if (!isPro || !selectedJob || selectedJob.companyProfile?.jobs.status === "ready" || selectedJob.companyProfile?.jobs.status === "error") return;
    const jobId = selectedJob.id;
    try {
      const fullJob = await getLiveJobById(jobId, true);
      if (fullJob && selectedJob?.id === jobId) setSelectedJob((current) => current?.id === jobId ? keepSameJobLogoIdentity({ ...current, ...fullJob }, current) : current);
    } catch (error) {
      console.warn("Failed to load company profile", error);
    }
  };

  const handleSelectJob = async (job: LiveJob) => {
    // Owner, 5 Dec: guests and known-Free who tap a job see the same full-page upgrade screen that
    // the Radar/Tracker nav taps show (ProUpgradeScreen); Pro opens the detail. While the plan is
    // still unknown (initial load, or signed in with no definitive answer) fall through to the detail path.
    if (shouldShowUpgradeOnTap({ contextReady: accessContextReady, isPro, isProDefinitive, signedIn: Boolean(user) })) {
      // Capture the list offset so "Back to all jobs" returns to the same scroll position,
      // and open the upgrade screen from the top like the detail view does.
      if (typeof window !== "undefined") {
        scrollPositionRef.current = window.scrollY;
        window.scrollTo({ top: 0, left: 0, behavior: "instant" as ScrollBehavior });
      }
      setJobTapUpgradeOpen(true);
      return;
    }
    const selectionToken = jobSelectionGateRef.current!.begin();
    pendingJobIdRef.current = null;
    // Only a LIST offset is worth restoring on Back. Opening another job (Similar jobs) from inside a detail page
    // must keep the list offset captured when the first detail opened, not the reader's detail scroll.
    if (typeof window !== "undefined" && !selectedJob) {
      scrollPositionRef.current = window.scrollY;
    }
    setSelectedJob(job);
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      params.set("id", job.id);
      window.history.pushState(
        { jobId: job.id, scrollPos: scrollPositionRef.current },
        "",
        `${window.location.pathname}?${params.toString()}`
      );
    }
    // Fetch full job record with description if missing, short, or has unlock error
    if (job.lean || !job.description || job.description.length < 50 || job.proUnlockError) {
      try {
        const fullJob = await getLiveJobById(job.id, isPro);
        if (fullJob && jobSelectionGateRef.current!.isCurrent(selectionToken)) {
          if (typeof job.matchScore === "number" && fullJob.scoreRevision && fullJob.scoreRevision === job.scoreRevision) {
            fullJob.matchScore = job.matchScore;
          }
          setSelectedJob(keepSameJobLogoIdentity({ ...fullJob, lean: false, experienceBuckets: undefined }, job));
        }
      } catch {}
    }
  };

  const handleBackToList = () => {
    jobSelectionGateRef.current!.cancel();
    pendingJobIdRef.current = null;
    setSelectedJob(null);
    setDetailLoading(false);
    setDetailStatus(null);
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      params.delete("id");
      params.delete("jobId");
      const nextQuery = params.toString();
      window.history.replaceState(
        { scrollPos: scrollPositionRef.current || 0 },
        "",
        nextQuery ? `${window.location.pathname}?${nextQuery}` : window.location.pathname
      );
      requestAnimationFrame(() => {
        window.scrollTo(0, scrollPositionRef.current || 0);
      });
    }
  };

  const handleUpgradeBackToList = () => {
    setJobTapUpgradeOpen(false);
    if (typeof window !== "undefined") {
      requestAnimationFrame(() => {
        window.scrollTo(0, scrollPositionRef.current || 0);
      });
    }
  };

  const handleHideJob = (e: React.MouseEvent, jobId: string) => {
    e.stopPropagation();
    // Already hidden: a repeat tap must not push a duplicate id (the count badge counts entries).
    if (hiddenJobIds.includes(jobId)) return;
    const updated = [...hiddenJobIds, jobId];
    setHiddenJobIds(updated);
    try {
      const storageKey = getScopedHiddenJobsKey(user?.id);
      localStorage.setItem(storageKey, JSON.stringify(updated));
    } catch {}
    toast.info(
      "Job hidden from feed",
      { autoClose: 3000 }
    );
  };

  const handleUnhideJob = (e: React.MouseEvent, jobId: string) => {
    e.stopPropagation();
    if (!hiddenJobIds.includes(jobId)) return;
    const updated = hiddenJobIds.filter((id) => id !== jobId);
    setHiddenJobIds(updated);
    try {
      const storageKey = getScopedHiddenJobsKey(user?.id);
      localStorage.setItem(storageKey, JSON.stringify(updated));
    } catch {}
    toast.info(
      "Job restored to feed",
      { autoClose: 3000 }
    );
  };

  const handleLockedAction = (e?: React.MouseEvent) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    if (!user) {
      const currentPath =
        typeof window !== "undefined"
          ? window.location.pathname + window.location.search
          : "/jobs";
      router.push(`/login?returnTo=${encodeURIComponent(currentPath)}`);
    } else {
      setIsPaywallOpen(true);
    }
  };

  useEffect(() => {
    const roles = (user && preferences?.roles ? preferences.roles : [])
      .filter((r): r is string => typeof r === "string" && Boolean(r.trim()))
      .slice(0, 3);
    const cacheKey = `suggested-searches:v1:${roles.join("|").toLowerCase()}`;
    try {
      const cached = sessionStorage.getItem(cacheKey);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setSuggestedSearches(parsed);
          return;
        }
      }
    } catch {}
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    const qs = roles.length ? `?roles=${encodeURIComponent(roles.join(","))}` : "";
    fetch(`/api/jobs/suggested-searches${qs}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`status ${r.status}`))))
      .then((body) => {
        const list: SavedFilterPreset[] = Array.isArray(body?.suggestions)
          ? body.suggestions.filter(
              (x: unknown): x is SavedFilterPreset =>
                Boolean(x) && typeof (x as SavedFilterPreset).name === "string" && typeof (x as SavedFilterPreset).category === "string"
            )
          : [];
        if (list.length > 0) {
          setSuggestedSearches(list);
          try {
            sessionStorage.setItem(cacheKey, JSON.stringify(list));
          } catch {}
        }
      })
      .catch(() => {
        // fail-open: the section stays hidden
      })
      .finally(() => clearTimeout(timer));
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, preferences?.roles]);

  const handleApplySavedFilter = (preset: SavedFilterPreset) => {
    // A suggested search replaces the filters instead of stacking on them: a stale category, work model, level or
    // company from the previous state would AND with the preset and return rows that do not fit it.
    handleResetFilters();
    setSearch(preset.search ?? "");
    setSelectedCategory(preset.category ?? "");
    setRemoteOnly(preset.remoteOnly ?? false);
    toast.info(`Applied filter: "${preset.name}"`);
  };

  // Right-panel summary rows, derived only from the live filter state.
  const currentFilterRows: Array<[string, string]> = [
    ["Search", search.trim()],
    ["Country", selectedCountryCode],
    ["Location", selectedLocation],
    ["Category", selectedCategory ? jobFunctionLabel(selectedCategory) : ""],
    ["Level", parseExperienceLevels(selectedLevel).map((l) => EXPERIENCE_LEVEL_LABELS[l]).join(", ")],
    ["Job type", filterValuesLabel(JOB_TYPE_FILTER_LABELS, selectedJobType)],
    ["Work model", filterValueLabel(WORK_MODEL_FILTER_LABELS, selectedWorkModel || (remoteOnly ? "remote" : ""))],
    ["Posted", selectedDatePosted ? filterValueLabel(DATE_POSTED_FILTER_LABELS, selectedDatePosted) : ""],
    ["Company", selectedCompany],
  ].filter((row): row is [string, string] => Boolean(row[1]));

  // One score per job + candidate snapshot + scoring version: remember what each card showed, and give the
  // detail the feed score, else that remembered score (reload / job not on this page), else its computed fallback.
  const scoreSnap = matchScoreSnapshot(candidate, preferences?.updatedAt);
  // A saved-input revision also refreshes an already-open detail. Never replace a different selection.
  useEffect(() => {
    const id = selectedJob?.id;
    if (!id) return;
    let cancelled = false;
    getLiveJobById(id, isPro).then((fresh) => {
      if (cancelled || !fresh) return;
      setSelectedJob((current) => current?.id === id ? keepSameJobLogoIdentity({ ...current, ...fresh, lean: false, experienceBuckets: undefined }, current) : current);
    }).catch((error) => console.warn("Failed to refresh selected job score:", error));
    return () => { cancelled = true; };
    // selectedJob identity, rather than the full object, avoids a refresh loop after the result is set.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scoreSnap, selectedJob?.id, isPro]);
  useEffect(() => {
    rememberMatchScores(scoreSnap, liveJobs);
  }, [scoreSnap, liveJobs]);
  // A detail fetch with a newer score-input revision makes that card's feed score stale: invalidate it there too.
  useEffect(() => {
    if (selectedJob) setLiveJobs((prev) => reconcileFeedWithDetail(prev, selectedJob, SCORE_REVISION_CHECK_ENABLED));
  }, [selectedJob]);
  // Paid-only score: entitlement is applied before any feed/remembered score reaches the detail (see detailJobForEntitlement).
  const detailJob = useMemo(() => detailJobForEntitlement(selectedJob, liveJobs, isPro, scoreSnap), [selectedJob, liveJobs, scoreSnap, isPro]);

  // The listing view (not detail/loading) uses the desktop two-column grid with the right panel.
  const isListView = !detailLoading && !(detailStatus === "not-found" && !selectedJob) && !selectedJob;

  const activeFiltersCount =
    (search.trim() ? 1 : 0) +
    (selectedCategory ? 1 : 0) +
    (selectedCountryCode ? 1 : 0) +
    (remoteOnly || selectedWorkModel ? 1 : 0) +
    (selectedLocation ? 1 : 0) +
    (selectedLevel ? 1 : 0) +
    (selectedJobType ? 1 : 0) +
    (selectedDatePosted && selectedDatePosted !== "all" && selectedDatePosted !== "Any time" ? 1 : 0) +
    (selectedExperience && selectedExperience !== "all" && selectedExperience !== "All Experience" ? 1 : 0) +
    (selectedSalaryMin ? 1 : 0) +
    (selectedSourceType ? 1 : 0) +
    (selectedCompany ? 1 : 0) +
    (selectedExcludedTitles.length ? 1 : 0) +
    (selectedIncludedCompanies.length ? 1 : 0) +
    (selectedExcludedCompanies.length ? 1 : 0) +
    (effectiveYears.mode !== "inherit" ? 1 : 0) +
    (effectiveViewHiddenJobs ? 1 : 0);
  const hasActiveFilters = activeFiltersCount > 0;
  // Phone + saved preferences: Filters is the saved-preferences sheet (as in the reference video); its badge counts them.
  const phoneSavedFilters = Boolean(isPhone && user && preferences);
  const savedPreferenceCount = preferences
    ? activePreferenceCount(draftFromPreferences(preferences), preferences.feedConstraintsAvailable !== false && savedFeedConstraintsEnforced())
    : 0;

  // Onboarding choices shown as pre-selected on the existing controls: display only (never sent as filters, not
  // counted, no pills). A control with its own value (URL or manual) or one cleared by the user shows that instead.
  const dismissSaved = (keys: SavedControlKey[]) => {
    if (keys.length) setDismissedSaved((prev) => Array.from(new Set([...prev, ...keys])));
  };
  const savedSummary = useMemo(
    () => (user && preferences && activeTab === "recommended" ? savedPrioritiesSummary(savedControlDisplay(preferences)) : ""),
    [user, preferences, activeTab]
  );
  const savedDisplay = useMemo(() => {
    if (!user || !preferences || activeTab !== "recommended") return undefined;
    const all = savedControlDisplay(preferences);
    const out: Partial<Record<SavedControlKey, string>> = {};
    for (const k of SAVED_CONTROL_KEYS) if (all[k] && !dismissedSaved.includes(k)) out[k] = all[k];
    return out;
  }, [user, preferences, activeTab, dismissedSaved]);

  // Saved onboarding priorities shown dashed on the filter bar are display-only (they rank, never filter),
  // but the panel must not claim "No filters applied" while the bar shows them: list them, labelled as saved.
  // A control with its own explicit value is already listed above; never list the same control twice.
  const savedFilterRows: Array<[string, string]> = (
    [
      ["Country", savedDisplay?.countryCode, selectedCountryCode],
      ["Job type", savedDisplay?.jobType ? filterValuesLabel(JOB_TYPE_FILTER_LABELS, savedDisplay.jobType) : undefined, selectedJobType],
      ["Work model", savedDisplay?.workModel ? filterValueLabel(WORK_MODEL_FILTER_LABELS, savedDisplay.workModel) : undefined, selectedWorkModel || (remoteOnly ? "remote" : "")],
    ] as Array<[string, string | undefined, string]>
  )
    .filter(([, saved, explicit]) => Boolean(saved) && !explicit)
    .map(([label, saved]) => [`${label} (saved)`, saved as string] as [string, string]);

  const filterValues: JobFilterValues = useMemo(() => ({
    countryCode: selectedCountryCode,
    location: selectedLocation,
    category: selectedCategory,
    level: selectedLevel,
    jobType: selectedJobType,
    workModel: selectedWorkModel || (remoteOnly ? "remote" : ""),
    datePosted: selectedDatePosted,
    experience: selectedExperience,
    salaryMin: selectedSalaryMin,
    // The number carries the currency it was entered in, so the server does not read an INR target as USD.
    salaryCurrency: preferences?.salaryCurrency ?? null,
    sourceType: selectedSourceType,
    company: selectedCompany,
    excludedTitles: selectedExcludedTitles,
    includedCompanies: selectedIncludedCompanies,
    excludedCompanies: selectedExcludedCompanies,
    requiredYears: selectedYears,
    hidden: effectiveViewHiddenJobs,
    sort: sortBy,
  }), [
    selectedCountryCode,
    selectedLocation,
    selectedCategory,
    selectedLevel,
    selectedJobType,
    selectedWorkModel,
    remoteOnly,
    selectedDatePosted,
    selectedExperience,
    selectedSalaryMin,
    selectedSourceType,
    selectedCompany,
    selectedExcludedTitles,
    selectedIncludedCompanies,
    selectedExcludedCompanies,
    selectedYears,
    viewHiddenJobs,
    effectiveViewHiddenJobs,
    sortBy,
  ]);

  const handleFilterChange = (patch: Partial<JobFilterValues>) => {
    dismissSaved(SAVED_CONTROL_KEYS.filter((k) => patch[k] !== undefined));
    if (patch.countryCode !== undefined) setSelectedCountryCode(patch.countryCode);
    if (patch.location !== undefined) setSelectedLocation(patch.location);
    if (patch.category !== undefined) setSelectedCategory(patch.category);
    if (patch.level !== undefined) setSelectedLevel(patch.level);
    if (patch.jobType !== undefined) setSelectedJobType(patch.jobType);
    if (patch.workModel !== undefined) {
      setSelectedWorkModel(patch.workModel);
      setRemoteOnly(isRemoteOnlyWorkModel(patch.workModel));
    }
    if (patch.datePosted !== undefined) setSelectedDatePosted(patch.datePosted);
    if (patch.experience !== undefined) setSelectedExperience(patch.experience);
    if (patch.salaryMin !== undefined) setSelectedSalaryMin(String(patch.salaryMin));
    if (patch.sourceType !== undefined) setSelectedSourceType(patch.sourceType);
    if (patch.company !== undefined) setSelectedCompany(patch.company);
    if (patch.hidden !== undefined) setViewHiddenJobs(patch.hidden);
    if (patch.sort !== undefined) setSortBy(patch.sort);
    setPage(1);
  };

  const handleApplyAllFiltersNow = (updated: JobFilterValues, nextYears: ExplicitYears | null) => {
    dismissSaved(SAVED_CONTROL_KEYS);
    phCapture("filter_changed", { path: "/jobs" });
    setSelectedCountryCode(updated.countryCode || "");
    setSelectedLocation(updated.location);
    setSelectedCategory(updated.category);
    setSelectedLevel(updated.level);
    setSelectedJobType(updated.jobType);
    setSelectedWorkModel(updated.workModel);
    setRemoteOnly(isRemoteOnlyWorkModel(updated.workModel));
    setSelectedDatePosted(updated.datePosted);
    if (updated.experience !== undefined) setSelectedExperience(updated.experience);
    setSelectedSalaryMin(updated.salaryMin !== undefined ? String(updated.salaryMin) : "");
    setSelectedSourceType(updated.sourceType || "");
    setSelectedCompany(updated.company || "");
    // Sheets without list controls (desktop drawers) leave these undefined: keep the current lists.
    if (updated.excludedTitles) setSelectedExcludedTitles(updated.excludedTitles);
    if (updated.includedCompanies) setSelectedIncludedCompanies(updated.includedCompanies);
    if (updated.excludedCompanies) setSelectedExcludedCompanies(updated.excludedCompanies);
    if (nextYears) setSelectedYears(nextYears);
    setViewHiddenJobs(updated.hidden);
    setSortBy(updated.sort);
    setPage(1);
    setAllFiltersDrawerOpen(false);
    setMobileFiltersOpen(false);
  };

  /**
   * Apply contract with the drawer: returns true (applied; the drawer may close) or false (rejected; nothing was
   * applied and the drawer keeps its open state and draft). A years choice is applied only after a fresh capability
   * answer and only if nothing newer (Apply, Clear, URL restore, tab change, auth change, unmount) happened meanwhile.
   */
  const handleApplyAllFilters = (updated: JobFilterValues): boolean | Promise<boolean> => {
    const epoch = ++yearsEpoch.current; // every Apply supersedes a pending commit, filter-only ones included
    if (updated.requiredYears === undefined) { handleApplyAllFiltersNow(updated, null); return true; }
    const nextYears = normalizeExplicitYears(updated.requiredYears);
    if (nextYears.mode === "inherit") { handleApplyAllFiltersNow(updated, nextYears); return true; }
    return refreshYearsCapability().catch(() => false).then((ok) => {
      if (epoch !== yearsEpoch.current || activeTabRef.current !== "recommended") return false;
      if (!ok) {
        toast.info("Required-years filter is not available right now, so nothing was applied. Your choices are kept.");
        return false;
      }
      handleApplyAllFiltersNow(updated, nextYears);
      return true;
    });
  };

  const jobTabs: TopBarTab[] = [
    {
      id: "recommended",
      label: "For You",
      active: activeTab === "recommended",
      onClick: () => {
        setActiveTab("recommended");
        setPage(1);
      },
    },
    {
      id: "saved",
      label: "Saved",
      count: savedCount,
      active: activeTab === "saved" || activeTab === "liked",
      onClick: () => {
        setActiveTab("saved");
        setPage(1);
      },
    },
    {
      id: "applied",
      label: "Applied",
      count: appliedCount,
      active: activeTab === "applied",
      onClick: () => {
        setActiveTab("applied");
        setPage(1);
      },
    },
  ];

  return (
    <div className={`cm-jobs-reference ${isListView ? "cm-mobile-list" : "cm-mobile-detail"} min-h-screen bg-[#F8FAFC] text-[#0F172A] flex flex-col font-sans`}>
      {/* <GuideHeader /> replaced by unified AppIconRail / AppTopBar shell before and after login (!user) */}

      {/* Left Icon Rail (fixed 72px wide narrow / 240px expanded on desktop, bottom tab bar on mobile) */}
      <AppIconRail />

      {/* Main Content Area (offset by 72px or 240px on desktop) */}
      <div className={`flex-1 ${isExpanded ? "md:pl-[240px]" : "md:pl-[72px]"} flex flex-col min-w-0 pb-6 md:pb-0 lg:bg-slate-100 transition-[padding] duration-300 ease-[cubic-bezier(0.2,0,0,1)]`}>
        {/* Top bar for both guest and signed-in users: 56px, white, 1px bottom border */}
        <AppTopBar
          pageLabel="JOBS"
          tabs={jobTabs}
          searchValue={search}
          onSearchChange={setSearch}
          searchPlaceholder={isPro ? "Search by title or company" : "Search by title"}
          user={user}
          isPro={isPro}
          hidePlanPill
          // Mobile feed shows the same tabs (the old External carve-out went away with the tab itself).
          mobileTabs={isListView ? jobTabs : undefined}
        />
        <main
          id="main-content"
          data-testid="jobs-main-content"
          className={`flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 pt-3 sm:pt-4 space-y-3 pb-4 md:pb-32 lg:pb-12 ${isListView ? "lg:grid lg:grid-cols-[minmax(0,1fr)_316px] lg:grid-rows-[auto_1fr] lg:gap-x-8 lg:items-start lg:max-w-none" : ""}`}
        >
          {detailLoading ? (
            <div data-testid="job-detail-skeleton" className="max-w-[880px] lg:max-w-[1240px] w-full mx-auto space-y-4 animate-pulse">
              <div className="bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-6 space-y-4">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-xl bg-slate-200" />
                  <div className="space-y-2 flex-1">
                    <div className="w-32 h-4 bg-slate-200 rounded" />
                    <div className="w-20 h-3 bg-slate-100 rounded" />
                  </div>
                </div>
                <div className="w-3/4 h-7 bg-slate-200 rounded" />
                <div className="flex gap-2 pt-2 border-t border-[#E2E8F0]">
                  <div className="w-24 h-7 bg-slate-100 rounded-full" />
                  <div className="w-28 h-7 bg-slate-100 rounded-full" />
                  <div className="w-24 h-7 bg-slate-100 rounded-full" />
                </div>
              </div>
              <div className="bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-6 space-y-3">
                <div className="w-36 h-5 bg-slate-200 rounded" />
                <div className="w-full h-4 bg-slate-100 rounded" />
                <div className="w-5/6 h-4 bg-slate-100 rounded" />
                <div className="w-4/6 h-4 bg-slate-100 rounded" />
              </div>
            </div>
          ) : detailStatus === "not-found" && !selectedJob ? (
            <div data-testid="job-not-found-state" className="bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-10 sm:p-14 text-center space-y-3 shadow-none max-w-[880px] mx-auto">
              <div className="w-12 h-12 rounded-full bg-slate-100 text-[#475569] flex items-center justify-center mx-auto">
                <AlertCircle className="w-6 h-6" />
              </div>
              <h3 className="text-base font-bold text-[#0F172A]">Job not found</h3>
              <p className="text-xs text-[#475569] max-w-sm mx-auto">
                This job posting might have been removed or the link is invalid.
              </p>
              <div className="pt-2">
                <button
                  type="button"
                  onClick={handleBackToList}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-bold transition cursor-pointer min-h-[44px]"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to all jobs</span>
                </button>
              </div>
            </div>
          ) : jobTapUpgradeOpen ? (
            /* Same full-page upgrade screen as the Radar/Tracker nav tap (owner, 5 Dec) */
            <div className="max-w-[880px] lg:max-w-[1240px] w-full mx-auto" data-testid="job-tap-upgrade-screen">
              <div className="mb-3">
                <button
                  type="button"
                  onClick={handleUpgradeBackToList}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-white ring-1 ring-[#E2E8F0] text-[#0F172A] text-xs font-bold transition cursor-pointer min-h-[44px] hover:bg-[#F1F5F9]"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to all jobs</span>
                </button>
              </div>
              <ProUpgradeScreen
                title="Unlock Full Job Details"
                subtitle="Upgrade to Career Monke Pro to see verified employer names, locations, salary ranges, match scores and official apply links."
              />
            </div>
          ) : selectedJob ? (
            /* In-place job detail swap inside the same shell */
            <div className="max-w-[880px] lg:max-w-[1240px] w-full mx-auto">
              <JobDetailView
                job={detailJob ?? selectedJob}
                candidate={candidate}
                resumeState={resumeState}
                user={user}
                isPro={isPro}
                isSaved={savedJobIds.includes(selectedJob.id)}
                isApplied={Boolean(selectedJobTrackedApp && selectedJobTrackedApp.stage !== "saved")}
                trackedStage={selectedJobTrackedApp?.stage || null}
                isUpdatingApplied={updatingAppliedJobId === selectedJob.id}
                onSave={() => handleSaveJob(selectedJob)}
                onToggleApplied={() => handleToggleApplied(selectedJob)}
                onApply={(e) => {
                  trackFunnelEvent("apply_started", { path: "/jobs" });
                  phCapture("job_apply_clicked", { jobId: selectedJob?.id });
                  if (!isPro || selectedJob?.proUnlockError) {
                    handleLockedAction(e);
                  }
                }}
                onBack={handleBackToList}
                onHide={(e) => {
                  handleHideJob(e || ({ stopPropagation: () => {} } as any), selectedJob.id);
                  handleBackToList();
                }}
                onRetryUnlock={() => handleRetryUnlock(selectedJob.id)}
                isRetryingUnlock={isRetryingUnlock}
                similarJobs={similarJobs}
                onSelectJob={(job) => {
                  void handleSelectJob(job);
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }}
                onSimilarLogoUnresolved={markLogoUnresolved}
                isExpired={detailStatus === "expired" || selectedJob.isExpired}
                onLoadCompanyProfile={handleLoadCompanyProfile}
              />
            </div>
          ) : (
            <>
              <div className="space-y-2 sm:space-y-3 lg:col-start-1">
                {/* Desktop saved-priorities banner and "Recommended uses your saved preferences" row removed (owner, 28 Nov 09:14).
                    Saved preferences stay editable: phone Filters button and the All Filters drawer open the same sheet. */}
                {user && preferences && (
                  <PreferencesSheet
                    key={user.id}
                    ownerId={user.id}
                    isOpen={preferencesOpen}
                    onClose={() => setPreferencesOpen(false)}
                    committed={preferences}
                    accountPlan={isPro ? "pro" : isProDefinitive ? "free" : "unknown"}
                    triggerRef={phoneSavedFilters ? filtersTriggerRef : preferencesTriggerRef}
                    onSave={async (next) => {
                      // Persist once; the saved-event re-reads the row, which changes the feed query key
                      // and resets pagination through the existing loader. A failure rejects to the sheet.
                      await saveUserPreferences(next, user.id);
                      toast.success("Preferences updated. Refreshing your recommendations.");
                    }}
                  />
                )}

                {/* 3. COMPACT FILTER TOOLBAR */}
                {/* Contract assertions: sticky top-[64px] z-tk-sticky Active: Clear all mobileFiltersOpen SlidersHorizontal aria-label="Sort by" */}
                <JobFilterBar
                  filters={filterValues}
                  onChange={handleFilterChange}
                  onClearAll={handleResetFilters}
                  activeCount={phoneSavedFilters ? savedPreferenceCount : activeFiltersCount}
                  hiddenCount={hiddenJobIds.length}
                  onOpenAllFilters={() => { yearsEpoch.current++; setAllFiltersDrawerOpen(true); }}
                  onOpenMobileFilters={() => (phoneSavedFilters ? setPreferencesOpen(true) : setMobileFiltersOpen(true))}
                  isMobileFiltersOpen={phoneSavedFilters ? preferencesOpen : mobileFiltersOpen}
                  mobileFiltersTriggerRef={filtersTriggerRef}
                  allFiltersTriggerRef={allFiltersTriggerRef}
                  hasConfirmedResume={hasConfirmedResume}
                  savedDisplay={savedDisplay}
                  isPro={isPro}
                />

                <AllFiltersDrawer
                  isOpen={allFiltersDrawerOpen && !isPhone}
                  onClose={() => {
                    yearsEpoch.current++; // closing/cancelling ends the session: a pending years Apply must not commit afterwards
                    setAllFiltersDrawerOpen(false);
                    allFiltersTriggerRef.current?.focus();
                  }}
                  filters={filterValues}
                  onApply={handleApplyAllFilters}
                  onResetAll={handleResetFilters}
                  activeCount={activeFiltersCount}
                  triggerRef={allFiltersTriggerRef}
                  yearsControl={{
                    ready: yearsFilterReady === true,
                    tabSupported: activeTab === "recommended",
                    checking: yearsChecking,
                    saved: preferences && (preferences.requiredYearsMin != null || preferences.requiredYearsMax != null)
                      ? { min: preferences.requiredYearsMin ?? null, max: preferences.requiredYearsMax ?? null }
                      : null,
                  }}
                  onYearsRecheck={() => { void refreshYearsCapability(); }}
                  savedPriorities={
                    savedSummary
                      ? { summary: savedSummary, onEdit: () => { yearsEpoch.current++; setAllFiltersDrawerOpen(false); setPreferencesOpen(true); } }
                      : undefined
                  }
                  isPro={isPro}
                />

                <PhoneVideoFilters
                  isOpen={mobileFiltersOpen && isPhone}
                  onClose={() => {
                    setMobileFiltersOpen(false);
                    filtersTriggerRef.current?.focus();
                  }}
                  filters={filterValues}
                  onApply={handleApplyAllFilters}
                  triggerRef={filtersTriggerRef}
                  isPro={isPro}
                />
                <MobileFilterSheet
                  isOpen={mobileFiltersOpen && !isPhone}
                  onClose={() => {
                    setMobileFiltersOpen(false);
                    filtersTriggerRef.current?.focus();
                  }}
                  filters={filterValues}
                  onApply={handleApplyAllFilters}
                  onResetAll={handleResetFilters}
                  activeCount={activeFiltersCount}
                  hiddenCount={hiddenJobIds.length}
                  hideHiddenJobs={isPhone}
                  triggerRef={filtersTriggerRef}
                />
              </div>

              {/* Jobs List Feed & Right Rail (Main Column ~1240px, Right Rail ~316px, Gap 32px on Desktop) */}
              <div className="flex flex-col lg:flex-row gap-8 items-start w-full min-w-0 lg:col-start-1">
                {/* Left Feed Column: about 1240px max on wide desktop, flex-1 */}
                <div className="w-full lg:max-w-[1240px] flex-1 space-y-3 min-w-0">
                  {loadingJobs ? (
                    /* Skeleton Loader matching layout exactly */
                    <div className="space-y-3" data-testid="jobs-skeleton-list">
                      {[1, 2, 3, 4, 5].map((i) => (
                        <div
                          key={i}
                          className="bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-5 shadow-none space-y-4"
                        >
                          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                            <div className="flex items-start gap-3.5 min-w-0 flex-1">
                              <div className="w-12 h-12 rounded-xl bg-slate-200/80 shrink-0 animate-pulse motion-reduce:animate-none" />
                              <div className="space-y-2 flex-1 min-w-0">
                                <div className="h-4 w-48 sm:w-64 bg-slate-200/80 rounded animate-pulse" />
                                <div className="h-3.5 w-32 bg-slate-100 rounded animate-pulse" />
                                <div className="flex flex-wrap gap-1.5 pt-1">
                                  <div className="h-5 w-20 bg-slate-100 rounded-full" />
                                  <div className="h-5 w-16 bg-slate-100 rounded-full" />
                                  <div className="h-5 w-24 bg-slate-100 rounded-full" />
                                </div>
                              </div>
                            </div>
                            <div className="w-44 h-28 rounded-[16px] bg-slate-100 shrink-0 hidden sm:block animate-pulse" />
                          </div>
                          <div className="flex items-center justify-between pt-3 border-t border-[#E2E8F0]">
                            <div className="w-10 h-10 rounded-full bg-slate-100 animate-pulse" />
                            <div className="w-24 h-10 rounded-full bg-slate-200/80 animate-pulse" />
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : showsDegradedFeedState(activeTab, isDegraded) ? (
                    /* Degraded / HTTP 503 error state */
                    <div data-testid="search-degraded-state" className="bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-6 sm:p-14 text-center space-y-3 shadow-none">
                      <div className="w-12 h-12 rounded-full bg-amber-50 text-amber-600 flex items-center justify-center mx-auto">
                        <AlertCircle className="w-6 h-6" />
                      </div>
                      <h3 className="text-base font-bold text-[#0F172A]">Couldn&apos;t load jobs</h3>
                      <p className="text-xs text-[#475569] max-w-sm mx-auto">
                        We encountered a temporary issue querying the jobs directory. Please try again.
                      </p>
                      <div className="pt-2">
                        <button
                          type="button"
                          onClick={() => {
                            setIsDegraded(false);
                            setLoadingJobs(true);
                            setRetryNonce((n) => n + 1);
                          }}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-bold transition cursor-pointer min-h-[44px]"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Retry</span>
                        </button>
                      </div>
                    </div>
                  ) : displayedJobs.length === 0 && !(canLoadMore && (loadingMore || loadMoreError || autoLoadPaused || logoHidAny)) ? (
                    /* With zero cards but a running, failed or paused continuation, the list branch below renders
                       its tail (loading, Retry or Load More) instead of an empty state that would hide recovery. */
                    /* Empty state distinguishing no saved vs filtered vs no applied */
                    <div className="bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-6 sm:p-14 text-center space-y-3 shadow-none">
                      <div className="w-12 h-12 rounded-full bg-[#F1F5F9] text-[#475569] flex items-center justify-center mx-auto">
                        {activeTab === "saved" || activeTab === "liked" ? (
                          <Heart className="w-6 h-6 text-[#475569]" />
                        ) : activeTab === "applied" ? (
                          <Briefcase className="w-6 h-6 text-[#475569]" />
                        ) : (
                          <Search className="w-6 h-6" />
                        )}
                      </div>
                      <h3 className="text-base font-bold text-[#0F172A]">
                        {effectiveViewHiddenJobs
                          ? "No hidden positions"
                          : (activeTab === "saved" || activeTab === "liked")
                          ? savedCount === 0
                            ? "No saved jobs yet"
                            : "No saved jobs match your active filters"
                          : activeTab === "applied"
                          ? appliedCount === 0
                            ? "No tracked applications yet"
                            : "No applied jobs match your active filters"
                          : hasActiveFilters
                          ? "No positions match your active filters"
                          : "No positions currently found"}
                      </h3>
                      <p className="text-xs text-[#475569] max-w-sm mx-auto">
                        {effectiveViewHiddenJobs
                          ? "Positions you hide from the feed will appear here so you can unhide them anytime."
                          : (activeTab === "saved" || activeTab === "liked")
                          ? savedCount === 0
                            ? "Save roles you're interested in by clicking the bookmark/heart icon on any job card to review them later."
                            : "Try clearing or broadening your filters to view all your saved roles."
                          : activeTab === "applied"
                          ? appliedCount === 0
                            ? "Mark jobs as applied to track interview stages, application dates, and notes in one place."
                            : "Try clearing or broadening your filters to view all your applied positions."
                          : hasActiveFilters
                          ? "Try adjusting your search keyword, work model, or level filters to view more opportunities."
                          : "We refresh verified career site postings regularly. Try checking back shortly."}
                      </p>
                      {hasActiveFilters && (
                        <div className="pt-2">
                          <button
                            type="button"
                            onClick={handleResetFilters}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#F1F5F9] hover:bg-[#E2E8F0] text-[#0F172A] text-xs font-bold transition cursor-pointer min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
                          >
                            <RotateCcw className="w-3.5 h-3.5 text-[#2563EB]" />
                            <span>Reset active filters</span>
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    /* Job Cards List (Single column, 12px gap) */
                    <div className="space-y-3">
                      {appliedEligibility && appliedEligibility.countries && appliedEligibility.countries.length > 0 && (
                        <div className="text-xs text-[#64748B] px-1 py-0.5" data-testid="eligibility-banner">
                          {/* No number: appliedEligibility.filteredOut is a page or scan drop, not a corpus count
                              (the search route sets it from the served page and from the scanned candidates), so a
                              "N hidden" here claimed a corpus total it never had. The sentence alone is true. */}
                          Showing jobs eligible in {appliedEligibility.countries.join(", ")} (+ worldwide remote)
                        </div>
                      )}
                      {displayedJobs.map((job, index) => {
                        const isSaved = savedJobIds.includes(job.id);
                        const staggerDelay = Math.min(index * 0.03, 0.3);
                        const diagnostics = cardDiagnosticsMap.get(job.id) ?? getJobDiagnostics(job, candidate);
                        const matchScore = getJobMatchScore(job, candidate, isPro, Boolean(user));
                        const cardZeroSkills = Boolean(diagnostics && diagnostics.matchedSkills && diagnostics.matchedSkills.length === 0);
                        const isRecent = Boolean(job.postedAt && isPostedUnder24Hours(job.postedAt) && isEarlyApplicant(job));
                        const postedRelative = arrivalAgeLabel(job.firstSeenAt) || null;
                        const companyPills = getCompanyTagPills(job.category);
                        const locInfo = parseJobLocation(job.location);
                        const jobLevel = inferJobLevel(job.title);
                        const formattedJobType = formatJobType(job.type);

                        return (
                          <motion.article
                            key={job.id}
                            data-testid="job-card"
                            data-job-id={job.id}
                            data-tour={index === 0 ? "tour-job-details" : undefined}
                            initial={shouldReduceMotion ? false : { opacity: 0, y: 10 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={
                              shouldReduceMotion
                                ? { duration: 0.01 }
                                : { duration: 0.22, delay: staggerDelay, ease: [0.22, 1, 0.36, 1] }
                            }
                            onClick={() => handleSelectJob(job)}
                            tabIndex={0}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && e.target === e.currentTarget) {
                                handleSelectJob(job);
                              }
                            }}
                            className="group bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-4 shadow-none transition-[box-shadow,border-color] duration-200 hover:ring-[#93C5FD] focus:ring-2 focus:ring-[#93C5FD] focus:outline-none cursor-pointer min-h-fit"
                          >
                            <JobCardContent
                              job={job}
                              index={index}
                              isPro={isPro}
                              locationVisible={isPro}
                              salaryVisible={isPro}
                              isSaved={isSaved}
                              matchScore={matchScore}
                              cardZeroSkills={cardZeroSkills}
                              isRecent={isRecent}
                              postedRelative={postedRelative}
                              companyPills={companyPills}
                              locInfo={locInfo}
                              jobLevel={jobLevel}
                              formattedJobType={formattedJobType}
                              getTagColorClass={getTagColorClass}
                              formatRelativeTime={arrivalAgeLabel}
                              handleHideJob={handleHideJob}
                              isHidden={hiddenJobIds.includes(job.id)}
                              handleUnhideJob={handleUnhideJob}
                              handleToggleApplied={handleToggleApplied}
                              handleSaveJob={handleSaveJob}
                              handleSelectJob={handleSelectJob}
                              handleLockedAction={handleLockedAction}
                              onLogoUnresolved={() => markLogoUnresolved(job.id)}
                            />
                          </motion.article>
                        );
                      })}

                      {/* Load More Pagination: strictly scoped to tabs with active server-side pagination.
                          Scrolling auto-loads via the sentinel; a button appears only for error or paused recovery. */}
                      {canLoadMore && (
                        // overflow-anchor:none: otherwise scroll anchoring keeps this block in view as cards are
                        // inserted above it, the sentinel stays visible and pages chain-load.
                        <div className="pt-4 text-center [overflow-anchor:none]" aria-live="polite">
                          <div ref={loadMoreSentinelRef} data-testid="jobs-load-more-sentinel" aria-hidden="true" />
                          {loadMoreError && (
                            <p className="text-xs text-[#B91C1C] pb-2" role="alert">Couldn&apos;t load more jobs.</p>
                          )}
                          {loadingMore && <p className="text-xs text-[#475569] py-3" role="status">Loading Positions...</p>}
                          {(isPhone ? !loadingMore : (loadMoreError || autoLoadPaused || hiddenFetchCapped)) && (
                            <button
                              type="button"
                              onClick={handleLoadMoreClick}
                              disabled={loadingMore}
                              className="px-6 py-3 rounded-xl border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[#0F172A] text-xs font-bold transition shadow-none cursor-pointer disabled:opacity-60 min-h-[44px]"
                            >
                              {loadMoreError ? "Retry" : "Load More Verified Positions"}
                            </button>
                          )}
                        </div>
                      )}
                      {activeTab === "recommended" && !canLoadMore && (isPhone ? (!loadingJobs && !isDegraded && displayedJobs.length > 0) : page > 1) && (
                        <p data-testid="jobs-list-end" className="pt-4 text-center text-xs text-[#475569]">
                          {isPhone ? "You've reached the end of this recommended list for your current search and filters." : "You've reached the end of this list."}
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {/* Right Rail Column: about 316px, sticky, hidden on mobile */}
              </div>
              {/* Right panel (desktop >=1024px only): continuous white surface, listing-only content.
                  Hidden below lg, so moving it out of the list row cannot change mobile/tablet. */}
              <aside
                aria-label="Listing summary"
                data-testid="jobs-right-panel"
                className="hidden lg:block lg:col-start-2 lg:row-start-1 lg:row-span-2 lg:self-stretch bg-white border-l border-[#E2E8F0] lg:-mr-8 lg:!-mt-4 lg:-mb-12 lg:min-h-[calc(100vh-56px)]"
              >
                <div className="sticky top-14 p-4 space-y-3 max-h-[calc(100vh-56px)] overflow-y-auto">
                  {/* User Profile & Subscription Card (signed-in only) */}
                  {user && (
                    <div className="bg-white rounded-[16px] border border-[#E2E8F0] p-4 space-y-3" data-testid="sidebar-user-card">
                      <div className="flex items-center justify-between gap-2.5">
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <div className="w-8 h-8 rounded-full bg-[#2563EB] text-white font-bold text-xs flex items-center justify-center shrink-0 shadow-xs">
                            {user.email ? user.email.slice(0, 1).toUpperCase() : "U"}
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="font-bold text-sm text-[#0F172A] truncate">
                              {((user.user_metadata?.full_name as string) ||
                                (user.user_metadata?.name as string) ||
                                (candidate?.name as string) ||
                                (user.email ? user.email.split("@")[0] : "Candidate")).replace(/^\w/, (c) => c.toUpperCase())}
                            </p>
                          </div>
                        </div>
                        {isProDefinitive ? (
                          <span
                            data-testid="sidebar-plan-badge"
                            className={`px-2 py-0.5 rounded text-[11px] font-semibold shrink-0 ${
                              isPro
                                ? "bg-[#EFF6FF] text-[#1E40AF] border border-[#BFDBFE]"
                                : "bg-slate-100 text-[#475569] border border-slate-200"
                            }`}
                          >
                            {isPro ? "Pro" : "Free"}
                          </span>
                        ) : (
                          <span
                            data-testid="sidebar-plan-badge"
                            className="w-10 h-5 rounded bg-slate-100 animate-pulse shrink-0 border border-slate-200"
                            aria-hidden="true"
                          />
                        )}
                      </div>
                      <div className="border-b border-[#E2E8F0]" />
                    </div>
                  )}

                  {/* Current filter summary, derived from the live filter state */}
                  <section className="space-y-2" data-testid="current-filter-summary" aria-labelledby="current-filters-title">
                    <div className="flex items-center justify-between">
                      <h3 id="current-filters-title" className="font-bold text-sm text-[#0F172A]">Current filters</h3>
                      {currentFilterRows.length > 0 && (
                        <button
                          type="button"
                          onClick={handleResetFilters}
                          className="text-xs font-semibold text-[#2563EB] hover:underline cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] rounded"
                        >
                          Clear all
                        </button>
                      )}
                    </div>
                    {currentFilterRows.length === 0 && savedFilterRows.length === 0 ? (
                      <p className="text-xs text-[#475569]">No filters applied. Showing all listings in this tab.</p>
                    ) : (
                      <dl className="space-y-1.5 text-xs">
                        {currentFilterRows.map(([label, value]) => (
                          <div key={label} className="flex items-start justify-between gap-3">
                            <dt className="text-[#475569] shrink-0">{label}</dt>
                            <dd className="font-semibold text-[#0F172A] text-right truncate" title={value}>{value}</dd>
                          </div>
                        ))}
                        {savedFilterRows.map(([label, value]) => (
                          <div key={label} className="flex items-start justify-between gap-3">
                            <dt className="text-[#475569] shrink-0" title="From your saved preferences. It ranks your results; confirm it on the filter bar to filter strictly.">{label}</dt>
                            <dd className="font-semibold text-[#0F172A] text-right truncate" title={value}>{value}</dd>
                          </div>
                        ))}
                      </dl>
                    )}
                  </section>

                  {suggestedSearches && suggestedSearches.length > 0 && (
                  <>
                  <div className="border-b border-[#E2E8F0]" />

                  {/* Live suggestions (signed-in: saved roles first, else biggest live categories); each applies its real category filter and had results when served */}
                  <section className="space-y-2" aria-labelledby="suggested-searches-title">
                    <h3 id="suggested-searches-title" className="font-bold text-sm text-[#0F172A]">Suggested Searches</h3>
                    <div className="space-y-1.5">
                      {suggestedSearches.map((preset) => {
                        const isActive = search === preset.search || (preset.category && selectedCategory === preset.category);
                        return (
                          <button
                            key={preset.name}
                            type="button"
                            onClick={() => handleApplySavedFilter(preset)}
                            className={`w-full text-left p-2.5 rounded-xl text-xs font-medium transition cursor-pointer flex items-center gap-2.5 ${
                              isActive ? "bg-blue-50 text-[#1E3A8A] font-bold" : "hover:bg-slate-50 text-slate-700"
                            }`}
                          >
                            <span className={`w-1 h-5 rounded-full shrink-0 ${isActive ? "bg-[#2563EB]" : "bg-emerald-500"}`} />
                            <span className="truncate">{preset.name}</span>
                          </button>
                        );
                      })}
                    </div>
                  </section>
                  </>

import { shouldShowUpgradeOnTap } from "@/lib/jobs/tapEntitlement";
import { readFeedSnapshot } from "@/lib/jobs/feedBackRestore";
import React, { useState, useMemo, useCallback, useEffect, useLayoutEffect, useRef, Suspense, startTransition } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { motion, useReducedMotion } from "motion/react";
import { getLiveJobs, getLiveJobById, keepSameJobLogoIdentity, LatestJobSelectionGate, LiveJob, isEarlyApplicant, capJobsPerCompany, type GetJobsResult } from "@/lib/jobs/service";
import { getAuthUser, getUserPreferences, getUserPreferencesWithDeadline, saveUserPreferences } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/client";
import { getCandidateProfile } from "@/lib/resume/storage";
import { CandidateProfile } from "@/lib/resume/types";
import { UserPreferences } from "@/lib/auth/types";
import { TrackedApplication } from "@/lib/tracker/types";
import {
  addApplicationToTracker,
  getTrackedApplications,
  removeApplicationFromTracker,
  updateApplicationStage,
  quickTrackJob,
  isMatchingTrackerJob,
} from "@/lib/tracker/storage";
import { getProAccessStatus } from "@/lib/billing/subscription";
import AppIconRail from "@/components/shell/AppIconRail";
import { useSidebarMode } from "@/lib/sidebar";
import AppTopBar, { TopBarTab } from "@/components/shell/AppTopBar";
import "./mobile-reference.css";
import JobDetailView, { type ResumeState } from "@/components/jobs/JobDetailView";
import ProUpgradeScreen from "@/components/billing/ProUpgradeScreen";
import JobFilterBar, { JobFilterValues } from "@/components/jobs/JobFilterBar";
import { formatJobType } from "@/lib/jobs/formatJobType";
import AllFiltersDrawer from "@/components/jobs/AllFiltersDrawer";
import { matchCountryWithStrictFallback } from "@/lib/countries";
import MobileFilterSheet from "@/components/jobs/MobileFilterSheet";
import PhoneVideoFilters from "@/components/jobs/PhoneVideoFilters";
import PreferencesSheet from "@/components/jobs/PreferencesSheet";
import { activeCount as activePreferenceCount, draftFromPreferences } from "@/lib/preferences/model";
import JobCardContent from "@/components/jobs/JobCardContent";
import { applyLogoHidePolicy, isLogoHidden, welcomeRecommendedCount } from "@/lib/companies/logoDisplayPolicy";
import { phCapture } from "@/lib/analytics/posthog";
import { FAILED_LOGO_TTL_MS } from "@/components/CompanyLogo";

/** Extra network pages (one per automatic continuation) allowed per empty-feed incident under the #44 policy. */
const MAX_AUTO_HIDDEN_FETCHES = 3;
import { jobMatchesExperience } from "@/lib/jobs/leanList";
import { computeFitDiagnostics, FitDiagnosticsResult, compareByRecommendedRanking, shouldApplyRecommendedRanking, displayMatchScore, toFitInput } from "@/lib/matcher/scoring";
import { jobMatchScore } from "@/lib/matcher/displayScore";
import { detailJobForEntitlement, matchScoreSnapshot, reconcileFeedWithDetail, rememberMatchScores } from "@/lib/matcher/scoreCache";
// Rows 12/43 (default OFF): a card row replaced by a newer detail revision records the stale revision it superseded. No screen change.
const SCORE_REVISION_CHECK_ENABLED = process.env.NEXT_PUBLIC_SCORE_REVISION_CHECK_ENABLED === "true";
import type { User } from "@supabase/supabase-js";
import {
  Search,
  RotateCcw,
  Heart,
  Briefcase,
  AlertCircle,
  ArrowLeft,
} from "lucide-react";
import { toast } from "react-toastify";
import { trackFunnelEvent } from "@/lib/analytics/funnel";
import {
  EXPERIENCE_LEVEL_LABELS,
  formatExperienceLevels,
  matchesExperienceLevelFilter,
  parseExperienceLevels,
  type CanonicalExperienceLevel,
} from "@/lib/jobs/experienceLevels";
import { jobFunctionLabel } from "@/lib/jobs/jobFunctions";
import {
  DATE_POSTED_FILTER_LABELS,
  JOB_TYPE_FILTER_LABELS,
  WORK_MODEL_FILTER_LABELS,
  filterValueLabel,
  filterValuesLabel,
} from "@/lib/jobs/filterValueLabels";
import FirstJobsWelcome from "@/components/jobs/FirstJobsWelcome";
import { isRemoteOnlyWorkModel, matchesJobTypeFilter, matchesWorkModelFilter } from "@/lib/jobs/jobFilters";
import { appendPage, createNextPageLoader, FEED_PAGE_SIZE, isStalledCursor, PREFETCH_PAGES, refillTarget, type PageLoadOutcome } from "@/lib/jobs/pagination";
import { datePostedCutoff, savedFeedConstraintsEnforced } from "@/lib/preferences/feedConstraints";
import { useRequiredYearsCapability } from "@/lib/jobs/useRequiredYearsCapability";
import { INHERIT_YEARS, explicitYearsKey, normalizeExplicitYears, yearsFromUrlParam, yearsToUrlParam, type ExplicitYears } from "@/lib/jobs/requiredYears";
import { showsDegradedFeedState } from "@/lib/jobs/degradedVisibility";
import { feedPreferencesChanged, loadFeedContext } from "@/lib/jobs/feedContext";
import { arrivalAgeLabel } from "@/lib/jobs/cardAge";
import { savedControlDisplay, savedPrioritiesSummary, SAVED_CONTROL_KEYS, type SavedControlKey } from "@/lib/preferences/savedControlDisplay";
import JobsProductTour from "@/components/jobs/JobsProductTour";
import {
  consumeFirstRunMarker,
  isTourDismissed,
  markTourDismissed,
  shouldShowFirstJobsWelcome,
} from "@/lib/onboarding/firstJobsExperience";

const PaywallModal = dynamic(() => import("@/components/PaywallModal"), { ssr: false });

const GUEST_HIDDEN_JOBS_KEY = "cm_hidden_jobs_guest";

function getScopedHiddenJobsKey(userId?: string | null): string {
  if (userId && userId.trim()) {
    return `cm_hidden_jobs_${userId.trim()}`;
  }
  return GUEST_HIDDEN_JOBS_KEY;
}

type JobTab = "recommended" | "saved" | "liked" | "applied";

interface SavedFilterPreset {
  name: string;
  category?: string;
  search?: string;
  remoteOnly?: boolean;
}



function trackedAppToLiveJob(app: TrackedApplication, fullJob?: LiveJob): LiveJob {
  if (fullJob) {
    return {
      ...fullJob,
      title: app.title || fullJob.title,
      company: app.company || fullJob.company,
      location: app.location || fullJob.location,
      salary: app.salaryText || fullJob.salary,
      applyUrl: app.applyUrl || fullJob.applyUrl,
      trackerNotes: app.notes || undefined,
    };
  }
  // Missing metadata stays absent or explicitly unavailable without fabrication.
  // Private application notes are stored separately in trackerNotes, never repurposing
  // the employer job description or feeding into external AI / export flows.
  const appDate = app.appliedAt || app.createdAt || "";
  return {
    id: app.jobId || app.id,
    title: app.title || "Position Title Unavailable",
    company: app.company || "Employer not specified",
    location: app.location || "Location not specified",
    salary: app.salaryText || "Pay not disclosed",
    applyUrl: app.applyUrl || "",
    description: "Original job posting details unavailable for this tracked application.",
    trackerNotes: app.notes || undefined,
    date: appDate,
    postedAt: undefined, // Never fabricate a career-page posting date
    type: "",
    category: "",
    country: "",
    directSource: false, // Never fabricate direct-ATS feed badge
    skills: [],
    remote: false,
    remoteScope: undefined,
    remoteEligibility: undefined,
  };
}

function inferJobLevel(title: string): string {
  const t = (title || "").toLowerCase();
  if (t.includes("staff") || t.includes("principal") || t.includes("lead")) return "Staff / Lead";
  if (t.includes("senior") || t.includes("sr.")) return "Senior Level";
  if (t.includes("junior") || t.includes("entry") || t.includes("associate")) return "Entry Level";
  return "";
}

function isPostedUnder24Hours(dateStr?: string): boolean {
  if (!dateStr) return false;
  const s = dateStr.trim().toLowerCase();
  if (s === "today" || s === "just now" || s.includes("minute") || s.includes("sec")) {
    return true;
  }
  const hourMatch = s.match(/^(\d+)\s*(?:h|hour|hours)(?:\s*ago)?$/);
  if (hourMatch) {
    const h = parseInt(hourMatch[1], 10);
    return h >= 0 && h < 24;
  }
  const dayMatch = s.match(/^(\d+)\s*(?:d|day|days)(?:\s*ago)?$/);
  if (dayMatch) {
    const d = parseInt(dayMatch[1], 10);
    return d < 1;
  }
  const timestamp = Date.parse(dateStr);
  if (isNaN(timestamp)) return false;
  const diffMs = Date.now() - timestamp;
  return diffMs >= 0 && diffMs < 24 * 60 * 60 * 1000;
}

function getTagColorClass(text: string): string {
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = (hash << 5) - hash + text.charCodeAt(i);
    hash |= 0;
  }
  const index = Math.abs(hash) % 4;
  const TINTS = [
    "bg-blue-50 text-[#1D4ED8] border-blue-200/70",
    "bg-emerald-50 text-emerald-800 border-emerald-200/70",
    "bg-violet-50 text-violet-800 border-violet-200/70",
    "bg-amber-50 text-amber-800 border-amber-200/70",
  ];
  return TINTS[index];
}

function formatPillLabel(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  if (trimmed.includes("-") && !trimmed.includes(" ")) {
    return trimmed
      .split("-")
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ");
  }
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function getCompanyTagPills(category?: string | null): string[] {
  if (!category || typeof category !== "string") return [];
  const pills: string[] = [];
  const seen = new Set<string>();

  const parts = category.includes("·")
    ? category.split("·")
    : category.includes(",")
    ? category.split(",")
    : [category];

  for (const part of parts) {
    const cleaned = formatPillLabel(part);
    const lower = cleaned.toLowerCase();
    if (cleaned && !seen.has(lower)) {
      seen.add(lower);
      pills.push(cleaned);
    }
  }

  return pills;
}

// Card score: the same displayMatchScore contract as the detail header and Match Insights.
/**
 * The card's gates live in jobMatchScore (src/lib/matcher/displayScore.ts), shared with the tracker badge so the two
 * surfaces cannot print different numbers for the same job. The card is the surface that may compute a local fit
 * fallback, because it holds the full row; that is the only difference, and it is the flag below.
 */
function getJobMatchScore(job: LiveJob, candidate: CandidateProfile | null, isPro: boolean, signedIn = true): number | null {
  return jobMatchScore(job, candidate, isPro, signedIn, { allowLocalFit: true });
}

function getJobDiagnostics(job: LiveJob, candidate: CandidateProfile | null): FitDiagnosticsResult | null {
  if (candidate && candidate.confirmedAt) {
    try {
      const res = computeFitDiagnostics(candidate, toFitInput(job));
      if (res && typeof res.score === "number" && !isNaN(res.score)) {
        return res;
      }
    } catch {}
  }
  return null;
}

function parseJobLocation(locationStr?: string | null): { primary: string; extraCount: number; all: string[] } {
  if (!locationStr || !locationStr.trim()) {
    return { primary: "Location unlisted", extraCount: 0, all: [] };
  }
  const raw = locationStr.trim();
  let parts: string[] = [];
  if (raw.includes(";")) {
    parts = raw.split(";").map((p) => p.trim()).filter(Boolean);
  } else if (raw.includes(" | ")) {
    parts = raw.split(" | ").map((p) => p.trim()).filter(Boolean);
  } else if (raw.includes(" / ")) {
    parts = raw.split(" / ").map((p) => p.trim()).filter(Boolean);
  } else {
    parts = [raw];
  }

  return {
    primary: parts[0] || raw,
    extraCount: Math.max(0, parts.length - 1),
    all: parts,
  };
}


/** The first laid-out job card still on screen and its viewport offset, or null when none is. */
function readScrollAnchor(): { id: string; top: number } | null {
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("[data-job-id]"))) {
    const rect = el.getBoundingClientRect();
    if (rect.height > 0 && rect.bottom > 0) return { id: el.dataset.jobId as string, top: rect.top };
  }
  return null;
}

function JobsPageInner() {
  const { isExpanded } = useSidebarMode();
  const router = useRouter();
  const shouldReduceMotion = useReducedMotion();

  // Active Tab: 'recommended' | 'liked' | 'applied' (the External tab was removed, owner 5 Dec)
  const [activeTab, setActiveTab] = useState<JobTab>("recommended");

  // In-place Selected Job for Detail View
  const [selectedJob, setSelectedJob] = useState<LiveJob | null>(null);
  const jobSelectionGateRef = useRef<LatestJobSelectionGate | null>(null);
  if (!jobSelectionGateRef.current) jobSelectionGateRef.current = new LatestJobSelectionGate();
  const pendingJobIdRef = useRef<string | null>(null);
  const scrollPositionRef = useRef<number>(0);
  const [viewHiddenJobs, setViewHiddenJobs] = useState(false);
  const [isPhone, setIsPhone] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639px)");
    const update = () => setIsPhone(mq.matches);
    update();
    mq.addEventListener?.("change", update);
    return () => mq.removeEventListener?.("change", update);
  }, []);
  const effectiveViewHiddenJobs = viewHiddenJobs && !isPhone;

  // Search & Filter state
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("");
  const [remoteOnly, setRemoteOnly] = useState(false);
  const [selectedLocation, setSelectedLocation] = useState("");
  const [selectedLevel, setSelectedLevel] = useState("");
  const [selectedJobType, setSelectedJobType] = useState("");
  const [selectedDatePosted, setSelectedDatePosted] = useState("");
  const [selectedCountryCode, setSelectedCountryCode] = useState("");
  const [selectedExperience, setSelectedExperience] = useState("");
  const [selectedWorkModel, setSelectedWorkModel] = useState("");
  const [selectedIndustry, setSelectedIndustry] = useState("");
  const [selectedSalaryMin, setSelectedSalaryMin] = useState("");
  const [selectedSourceType, setSelectedSourceType] = useState("");
  const [selectedCompany, setSelectedCompany] = useState("");
  const [selectedExcludedTitles, setSelectedExcludedTitles] = useState<string[]>([]);
  // Explicit required-years range from the All Filters drawer (null = no explicit choice; saved range then applies).
  const [selectedYears, setSelectedYears] = useState<ExplicitYears>(INHERIT_YEARS);
  // Shared readiness (server probe + this bundle's gate) with bounded freshness; unknown or failed = not ready.
  // Commit epoch for async years Apply: any newer Apply/Clear/URL restore/tab change/unmount invalidates a pending commit.
  const yearsEpoch = useRef(0);
  const activeTabRef = useRef<JobTab>("recommended");
  const { ready: yearsFilterReady, checking: yearsChecking, refresh: refreshYearsCapability } = useRequiredYearsCapability();
  // The years choice is applied only on the Recommended feed (saved/applied tabs have no numeric years predicate)
  // and only when the server says it can. Otherwise nothing is sent, nothing counts as active, the URL drops it.
  activeTabRef.current = activeTab;
  useEffect(() => { yearsEpoch.current++; }, [activeTab]);
  useEffect(() => () => { yearsEpoch.current++; }, []);
  // Same-session auth/account change (no remount): invalidate any pending years commit synchronously, drop the
  // session years choice (it belongs to the previous identity), and supersede + redo the capability check.
  useEffect(() => {
    const onAuth = () => {
      yearsEpoch.current++;
      setSelectedYears(INHERIT_YEARS);
      void refreshYearsCapability();
    };
    window.addEventListener("careermonke_auth_updated", onAuth);
    return () => window.removeEventListener("careermonke_auth_updated", onAuth);
  }, [refreshYearsCapability]);
  const effectiveYears: ExplicitYears = activeTab === "recommended" && yearsFilterReady === true ? selectedYears : INHERIT_YEARS;
  const effectiveYearsKey = explicitYearsKey(effectiveYears);
  const [selectedIncludedCompanies, setSelectedIncludedCompanies] = useState<string[]>([]);
  const [selectedExcludedCompanies, setSelectedExcludedCompanies] = useState<string[]>([]);
  const [allFiltersDrawerOpen, setAllFiltersDrawerOpen] = useState(false);
  const allFiltersTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [sortBy, setSortBy] = useState<"match" | "newest">("match");
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  // Saved-preference values the user has cleared or replaced on the controls this visit.
  const [dismissedSaved, setDismissedSaved] = useState<SavedControlKey[]>([]);
  const preferencesTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [_openDropdown, setOpenDropdown] = useState<string | null>(null);

  // Debounced search for server-side execution (300ms)
  useEffect(() => {
    const handler = setTimeout(() => {
      // Mark the filter/render pass as non-urgent so typing stays responsive
      // while the job list re-renders (concurrent feature).
      startTransition(() => {
        setDebouncedSearch(search);
      });
    }, 300);
    return () => clearTimeout(handler);
  }, [search]);

  // User state
  const [user, setUser] = useState<User | null>(null);
  // A different signed-in identity invalidates any pending years commit (the capability refresh is not tied to the account).
  useEffect(() => { yearsEpoch.current++; }, [user?.id]);

  // Hidden jobs list persisted in localStorage
  const [hiddenJobIds, setHiddenJobIds] = useState<string[]>([]);

  useEffect(() => {
    try {
      const storageKey = getScopedHiddenJobsKey(user?.id);
      const stored = localStorage.getItem(storageKey);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed)) {
          setHiddenJobIds(parsed);
          return;
        }
      }
      setHiddenJobIds([]);
    } catch {
      setHiddenJobIds([]);
    }
  }, [user?.id]);

  const [isPro, setIsPro] = useState(false);
  const [isProDefinitive, setIsProDefinitive] = useState(false);
  const [accessContextReady, setAccessContextReady] = useState(false);
  const [candidate, setCandidate] = useState<CandidateProfile | null>(null);
  // Where the viewer's resume stands, so the detail shows an honest state instead of a score (candidate stays null unless confirmed).
  const [resumeState, setResumeState] = useState<ResumeState>("loading");
  const [preferences, setPreferences] = useState<UserPreferences | null>(null);
  // Suggested Searches (owner, 9 Dec): live, per-user suggestions from /api/jobs/suggested-searches.
  // null = not loaded or unavailable: the sidebar section is then simply not rendered (fail-open,
  // never a stale hardcoded list).
  const [suggestedSearches, setSuggestedSearches] = useState<SavedFilterPreset[] | null>(null);
  const [trackedApplications, setTrackedApplications] = useState<TrackedApplication[]>([]);
  const [resolvedJobsMap, setResolvedJobsMap] = useState<Record<string, LiveJob>>({});
  const [savedJobIds, setSavedJobIds] = useState<string[]>([]);
  const [_appliedJobIds, setAppliedJobIds] = useState<string[]>([]);
  const [appliedCount, setAppliedCount] = useState<number>(0);
  const [updatingAppliedJobId, setUpdatingAppliedJobId] = useState<string | null>(null);
  const inFlightAppliedRef = useRef<Set<string>>(new Set());
  const inFlightSaveRef = useRef<Set<string>>(new Set());
  const filtersTriggerRef = useRef<HTMLButtonElement | null>(null);
  const filterDialogRef = useRef<HTMLDivElement | null>(null);
  const hasInitializedFromUrl = useRef(false);
  const [isPaywallOpen, setIsPaywallOpen] = useState(false);
  const [jobTapUpgradeOpen, setJobTapUpgradeOpen] = useState(false);
  const [isRetryingUnlock, setIsRetryingUnlock] = useState(false);
  const [page, setPage] = useState(1);
  const [hasNextPage, setHasNextPage] = useState<boolean>(false);

  // Live Supabase Jobs Data
  const [liveJobs, setLiveJobs] = useState<LiveJob[]>([]);
  // Authoritative rows for growth checks. The look-ahead chain runs several requests from the
  // closure of the render that started it, so reading the liveJobs state there would compare a new
  // page against stale rows and report growth for an all-duplicate page. This ref is updated
  // synchronously wherever a page is applied.
  const liveJobsRef = useRef<LiveJob[]>([]);
  useEffect(() => {
    liveJobsRef.current = liveJobs;
  }, [liveJobs]);
  // null = unknown (a degraded answer reported no total). Never a row count in place of it.
  const [totalCount, setTotalCount] = useState<number | null>(0);
  const [totalCountScope, setTotalCountScope] = useState<"matched" | "unfiltered_estimate">("matched");
  const [appliedEligibility, setAppliedEligibility] = useState<{ countries: string[]; filteredOut: number } | null>(null);
  const [loadingJobs, setLoadingJobs] = useState<boolean>(true);
  const [isDegraded, setIsDegraded] = useState<boolean>(false);
  const [retryNonce, setRetryNonce] = useState<number>(0);

  // First-run welcome + guided tour: desktop (>=1024px) only; mobile/tablet Jobs is unchanged.
  const [isDesktop, setIsDesktop] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const update = () => setIsDesktop(mq.matches);
    update();
    mq.addEventListener?.("change", update);
    return () => mq.removeEventListener?.("change", update);
  }, []);
  const [welcomeOpen, setWelcomeOpen] = useState(false);
  const [tourActive, setTourActive] = useState(false);
  const welcomeTriggeredRef = useRef(false);

  useEffect(() => {
    // Once per mount; only after the verified user's recommended feed has loaded (not degraded).
    if (welcomeTriggeredRef.current || !isDesktop || loadingJobs || isDegraded || !user?.id) return;
    if (
      shouldShowFirstJobsWelcome({
        userId: user.id,
        isVerifiedUser: true,
        isRecommendedTab: activeTab === "recommended",
      })
    ) {
      welcomeTriggeredRef.current = true;
      setWelcomeOpen(true);
    }
  }, [isDesktop, loadingJobs, isDegraded, user, activeTab]);

  const finishWelcome = (levels: CanonicalExperienceLevel[] | null) => {
    if (user?.id) consumeFirstRunMarker(user.id);
    // Confirm applies the OR Level filter to the current feed/URL only (not an account preference).
    if (levels) {
      setSelectedLevel(formatExperienceLevels(levels));
      setPage(1);
    }
    setWelcomeOpen(false);
    if (user?.id && !isTourDismissed(user.id)) setTourActive(true);
  };

  const endTour = () => {
    if (user?.id) markTourDismissed(user.id);
    setTourActive(false);
  };
  const [apiSimilarJobs, setApiSimilarJobs] = useState<LiveJob[]>([]);
  const [detailLoading, setDetailLoading] = useState<boolean>(false);
  const [detailStatus, setDetailStatus] = useState<"not-found" | "expired" | null>(null);
  const lastQueryKeyRef = useRef<string>("");

  // Static export safe: Read URL query parameters client-side via window.location.search
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const qSearch = params.get("search") || params.get("q") || "";
    const qCategory = params.get("category") || params.get("categories") || "";
    const qRemote = params.get("remote") === "true";
    const qLocation = params.get("location") || "";
    const qLevel = params.get("level") || "";
    const qType = params.get("type") || params.get("jobType") || "";
    const qDate = params.get("datePosted") || params.get("date") || "";
    const qExp = params.get("experience") || params.get("exp") || "";
    const qWorkModel = params.get("workModel") || "";
    const qIndustry = params.get("industry") || "";
    const qCountry = params.get("country") || params.get("countryCode") || params.get("country_code") || "";
    const qSalaryMin = params.get("salaryMin") || params.get("salary") || "";
    const qSourceType = params.get("sourceType") || params.get("source") || "";
    const qCompany = params.get("company") || "";
    const qYears = yearsFromUrlParam(params.get("years"));
    const qHidden = params.get("hidden") === "true";
    const qTab = params.get("tab");
    const qSort = params.get("sort") || params.get("sortBy");
    const qId = params.get("id") || params.get("jobId");

    if (qYears.mode !== "inherit") setSelectedYears(qYears);
    if (qSearch) setSearch(qSearch);
    if (qCategory) setSelectedCategory(qCategory);
    // A stale remote=true next to Remote + Hybrid/Onsite (written by the old handlers) is not a Remote-only link.
    if (qRemote && (!qWorkModel || isRemoteOnlyWorkModel(qWorkModel))) setRemoteOnly(true);
    if (qLocation) setSelectedLocation(qLocation);
    if (qLevel) setSelectedLevel(qLevel);
    if (qType) setSelectedJobType(qType);
    if (qDate) setSelectedDatePosted(qDate);
    if (qExp) setSelectedExperience(qExp);
    if (qWorkModel) setSelectedWorkModel(qWorkModel);
    if (qIndustry) setSelectedIndustry(qIndustry);
    if (qSalaryMin) setSelectedSalaryMin(qSalaryMin);
    if (qCountry) setSelectedCountryCode(qCountry);
    if (qSourceType) setSelectedSourceType(qSourceType);
    if (qCompany) setSelectedCompany(qCompany);
    if (qHidden) setViewHiddenJobs(true);
    if (qSort === "match" || qSort === "newest") setSortBy(qSort);

    if (qTab === "liked" || qTab === "saved") {
      setActiveTab("saved");
    } else if (qTab === "applied") {
      setActiveTab("applied");
    } else if (qTab === "recommended" || qTab === "foryou" || qTab === "all") {
      setActiveTab("recommended");
    }

    if (qId) {
      pendingJobIdRef.current = qId;
      setDetailLoading(true);
      setDetailStatus(null);
      getLiveJobById(qId, isPro)
        .then((job) => {
          pendingJobIdRef.current = null;
          setDetailLoading(false);
          if (job) {
            if (job.isExpired || job.status === "expired" || job.status === "closed") {
              setDetailStatus("expired");
            }
            setSelectedJob(job);
          } else {
            setDetailStatus("not-found");
          }
        })
        .catch(() => {
          pendingJobIdRef.current = null;
          setDetailLoading(false);
          setDetailStatus("not-found");
        });
    }

    hasInitializedFromUrl.current = true;
  }, [isPro]);

  // Synchronize state changes back to URL query parameters
  useEffect(() => {
    if (!hasInitializedFromUrl.current) return;
    if (typeof window === "undefined") return;

    const current = new URLSearchParams(window.location.search);
    const syncParam = (key: string, val: string | null | undefined) => {
      if (val && String(val).trim()) {
        current.set(key, String(val).trim());
      } else {
        current.delete(key);
      }
    };

    syncParam("tab", activeTab === "recommended" ? null : activeTab);
    syncParam("search", debouncedSearch);
    syncParam("category", selectedCategory);
    syncParam("location", selectedLocation);
    syncParam("level", selectedLevel);
    syncParam("type", selectedJobType);
    syncParam("datePosted", selectedDatePosted);
    syncParam("experience", selectedExperience);
    syncParam("remote", remoteOnly ? "true" : null);
    syncParam("workModel", selectedWorkModel);
    syncParam("industry", selectedIndustry);
    syncParam("salaryMin", selectedSalaryMin);
    syncParam("sourceType", selectedSourceType);
    syncParam("company", selectedCompany);
    // While readiness is unknown the URL years param is left as is; once known-unavailable it is dropped.
    if (yearsFilterReady !== null) syncParam("years", yearsToUrlParam(effectiveYears));
    syncParam("country", selectedCountryCode);
    syncParam("hidden", viewHiddenJobs ? "true" : null);
    syncParam("sort", sortBy === "newest" ? "newest" : null);
    syncParam("id", selectedJob?.id || pendingJobIdRef.current || null);

    // Clean up legacy aliases
    current.delete("liked");
    current.delete("jobId");
    current.delete("sortBy");
    current.delete("q");

    const qs = current.toString();
    const newUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    if (newUrl !== currentUrl) {
      router.replace(newUrl, { scroll: false });
    }
  }, [
    activeTab,
    debouncedSearch,
    selectedCategory,
    selectedLocation,
    selectedLevel,
    selectedJobType,
    selectedDatePosted,
    selectedExperience,
    remoteOnly,
    viewHiddenJobs,
    effectiveViewHiddenJobs,
    sortBy,
    selectedWorkModel,
    selectedIndustry,
    selectedSalaryMin,
    selectedSourceType,
    selectedCompany,
    effectiveYearsKey,
    yearsFilterReady,
    selectedCountryCode,
    selectedJob,
    router,
  ]);

  // Focus trap, keyboard escape, inert background, and scroll locking for mobile filter sheet
  useEffect(() => {
    if (!mobileFiltersOpen) return;

    const dialog = filterDialogRef.current;
    if (!dialog) return;

    const focusable = dialog.querySelectorAll<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
    );
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    first?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setMobileFiltersOpen(false);
        filtersTriggerRef.current?.focus();
        return;
      }
      if (e.key === "Tab") {
        if (e.shiftKey) {
          if (document.activeElement === first) {
            e.preventDefault();
            last?.focus();
          }
        } else {
          if (document.activeElement === last) {
            e.preventDefault();
            first?.focus();
          }
        }
      }
    };

    dialog.addEventListener("keydown", handleKeyDown);
    const mainEl = document.getElementById("main-content");
    mainEl?.setAttribute("aria-hidden", "true");
    const origOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    return () => {
      dialog.removeEventListener("keydown", handleKeyDown);
      mainEl?.removeAttribute("aria-hidden");
      document.body.style.overflow = origOverflow;
    };
  }, [mobileFiltersOpen]);


  // Synchronize browser back/forward buttons with all filters, tab, and in-place detail view
  useEffect(() => {
    if (typeof window === "undefined") return;

    const handlePopState = (e: PopStateEvent) => {
      const params = new URLSearchParams(window.location.search);
      const qSearch = params.get("search") || params.get("q") || "";
      const qCategory = params.get("category") || params.get("categories") || "";
      const qRemote = params.get("remote") === "true";
      const qLocation = params.get("location") || "";
      const qLevel = params.get("level") || "";
      const qType = params.get("type") || params.get("jobType") || "";
      const qDate = params.get("datePosted") || params.get("date") || "";
      const qExp = params.get("experience") || params.get("exp") || "";
      const qCountry = params.get("country") || params.get("countryCode") || params.get("country_code") || "";
      const qWorkModel = params.get("workModel") || "";
      const qIndustry = params.get("industry") || "";
      const qSalaryMin = params.get("salaryMin") || params.get("salary") || "";
      const qSourceType = params.get("sourceType") || params.get("source") || "";
      const qCompany = params.get("company") || "";
      const qHidden = params.get("hidden") === "true";
      const qTab = params.get("tab");
      const qSort = params.get("sort") || params.get("sortBy");
      const qId = params.get("id") || params.get("jobId");

      // Every history step starts a new selection: a detail still loading for an earlier step must not land on this one.
      const popToken = jobSelectionGateRef.current!.begin();
      const popStillCurrent = () => jobSelectionGateRef.current!.isCurrent(popToken)
        && (new URLSearchParams(window.location.search).get("id") || new URLSearchParams(window.location.search).get("jobId")) === qId;

      yearsEpoch.current++;
      setSelectedYears(yearsFromUrlParam(params.get("years")));
      setSearch(qSearch);
      setSelectedCategory(qCategory);
      setRemoteOnly(qRemote && (!qWorkModel || isRemoteOnlyWorkModel(qWorkModel)));
      setSelectedLocation(qLocation);
      setSelectedLevel(qLevel);
      setSelectedJobType(qType);
      setSelectedDatePosted(qDate);
      setSelectedExperience(qExp);
      setSelectedCountryCode(qCountry);
      setSelectedWorkModel(qWorkModel);
      setSelectedIndustry(qIndustry);
      setSelectedSalaryMin(qSalaryMin);
      setSelectedSourceType(qSourceType);
      setSelectedCompany(qCompany);
      setViewHiddenJobs(qHidden);
      setSortBy(qSort === "newest" ? "newest" : "match");

      if (qTab === "liked" || qTab === "saved") {
        setActiveTab("saved");
      } else if (qTab === "applied") {
        setActiveTab("applied");
      } else {
        setActiveTab("recommended");
      }

      if (qId) {
        pendingJobIdRef.current = qId;
        // A lean list row is not a detail: Back/Forward onto it loads the full record like a row that is not on the page.
        const found = liveJobs.find((j) => j.id === qId && !j.lean);
        if (found) {
          pendingJobIdRef.current = null;
          setDetailLoading(false);
          setDetailStatus(found.isExpired ? "expired" : null);
          setSelectedJob(found);
        } else {
          setDetailLoading(true);
          setDetailStatus(null);
          getLiveJobById(qId, isPro)
            .then((job) => {
              if (!popStillCurrent()) return;
              pendingJobIdRef.current = null;
              setDetailLoading(false);
              if (job) {
                if (job.isExpired || job.status === "expired" || job.status === "closed") {
                  setDetailStatus("expired");
                }
                setSelectedJob(job);
              } else {
                setDetailStatus("not-found");
              }
            })
            .catch(() => {
              if (!popStillCurrent()) return;
              pendingJobIdRef.current = null;
              setDetailLoading(false);
              setDetailStatus("not-found");
            });
        }
      } else {
        pendingJobIdRef.current = null;
        setSelectedJob(null);
        setDetailLoading(false);
        setDetailStatus(null);
        const targetScroll = e.state?.scrollPos ?? scrollPositionRef.current ?? 0;
        requestAnimationFrame(() => {
          window.scrollTo(0, targetScroll);
        });
      }
    };

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [liveJobs, isPro]);

  // Leaving the page cancels any selection still loading, so a late detail never lands on an unmounted page.
  useEffect(() => {
    const gate = jobSelectionGateRef.current!;
    return () => gate.cancel();
  }, []);

  useEffect(() => {
    let cancelled = false;

    // True once any context load (mount or auth-listener recovery) found a signed-in user.
    let hasUser = false;
    let contextLoading = false;
    // Set when a recovery request arrived mid-load; honoured once after the load settles.
    let contextRerunRequested = false;

    async function loadInitialContext() {
      if (contextLoading) {
        // The mount load can still end with u=null (the 5s auth timeout this recovery
        // exists for), so a session event arriving mid-load must not be dropped.
        contextRerunRequested = true;
        return;
      }
      contextLoading = true;
      try {
        // One deadline around the whole account context (lib/jobs/feedContext). Each read inside it is
        // individually bounded, but their sum was not: the subscription read alone can take 10s, and while the
        // gate waited the feed effect issued no request at all, so the page showed skeletons with nothing in
        // flight. On the deadline the load resolves ready with whatever had arrived, and the feed goes out.
        const { context, timedOut, lateApplications, latePreferences } = await loadFeedContext({
          getAuthUser,
          getProAccessStatus,
          getCandidateProfile,
          getTrackedApplications,
          getUserPreferencesWithDeadline,
        });
        if (cancelled) return;
        const u = context.user;
        hasUser = Boolean(u);

        const applyTracked = (list: TrackedApplication[]) => {
          setTrackedApplications(list);
          setSavedJobIds(list.filter((a) => a.stage === "saved").map((a) => a.jobId || "").filter(Boolean));
          const appliedIds = list.filter((a) => a.stage === "applied").map((a) => a.jobId || "").filter(Boolean);
          setAppliedJobIds(appliedIds);
          setAppliedCount(appliedIds.length);
        };

        setUser(u);
        setIsPro(context.isPro);
        setIsProDefinitive(context.isProDefinitive);
        setAccessContextReady(true);
        setCandidate(context.candidate);
        setResumeState(context.resumeState);
        applyTracked(context.applications);
        if (u && context.preferences) setPreferences(context.preferences);
        if (timedOut) {
          // The tracker read missed the deadline. Its rows land here when they arrive instead of being lost;
          // tracker state is not part of the feed query key, so this cannot fire a second page-1 request.
          void lateApplications.then((apps) => {
            if (cancelled || !apps) return;
            applyTracked(apps);
          });
          // Preferences that missed the deadline: apply them only when they differ from what this feed already
          // used. A differing value costs one more page-1 request, and that is the right trade - the feed is
          // otherwise showing jobs that are not the user's search. An identical value changes no key and fires
          // nothing, so the common case stays a single request.
          void latePreferences.then((prefs) => {
            if (cancelled || !prefs) return;
            if (feedPreferencesChanged(context.preferences, prefs)) setPreferences(prefs);
          });
        }
      } catch (err) {
        console.warn("Failed to load initial context on jobs page:", err);
        if (!cancelled) setResumeState("none");
        // The feed gate waits on accessContextReady: a partial context failure must never
        // strand the feed on skeletons, so the context counts as settled even here.
        if (!cancelled) setAccessContextReady(true);
      } finally {
        contextLoading = false;
        if (contextRerunRequested) {
          contextRerunRequested = false;
          if (!cancelled && !hasUser) loadInitialContext();
        }
      }
    }

    loadInitialContext();

    // Cold-boot recovery: on a hard navigation the mount read above can settle before the client
    // finishes restoring the session from cookies (refresh contention, slow network, or the 5s
    // auth timeout). Re-run the load once a session appears so a signed-in user never stays on
    // the guest render until a client-side remount.
    const { data: authListener } = createClient().auth.onAuthStateChange((event: string, session: any) => {
      if (cancelled || event === "SIGNED_OUT") return;
      if (!session?.user || hasUser) return;
      loadInitialContext();
    });

    const handleSubUpdate = () => {
      getProAccessStatus().then((res) => {
        setIsPro(res.isPro);
        setIsProDefinitive(Boolean(res.isDefinitive));
      });
    };

    const handlePreferencesUpdate = () => {
      getAuthUser().then(async (currentUser) => {
        if (!currentUser) return;
        const nextPreferences = await getUserPreferences(currentUser.id);
        if (!cancelled) setPreferences(nextPreferences);
      }).catch((error) => console.warn("Failed to refresh job preferences:", error));
    };

    const handleProfileUpdate = () => {
      handlePreferencesUpdate();
      getCandidateProfile().then((cp) => {
        if (cp && cp.confirmedAt) {
          setCandidate(cp);
        } else {
          setCandidate(null);
        }
        setResumeState(cp?.confirmedAt ? "confirmed" : cp ? "unconfirmed" : "none");
      });
    };

    const handleTrackerUpdate = () => {
      getTrackedApplications(user?.id).then((apps) => {
        if (!cancelled) {
          setTrackedApplications(apps);
          const savedApps = apps.filter((a) => a.stage === "saved");
          setSavedJobIds(savedApps.map((a) => a.jobId || "").filter(Boolean));
          const appliedApps = apps.filter((a) => a.stage === "applied");
          setAppliedJobIds(appliedApps.map((a) => a.jobId || "").filter(Boolean));
          setAppliedCount(appliedApps.length);
        }
      });
    };

    window.addEventListener("careermonke_pro_updated", handleSubUpdate);
    window.addEventListener("careermonke_auth_updated", handleSubUpdate);
    window.addEventListener("careermonke_profile_updated", handleProfileUpdate);
    window.addEventListener("careermonke_preferences_updated", handlePreferencesUpdate);
    window.addEventListener("careermonke_tracker_updated", handleTrackerUpdate);
    return () => {
      cancelled = true;
      authListener.subscription.unsubscribe();
      window.removeEventListener("careermonke_pro_updated", handleSubUpdate);
      window.removeEventListener("careermonke_auth_updated", handleSubUpdate);
      window.removeEventListener("careermonke_profile_updated", handleProfileUpdate);
      window.removeEventListener("careermonke_preferences_updated", handlePreferencesUpdate);
      window.removeEventListener("careermonke_tracker_updated", handleTrackerUpdate);
    };
    // Mount-once bootstrap + event subscriptions. user?.id is read inside the
    // tracker handler via closure; re-running on its change would duplicate
    // the initial load. Intentional empty deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hasConfirmedResume = Boolean(candidate && candidate.confirmedAt);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState(false);
  const [autoLoadPaused, setAutoLoadPaused] = useState(false);
  // One next-page request at a time; reset (abort + stale) when the list query (filters/tab/search/sort) changes.
  const pageLoaderRef = useRef(createNextPageLoader<GetJobsResult>());
  const loadedPageRef = useRef(1);
  const cursorRef = useRef<string | null>(null);
  // Keyset anchor for the feed tail (the cards served past the matched pool): page N+1 continues where N
  // stopped instead of re-reading the newest rows. Cleared with the cursor whenever the query changes.
  const tailCursorRef = useRef<string | null>(null);
  const hasNextPageRef = useRef(false);
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const autoLoadArmedRef = useRef(true);
  // Bounded look-ahead (see refillTarget): the rendered page the reader has read into, the
  // last page the current request chain aims for, and ONE coalesced refill asked for while that
  // chain runs. chainGenRef ends a chain between requests on query reset or unmount.
  const reachedPageRef = useRef(1);
  const refillTargetRef = useRef(1);
  const pendingRefillRef = useRef(false);
  const chainGenRef = useRef(0);
  // Cursors this query has consumed, to detect a server that repeats one instead of advancing.
  const seenCursorsRef = useRef<Set<string>>(new Set());
  // Reader progress: distinct cards that have actually been on screen for this query. Client re-ranking
  // can insert later pages above earlier cards, so page boundaries in the displayed list are not progress.
  const seenJobIdsRef = useRef<Set<string>>(new Set());
  // The card the reader is looking at when a background page is applied, held in place after render.
  const scrollAnchorRef = useRef<{ id: string; top: number } | null>(null);
  // True once the reader has moved the page themselves (wheel, touch, keys, scrollbar drag, jump) since the
  // last background append. Our own anchor correction is excluded, so re-ranked appends never count as reading.
  const readerScrolledRef = useRef(false);
  const programmaticScrollRef = useRef(false);
  const programmaticRafOuterRef = useRef(0);
  const programmaticRafInnerRef = useRef(0);
  useEffect(() => () => {
    cancelAnimationFrame(programmaticRafOuterRef.current);
    cancelAnimationFrame(programmaticRafInnerRef.current);
  }, []);
  // Page 1 of the current query; aborted when the query changes or the page unmounts.
  const firstPageAbortRef = useRef<AbortController | null>(null);
  useEffect(() => () => {
    chainGenRef.current++;
    pendingRefillRef.current = false;
    firstPageAbortRef.current?.abort();
    pageLoaderRef.current.reset();
    // A remount (React StrictMode in dev) must request page 1 again rather than keep the aborted one.
    lastQueryKeyRef.current = "";
  }, []);

  // Scroll offset to return to after a Back restore (row 69); applied once the restored rows are on screen.
  const restoreScrollYRef = useRef<number | null>(null);
  useEffect(() => {
    const y = restoreScrollYRef.current;
    if (y === null || liveJobs.length === 0) return;
    restoreScrollYRef.current = null;
    const id = requestAnimationFrame(() => window.scrollTo(0, y));
    return () => cancelAnimationFrame(id);
  }, [liveJobs]);

  // Fetch live active jobs from Supabase whenever search, category, filters, sorting, or profile updates
  useEffect(() => {
    // Wait for the initial auth/account context before the first page-1 request. Firing as a
    // guest while the cookie session is still restoring dooms that request (owner report 6 Dec:
    // it aborts at ~1.6s and a second, personalized request does the real work, doubling feed
    // load). The skeleton stays up until the context settles; the stall guard bounds slow loads.
    if (!accessContextReady) {
      setLoadingJobs(true);
      return;
    }
    // Owner P0 9 Dec: the feed used to wait here while the billing answer was unknown, so a signed-in
    // user whose subscription read failed never had a request issued at all and the stall guard turned
    // that into the error card. The server decides masking from the subscription and the bearer token,
    // so the feed does not need the client's billing answer in order to be issued.

    const isRecommended = activeTab === "recommended";
    const effectiveSortBy = sortBy;
    const effectiveCandidate = (isRecommended || sortBy === "match") ? candidate : null;
    const effectivePreferences = (isRecommended || sortBy === "match") ? preferences : null;

    // The Applied, Saved and Liked tabs list what the user already stored (trackedApplications, loaded with the
    // account context above) and resolve card details per id in the effect below. None of them runs the feed
    // pipeline (the 1000-row jobs_public pool plus the pro call), which is what made them take 12-22 s.
    // Nothing in the feed query applies to a stored list, so no page-1 request is issued; the sentinel key makes
    // a return to a feed tab fetch fresh instead of trusting a feed that was aborted here.
    if (activeTab === "applied" || activeTab === "saved" || activeTab === "liked") {
      lastQueryKeyRef.current = `tab:${activeTab}`;
      pageLoaderRef.current.reset();
      firstPageAbortRef.current?.abort();
      chainGenRef.current++;
      pendingRefillRef.current = false;
      hasNextPageRef.current = false;
      setHasNextPage(false);
      setLoadingMore(false);
      setLoadMoreError(false);
      setAppliedEligibility(null);
      setLoadingJobs(false);
      return;
    }

    const queryKey = JSON.stringify({
      retryNonce,
      tab: activeTab,
      category: selectedCategory,
      search: debouncedSearch.trim(),
      remoteOnly,
      location: selectedLocation,
      level: selectedLevel,
      jobType: selectedJobType,
      countryCode: selectedCountryCode,
      workModel: selectedWorkModel,
      datePosted: selectedDatePosted,
      experience: selectedExperience,
      salaryMin: selectedSalaryMin,
      // The number carries the currency it was entered in, so the server does not read an INR target as USD.
      salaryCurrency: preferences?.salaryCurrency ?? null,
      sourceType: selectedSourceType,
      company: selectedCompany,
      excludedTitles: selectedExcludedTitles,
      includedCompanies: selectedIncludedCompanies,
      excludedCompanies: selectedExcludedCompanies,
      requiredYears: effectiveYears,
      isPro,
      sortBy: effectiveSortBy,
      candidateUpdated: effectiveCandidate?.updatedAt || null,
      preferencesUpdated: effectivePreferences?.updatedAt || null,
    });

    if (queryKey === lastQueryKeyRef.current) {
      return;
    }
    lastQueryKeyRef.current = queryKey;

    // Row 69: Back from a card tap returns to the saved list and scroll offset instead of reloading page 1.
    const restored = readFeedSnapshot(queryKey);
    if (restored) {
      chainGenRef.current++;
      pendingRefillRef.current = false;
      autoLoadArmedRef.current = false;
      reachedPageRef.current = restored.loadedPage;
      loadedPageRef.current = restored.loadedPage;
      refillTargetRef.current = restored.loadedPage;
      hasNextPageRef.current = restored.hasNextPage;
      cursorRef.current = null;
      tailCursorRef.current = null;
      seenCursorsRef.current = new Set();
      seenJobIdsRef.current = new Set();
      scrollAnchorRef.current = null;
      liveJobsRef.current = restored.rows;
      restoreScrollYRef.current = restored.scrollY;
      setLoadMoreError(false);
      setAutoLoadPaused(false);
      setLoadingMore(false);
      setPage(restored.loadedPage);
      setLiveJobs(restored.rows);
      setTotalCount(restored.totalCount);
      setTotalCountScope(restored.totalCountScope);
      setHasNextPage(restored.hasNextPage);
      setLoadingJobs(false);
      return;
    }

    pageLoaderRef.current.reset();
    firstPageAbortRef.current?.abort();
    const firstPage = new AbortController();
    firstPageAbortRef.current = firstPage;
    chainGenRef.current++;
    // The warm-up supplies the first pages; the tail sentinel waits for a real downward gesture.
    autoLoadArmedRef.current = false;
    pendingRefillRef.current = false;
    reachedPageRef.current = 1;
    refillTargetRef.current = 1;
    seenCursorsRef.current = new Set();
    seenJobIdsRef.current = new Set();
    scrollAnchorRef.current = null;
    setLoadingMore(false);
    setLoadMoreError(false);
    setAutoLoadPaused(false);
    setLoadingJobs(true);
    setPage(1);
    loadedPageRef.current = 1;
    cursorRef.current = null;
    tailCursorRef.current = null;
    hasNextPageRef.current = false;

    getLiveJobs({
      page: 1,
      pageSize: FEED_PAGE_SIZE,
      category: selectedCategory,
      search: debouncedSearch,
      remoteOnly,
      location: selectedLocation,
      level: selectedLevel,
      jobType: selectedJobType,
      countryCode: selectedCountryCode,
      workModel: selectedWorkModel,
      datePosted: selectedDatePosted,
      experience: selectedExperience,
      salaryMin: selectedSalaryMin,
      // The number carries the currency it was entered in, so the server does not read an INR target as USD.
      salaryCurrency: preferences?.salaryCurrency ?? null,
      sourceType: selectedSourceType,
      company: selectedCompany,
      excludedTitles: selectedExcludedTitles,
      includedCompanies: selectedIncludedCompanies,
      excludedCompanies: selectedExcludedCompanies,
      requiredYears: effectiveYears,
      isPro,
      sortBy: effectiveSortBy,
      candidate: effectiveCandidate,
      preferences: effectivePreferences,
      signal: firstPage.signal,
    })
      .then((res) => {
        if (queryKey === lastQueryKeyRef.current && !firstPage.signal.aborted) {
          liveJobsRef.current = res.jobs;
          resetUnresolvedLogos(); // new query/source: logo failures from the previous list do not carry over
          setLiveJobs(res.jobs);
          setTotalCount(res.totalCount);
          setTotalCountScope(res.totalCountScope ?? "matched");
          setHasNextPage(Boolean(res.hasNextPage));
          cursorRef.current = res.nextCursor ?? null;
          tailCursorRef.current = res.tailCursor ?? null;
          if (res.nextCursor) seenCursorsRef.current.add(res.nextCursor);
          hasNextPageRef.current = Boolean(res.hasNextPage);
          // The server's own isPro is authoritative for what it sent us. While the client's billing answer
          // is still unknown, adopt it for rendering so a Pro user is not drawn as Free (and a Free user is
          // never drawn as Pro, since the server masks their rows anyway). A definitive answer is never
          // overridden here.
          if (!isProDefinitive && typeof res.isPro === "boolean") setIsPro(res.isPro);
          setIsDegraded(Boolean(res.isDegraded || res.error === "degraded"));
          setAppliedEligibility(res.appliedEligibility || null);
          setLoadingJobs(false);
          // Page 1 is on screen; warm pages 2-3 in the background, one request after another.
          if (isRecommended && res.hasNextPage && !res.isDegraded && !res.error) {
            refillTargetRef.current = PREFETCH_PAGES;
            void loadAhead();
          }
        }
      })
      .catch((err) => {
        console.warn("Failed to fetch live jobs:", err);
        if (queryKey !== lastQueryKeyRef.current || firstPage.signal.aborted) return;
        // Owner P0 (6 Dec): a failed personalized call must not blank the feed behind the error state
        // when the plain list is fine - retry once without the personalization inputs and keep that
        // list on screen. Only the error state remains if the plain call fails too.
        if (isRecommended && (effectivePreferences || effectiveCandidate)) {
          getLiveJobs({
            page: 1,
            pageSize: FEED_PAGE_SIZE,
            category: selectedCategory,
            search: debouncedSearch,
            remoteOnly,
            location: selectedLocation,
            level: selectedLevel,
            jobType: selectedJobType,
            countryCode: selectedCountryCode,
            workModel: selectedWorkModel,
            datePosted: selectedDatePosted,
            experience: selectedExperience,
            salaryMin: selectedSalaryMin,
            // The number carries the currency it was entered in, so the server does not read an INR target as USD.
            salaryCurrency: preferences?.salaryCurrency ?? null,
            sourceType: selectedSourceType,
            company: selectedCompany,
            excludedTitles: selectedExcludedTitles,
            includedCompanies: selectedIncludedCompanies,
            excludedCompanies: selectedExcludedCompanies,
            requiredYears: effectiveYears,
            isPro,
            sortBy: effectiveSortBy,
            candidate: null,
            preferences: null,
            signal: firstPage.signal,
          })
            .then((res) => {
              if (queryKey === lastQueryKeyRef.current && !firstPage.signal.aborted && !res.error && !res.isDegraded) {
                liveJobsRef.current = res.jobs;
                resetUnresolvedLogos();
                setLiveJobs(res.jobs);
                setTotalCount(res.totalCount);
                setTotalCountScope(res.totalCountScope ?? "matched");
                setHasNextPage(Boolean(res.hasNextPage));
                cursorRef.current = res.nextCursor ?? null;
                tailCursorRef.current = res.tailCursor ?? null;
                if (res.nextCursor) seenCursorsRef.current.add(res.nextCursor);
                hasNextPageRef.current = Boolean(res.hasNextPage);
                setAppliedEligibility(res.appliedEligibility || null);
                setIsDegraded(false);
                setLoadingJobs(false);
              } else if (queryKey === lastQueryKeyRef.current && !firstPage.signal.aborted) {
                setIsDegraded(true);
                setLoadingJobs(false);
              }
            })
            .catch(() => {
              if (queryKey === lastQueryKeyRef.current && !firstPage.signal.aborted) {
                setIsDegraded(true);
                setLoadingJobs(false);
              }
            });
          return;
        }
        setIsDegraded(true);
        setLoadingJobs(false);
      });
    // loadAhead is this render's closure over the same query; queryKey above owns re-running.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    retryNonce,
    selectedCategory,
    debouncedSearch,
    remoteOnly,
    selectedLocation,
    selectedLevel,
    selectedJobType,
    selectedCountryCode,
    selectedWorkModel,
    selectedDatePosted,
    selectedExperience,
    selectedSalaryMin,
    selectedSourceType,
    selectedCompany,
    selectedExcludedTitles,
    selectedIncludedCompanies,
    selectedExcludedCompanies,
    effectiveYearsKey,
    isPro,
    isProDefinitive,
    accessContextReady,
    user,
    sortBy,
    activeTab,
    candidate,
    preferences,
  ]);

  // One ordered request chain toward refillTargetRef, following real continuations one at a time.
  // Short, empty or duplicate-only pages do not stop it while the server reports more; it pauses on a
  // stalled cursor, on a whole chain that added nothing, and on errors (never advancing past the
  // failed continuation). A query reset or unmount ends it between requests.
  const loadAhead = async () => {
    const loader = pageLoaderRef.current;
    if (loader.busy) {
      pendingRefillRef.current = true;
      return;
    }
    const gen = chainGenRef.current;
    const isRecommended = activeTab === "recommended";
    const effectiveSortBy = sortBy;
    const effectiveCandidate = (isRecommended || sortBy === "match") ? candidate : null;
    const effectivePreferences = (isRecommended || sortBy === "match") ? preferences : null;
    setLoadingMore(true);
    setLoadMoreError(false);
    let outcome: PageLoadOutcome = "applied";
    let requested = 0;
    let grew = false;
    let stalled = false;

    try {
    while (!stalled && gen === chainGenRef.current && hasNextPageRef.current && loadedPageRef.current < refillTargetRef.current) {
      const nextPage = loadedPageRef.current + 1;
      const sentCursor = cursorRef.current;
      requested++;
      outcome = await loader.load(
        (signal) =>
          getLiveJobs({
            page: nextPage,
            pageSize: FEED_PAGE_SIZE,
            cursor: sentCursor ?? undefined,
            tailCursor: tailCursorRef.current ?? undefined,
            category: selectedCategory,
            search: debouncedSearch,
            remoteOnly,
            location: selectedLocation,
            level: selectedLevel,
            jobType: selectedJobType,
            countryCode: selectedCountryCode,
            workModel: selectedWorkModel,
            datePosted: selectedDatePosted,
            experience: selectedExperience,
            salaryMin: selectedSalaryMin,
            // The number carries the currency it was entered in, so the server does not read an INR target as USD.
            salaryCurrency: preferences?.salaryCurrency ?? null,
            sourceType: selectedSourceType,
            company: selectedCompany,
            excludedTitles: selectedExcludedTitles,
            includedCompanies: selectedIncludedCompanies,
            excludedCompanies: selectedExcludedCompanies,
            requiredYears: effectiveYears,
            isPro,
            sortBy: effectiveSortBy,
            candidate: effectiveCandidate,
            preferences: effectivePreferences,
            signal,
          }),
        (res) => {
          // Degraded/forbidden pages are failures: nothing is applied and the cursor stays put.
          if (res.isDegraded || res.error) throw new Error(res.error || "degraded");
          // Server order kept; ids already shown or repeated within this page are skipped.
          const prevRows = liveJobsRef.current;
          const nextRows = appendPage(prevRows, res.jobs);
          const added = nextRows.slice(prevRows.length);
          if (added.length) {
            grew = true;
            // Re-ranking may place new cards above the reader; remember their card to hold it in place.
            scrollAnchorRef.current ??= readScrollAnchor();
          }
          stalled = isStalledCursor(sentCursor, res, seenCursorsRef.current);
          if (res.nextCursor) seenCursorsRef.current.add(res.nextCursor);
          liveJobsRef.current = nextRows;
          setLiveJobs(nextRows);
          setHasNextPage(Boolean(res.hasNextPage));
          setPage(nextPage);
          loadedPageRef.current = nextPage;
          cursorRef.current = res.nextCursor ?? null;
          tailCursorRef.current = res.tailCursor ?? null;
          hasNextPageRef.current = Boolean(res.hasNextPage);
          if (res.totalCount) setTotalCount(res.totalCount);
          if (res.totalCountScope) setTotalCountScope(res.totalCountScope);
        }
      );
      if (outcome !== "applied") break;
    }
    } catch {
      // An unexpected throw must end as the Retry state, never leave "Loading Positions..." on screen.
      outcome = "error";
    }
    // A stale chain belongs to an old query or an unmounted page; its reset already cleared state.
    // Superseded by a query reset: the reset owns the flags. A stale outcome on the CURRENT generation clears its own label.
    if (gen !== chainGenRef.current) return;
    setLoadingMore(false);
    if (outcome === "stale") return;
    if (outcome === "error") {
      // Recovery is the Retry button at this same continuation, never a queued refill.
      pendingRefillRef.current = false;
      setLoadMoreError(true);
      return;
    }
    const paused = stalled || (requested > 0 && !grew && hasNextPageRef.current);
    setAutoLoadPaused(paused);
    if (paused) {
      pendingRefillRef.current = false;
    } else if (pendingRefillRef.current) {
      pendingRefillRef.current = false;
      reachPage(reachedPageRef.current);
    }
  };

  // The reader reached rendered page `page` (a page's worth of cards seen, or the tail with a gesture).
  // Repeated reports coalesce: the deepest page wins and a running chain re-checks once it settles.
  const reachPage = (page: number) => {
    reachedPageRef.current = Math.max(reachedPageRef.current, page);
    if (pageLoaderRef.current.busy) {
      pendingRefillRef.current = true;
      return;
    }
    const target = hasNextPageRef.current ? refillTarget(loadedPageRef.current, reachedPageRef.current) : null;
    if (target === null) return;
    refillTargetRef.current = target;
    void loadAhead();
  };

  // Load More / Retry: the user's own intent. Retry resumes the unfinished chain at the failed
  // continuation; otherwise one more bounded refill.
  const handleLoadMore = () => {
    autoLoadArmedRef.current = false;
    if (refillTargetRef.current <= loadedPageRef.current) refillTargetRef.current = loadedPageRef.current + PREFETCH_PAGES;
    void loadAhead();
  };

  // getLiveJobs always reports hasNextPage; a totalCount fallback would show a phantom button once
  // duplicates are dropped (shown < total while the server has no next page).
  const canLoadMore = activeTab === "recommended" && hasNextPage;

  // Keep the feed supplied while scrolling on every screen size. Cards the reader has seen drive the
  // bounded refill; the tail sentinel is the fallback when the reader outruns the network, and it still
  // needs a fresh downward gesture (anchoring after an append is not input).
  useEffect(() => {
    const el = loadMoreSentinelRef.current;
    if (!el || !canLoadMore || loadMoreError || autoLoadPaused || loadingJobs || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (autoLoadArmedRef.current && entries.some((e) => e.isIntersecting)) {
          autoLoadArmedRef.current = false;
          reachPage(loadedPageRef.current);
        }
      },
      { rootMargin: "400px 0px" }
    );
    observer.observe(el);
    // Only cards that are actually on screen count. Initial callbacks of a recreated observer report the
    // same visible cards again, and appended/re-ranked cards land off screen (see the scroll anchor), so
    // neither adds progress; reading past a page's worth of cards does.
    const cardObserver = new IntersectionObserver((entries) => {
      const cardsBefore = Array.from(document.querySelectorAll<HTMLElement>("[data-job-id]"));
      let furthestSeenBefore = -1;
      cardsBefore.forEach((c, i) => {
        if (seenJobIdsRef.current.has(c.dataset.jobId ?? "")) furthestSeenBefore = i;
      });
      for (const e of entries) {
        const id = (e.target as HTMLElement).dataset.jobId;
        if (e.isIntersecting && id) seenJobIdsRef.current.add(id);
      }
      // Depth is the count of distinct cards seen. A reader-driven jump (scrollbar drag, End) lands on cards far
      // below the furthest one seen, skipping the ones between; after reader scrolling those skipped cards count
      // as passed. Measured against the furthest SEEN card in the current order, so re-ranked appends (which move
      // seen cards down) never create a gap, and nothing counts without reader scrolling.
      let depth = seenJobIdsRef.current.size;
      if (readerScrolledRef.current) {
        let furthestVisible = -1;
        for (const e of entries) {
          if (e.isIntersecting) furthestVisible = Math.max(furthestVisible, cardsBefore.indexOf(e.target as HTMLElement));
        }
        // Cards strictly between the previous furthest seen card and the visible ones were skipped, not read.
        const skipped = furthestVisible > furthestSeenBefore ? furthestVisible - furthestSeenBefore - 1 : 0;
        depth += skipped;
      }
      const page = Math.floor((depth - 1) / FEED_PAGE_SIZE) + 1;
      if (page > reachedPageRef.current) reachPage(page);
    });
    document.querySelectorAll("[data-job-id]").forEach((card) => cardObserver.observe(card));
    let frame = 0;
    let touchY: number | null = null;
    // A gesture near the tail during a running chain is not lost: reachPage keeps ONE pending refill.
    const armFromInput = () => {
      autoLoadArmedRef.current = true;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const rect = el.getBoundingClientRect();
        if (autoLoadArmedRef.current && rect.top <= window.innerHeight + 400 && rect.bottom >= -400) {
          autoLoadArmedRef.current = false;
          reachPage(loadedPageRef.current);
        }
      });
    };
    const onWheel = (event: WheelEvent) => { if (event.deltaY > 0) armFromInput(); };
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.repeat || target?.closest("input,textarea,select,[contenteditable=true]")) return;
      if (["End", "PageDown", "ArrowDown", " "].includes(event.key)) armFromInput();
    };
    const onTouchStart = (event: TouchEvent) => { touchY = event.touches[0]?.clientY ?? null; };
    const onTouchMove = (event: TouchEvent) => {
      const nextY = event.touches[0]?.clientY ?? null;
      if (touchY !== null && nextY !== null && nextY < touchY) armFromInput();
      touchY = nextY;
    };
    // Only real reader input arms the jump credit (never a bare scroll event: Chrome's own scroll anchoring and
    // our anchor hold also fire scroll events). Scrollbar drags arrive as a mouse/pointer press on the page.
    const onReaderInput = () => {
      readerScrolledRef.current = true;
      window.clearTimeout(readerInputTimer);
      readerInputTimer = window.setTimeout(() => { readerScrolledRef.current = false; }, 2500);
    };
    let readerInputTimer = 0;
    // A scroll we did not cause (scrollbar drag, programmatic jump, End key) also counts; our own anchor
    // correction is instant (never smooth) and flagged, so it cannot arm this.
    const onScroll = () => { if (!programmaticScrollRef.current) onReaderInput(); };
    window.addEventListener("scroll", onScroll, { passive: true });
    const inputEvents = ["wheel", "touchmove", "pointerdown", "mousedown", "keydown"] as const;
    inputEvents.forEach((n) => window.addEventListener(n, onReaderInput, { passive: true, capture: true }));
    window.addEventListener("wheel", onWheel, { passive: true });
    window.addEventListener("keydown", onKey);
    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: true });
    return () => {
      observer.disconnect();
      cardObserver.disconnect();
      cancelAnimationFrame(frame);
      inputEvents.forEach((n) => window.removeEventListener(n, onReaderInput, { capture: true }));
      window.removeEventListener("scroll", onScroll);
      window.clearTimeout(readerInputTimer);
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
    };
    // Refresh closures when the list changes, but preserve the consumed intent across observers
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canLoadMore, loadMoreError, autoLoadPaused, loadingJobs, loadingMore, liveJobs.length]);

  const savedApps = useMemo(() => trackedApplications.filter((a) => a.stage === "saved"), [trackedApplications]);
  const appliedApps = useMemo(() => trackedApplications.filter((a) => a.stage === "applied"), [trackedApplications]);
  const savedCount = savedApps.length;

  // Background resolution for saved/applied jobs that may not be on the current page of Recommended results
  useEffect(() => {
    if (activeTab !== "saved" && activeTab !== "liked" && activeTab !== "applied") return;
    const targetApps = (activeTab === "saved" || activeTab === "liked") ? savedApps : appliedApps;
    const missingJobIds = targetApps
      .map((a) => a.jobId)
      .filter((id): id is string => Boolean(id) && !liveJobs.some((j) => j.id === id) && !resolvedJobsMap[id!]);

    if (missingJobIds.length === 0) return;

    let cancelled = false;
    Promise.allSettled(
      missingJobIds.slice(0, 15).map(async (id) => {
        const fullJob = await getLiveJobById(id, isPro);
        return { id, job: fullJob };
      })
    ).then((results) => {
      if (cancelled) return;
      const updates: Record<string, LiveJob> = {};
      for (const res of results) {
        if (res.status === "fulfilled" && res.value.job) {
          updates[res.value.id] = res.value.job;
        }
      }
      if (Object.keys(updates).length > 0) {
        setResolvedJobsMap((prev) => ({ ...prev, ...updates }));
      }
    });

    return () => {
      cancelled = true;
    };
  }, [activeTab, savedApps, appliedApps, liveJobs, resolvedJobsMap, isPro]);

  // #44: jobs whose logo has nothing left to show (every candidate failed to load), reported by the rendered cards.
  const [unresolvedLogoIds, setUnresolvedLogoIds] = useState<ReadonlySet<string>>(() => new Set());
  const autoHiddenFetchesRef = useRef(0);
  const [hiddenFetchCapped, setHiddenFetchCapped] = useState(false);
  // Expiry time per unresolved job, drained by ONE sweep timer (kept in a ref and cleared on reset and unmount).
  const logoUnresolvedExpiryRef = useRef<Map<string, number>>(new Map());
  const logoSweepTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleLogoSweep = useCallback((delayMs: number) => {
    if (logoSweepTimerRef.current !== null) clearTimeout(logoSweepTimerRef.current);
    logoSweepTimerRef.current = setTimeout(() => {
      logoSweepTimerRef.current = null;
      const now = Date.now();
      const expired: string[] = [];
      let nextAt = Infinity;
      logoUnresolvedExpiryRef.current.forEach((at, id) => {
        if (at <= now) expired.push(id);
        else if (at < nextAt) nextAt = at;
      });
      expired.forEach((id) => logoUnresolvedExpiryRef.current.delete(id));
      if (expired.length) {
        setUnresolvedLogoIds((prev) => {
          const next = new Set(prev);
          expired.forEach((id) => next.delete(id));
          return next.size === prev.size ? prev : next;
        });
      }
      if (nextAt !== Infinity) scheduleLogoSweep(Math.max(0, nextAt - now));
    }, delayMs);
  }, []);
  const markLogoUnresolved = useCallback((id: string) => {
    setUnresolvedLogoIds((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
    // Same memory as CompanyLogo's failed-image cache: after FAILED_LOGO_TTL_MS the job is shown again and its
    // logo is retried (a fresh failure hides it again).
    if (!logoUnresolvedExpiryRef.current.has(id)) {
      logoUnresolvedExpiryRef.current.set(id, Date.now() + FAILED_LOGO_TTL_MS);
      if (logoSweepTimerRef.current === null) scheduleLogoSweep(FAILED_LOGO_TTL_MS);
    }
  }, [scheduleLogoSweep]);
  const resetUnresolvedLogos = useCallback(() => {
    if (logoSweepTimerRef.current !== null) clearTimeout(logoSweepTimerRef.current);
    logoSweepTimerRef.current = null;
    logoUnresolvedExpiryRef.current.clear();
    autoHiddenFetchesRef.current = 0;
    setHiddenFetchCapped(false);
    setUnresolvedLogoIds((prev) => (prev.size ? new Set() : prev));
  }, []);
  useEffect(() => () => {
    if (logoSweepTimerRef.current !== null) clearTimeout(logoSweepTimerRef.current);
    logoSweepTimerRef.current = null;
  }, []);

  // Filtered Jobs based on activeTab, client-side secondary filters, and hidden ids
  const filteredJobs = useMemo(() => {
    let sourceJobs: LiveJob[];
    const isSavedTab = activeTab === "saved" || activeTab === "liked";
    const isAppliedTab = activeTab === "applied";

    if (isSavedTab) {
      sourceJobs = savedApps.map((app) => {
        const found = liveJobs.find((j) => j.id === app.jobId) || (app.jobId ? resolvedJobsMap[app.jobId] : undefined);
        return trackedAppToLiveJob(app, found);
      });
    } else if (isAppliedTab) {
      sourceJobs = appliedApps.map((app) => {
        const found = liveJobs.find((j) => j.id === app.jobId) || (app.jobId ? resolvedJobsMap[app.jobId] : undefined);
        return trackedAppToLiveJob(app, found);
      });
    } else {
      sourceJobs = liveJobs;
    }

    let result = sourceJobs.filter((job) => {
      if (effectiveViewHiddenJobs) {
        return hiddenJobIds.includes(job.id);
      }
      return !hiddenJobIds.includes(job.id);
    });

    // #44 hide policy: display-only, Pro (employer visible) feed tabs only.
    result = applyLogoHidePolicy(result, { isPro, activeTab, viewingHidden: Boolean(effectiveViewHiddenJobs), unresolvedIds: unresolvedLogoIds });

    if (selectedCountryCode && selectedCountryCode.toLowerCase() !== "all") {
      result = result.filter((job) =>
        matchCountryWithStrictFallback(job.country, job.location, selectedCountryCode)
      );
    }

    if (selectedLocation) {
      result = result.filter((job) =>
        (job.location || "").toLowerCase().includes(selectedLocation.toLowerCase())
      );
    }

    if (selectedWorkModel) {
      result = result.filter((job) => matchesWorkModelFilter(job, selectedWorkModel));
    }

    if (selectedLevel) {
      result = result.filter((job) =>
        matchesExperienceLevelFilter(job, selectedLevel)
      );
    }

    if (selectedJobType) {
      result = result.filter((job) => matchesJobTypeFilter(job.type, selectedJobType));
    }

    // Same window as the server (datePostedCutoff); an unknown posting date never counts as recent.
    const postedCutoff = datePostedCutoff(selectedDatePosted);
    if (postedCutoff) {
      const cutoffMs = new Date(postedCutoff).getTime();
      result = result.filter((job) => {
        const jobTime = job.postedAt ? new Date(job.postedAt).getTime() : NaN;
        return !isNaN(jobTime) && jobTime >= cutoffMs;
      });
    }

    if (selectedExperience) {
      result = result.filter((job) => {
        // Same rules as before; a lean Pro row carries the server-derived buckets instead of the description.
        return jobMatchesExperience(job, selectedExperience);
      });
    }

    // Top matched uses the shared ranking. Most recent preserves server chronological order.
    if (shouldApplyRecommendedRanking(activeTab, sortBy)) {
      const now = Date.now(); // one snapshot for the whole sort pass, not per-comparison
      result = [...result].sort((a, b) =>
        compareByRecommendedRanking(
          a,
          b,
          candidate,
          preferences ? { preferredCountryCode: preferences.countryCode, remotePreference: preferences.remotePreference } : null,
          now
        )
      );
    }

    if (activeTab === "recommended") {
      result = capJobsPerCompany(result, 3, 30);
    }

    return result;
  }, [
    liveJobs,
    activeTab,
    savedApps,
    appliedApps,
    resolvedJobsMap,
    hiddenJobIds,
    viewHiddenJobs,
    effectiveViewHiddenJobs,
    isPro,
    unresolvedLogoIds,
    selectedCountryCode,
    selectedLocation,
    selectedWorkModel,
    selectedLevel,
    selectedJobType,
    selectedDatePosted,
    selectedExperience,
    sortBy,
    candidate,
    preferences,
  ]);

  const displayedJobs = filteredJobs;
  // True when the #44 policy removed something from this feed. An empty page then still has more to fetch, so it
  // must show the continuation tail (sentinel / Retry / Load More), never a false "no jobs" empty state.
  const logoHidAny = useMemo(() => {
    const args = { isPro, activeTab, viewingHidden: Boolean(effectiveViewHiddenJobs), unresolvedIds: unresolvedLogoIds };
    return applyLogoHidePolicy(liveJobs, args).length < liveJobs.length;
  }, [liveJobs, isPro, activeTab, effectiveViewHiddenJobs, unresolvedLogoIds]);
  // Every loaded card was hidden by the policy and more pages exist: fetch the next one ourselves. With no cards on
  // screen there is nothing to scroll, so the sentinel (which needs a fresh scroll gesture) would never fire.
  // Bounded: at most MAX_AUTO_HIDDEN_FETCHES single-page requests per incident, then the Load More button (desktop and
  // phone). Only a deliberate click or a new query re-arms the budget; a click fetches the normal refill batch.
  useEffect(() => {
    if (displayedJobs.length > 0) {
      // The budget is NOT reset here: a card that shows briefly and then fails to load must not re-arm it.
      if (hiddenFetchCapped) setHiddenFetchCapped(false);
      return;
    }
    if (!logoHidAny || !canLoadMore || loadingMore || loadingJobs || loadMoreError || autoLoadPaused || hiddenFetchCapped) return;
    if (autoHiddenFetchesRef.current >= MAX_AUTO_HIDDEN_FETCHES) {
      setHiddenFetchCapped(true);
      return;
    }
    autoHiddenFetchesRef.current += 1; // one increment = exactly one network page requested below
    autoLoadArmedRef.current = false;
    refillTargetRef.current = loadedPageRef.current + 1;
    void loadAhead();
    // handleLoadMore is a fresh closure each render over the same refs; the guards above own re-running.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [logoHidAny, displayedJobs.length, canLoadMore, loadingMore, loadingJobs, loadMoreError, autoLoadPaused, hiddenFetchCapped]);
  const handleLoadMoreClick = () => {
    // A deliberate click buys exactly one normal refill batch; if every card is still hidden afterwards the
    // budget is spent again (no new automatic pages) and the button returns. A new query resets the budget.
    autoHiddenFetchesRef.current = MAX_AUTO_HIDDEN_FETCHES;
    setHiddenFetchCapped(false);
    handleLoadMore();
  };
  // A background page re-ranked into the list must not move the card the reader is looking at: after the
  // DOM updates and before paint, scroll by however far that card moved (a no-op when nothing moved or
  // the browser's own scroll anchoring already held it).
  useLayoutEffect(() => {
    const anchor = scrollAnchorRef.current;
    if (!anchor) return;
    scrollAnchorRef.current = null;
    const card = Array.from(document.querySelectorAll<HTMLElement>("[data-job-id]")).find((el) => el.dataset.jobId === anchor.id);
    const moved = card ? card.getBoundingClientRect().top - anchor.top : 0;
    if (Math.abs(moved) >= 1) {
      programmaticScrollRef.current = true;
      window.scrollBy({ top: moved, left: 0, behavior: "instant" as ScrollBehavior });
      cancelAnimationFrame(programmaticRafOuterRef.current);
      cancelAnimationFrame(programmaticRafInnerRef.current);
      programmaticRafOuterRef.current = requestAnimationFrame(() => {
        programmaticRafInnerRef.current = requestAnimationFrame(() => { programmaticScrollRef.current = false; });
      });
    }
    readerScrolledRef.current = false;
  }, [displayedJobs]);

  // Reset only when entering a detail identity, after React commits the shorter detail DOM.
  // List offsets remain in scrollPositionRef for Back; same-job enrichment must not jump the reader.
  useLayoutEffect(() => {
    if (selectedJob?.id) window.scrollTo({ top: 0, left: 0, behavior: "instant" as ScrollBehavior });
  }, [selectedJob?.id]);

  // Analytics: a job detail view, keyed by identity so same-job enrichment does not double-count.
  useEffect(() => {
    if (selectedJob?.id) phCapture("job_viewed", { jobId: selectedJob.id });
  }, [selectedJob?.id]);

  // Similar jobs: same category first, country only as fallback; API-fetched if direct link
  const similarJobs = useMemo(() => {
    if (!selectedJob) return [];
    const pool = liveJobs.length > 1 ? liveJobs : (apiSimilarJobs.length > 0 ? apiSimilarJobs : liveJobs);
    const sameCategory = pool.filter((j) => j.id !== selectedJob.id && selectedJob.category && j.category && j.category.toLowerCase() === selectedJob.category.toLowerCase());
    const sameCountryFallback = pool.filter((j) => j.id !== selectedJob.id && (!selectedJob.category || !j.category || j.category.toLowerCase() !== selectedJob.category.toLowerCase()) && selectedJob.country && j.country && j.country.toUpperCase() === selectedJob.country.toUpperCase());
    const merged = [...sameCategory, ...sameCountryFallback];
    // Row 44 rollout: the Similar rail is a discovery feed, never the viewer's own records, so the settled hide
    // policy applies on it wherever the employer is shown (Pro with a working unlock), on any list tab.
    const visible = isPro && !selectedJob.proUnlockError
      ? merged.filter((j) => !isLogoHidden(j, { isPro: true, activeTab: "similar", viewingHidden: false, unresolvedIds: unresolvedLogoIds }))
      : merged;
    return visible.slice(0, 5);
  }, [selectedJob, liveJobs, apiSimilarJobs, isPro, unresolvedLogoIds]);

  // When opened by direct link (liveJobs is empty/minimal), fetch similar jobs from API
  useEffect(() => {
    if (!selectedJob || !selectedJob.id) return;
    if (liveJobs.length <= 1) {
      getLiveJobs({
        category: selectedJob.category || undefined,
        pageSize: 6,
      })
        .then((res) => {
          if (Array.isArray(res.jobs)) {
            setApiSimilarJobs(res.jobs.filter((j) => j.id !== selectedJob.id));
          }
        })
        .catch(() => {});
    }
  // Deps are the primitives that actually drive the refetch; depending on the
  // whole selectedJob object would re-fetch on unrelated field changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedJob?.id, selectedJob?.category, liveJobs.length]);

  // Memoize per-card fit diagnostics keyed by confirmed resume facts and job.id
  const confirmedResumeKey = candidate?.confirmedAt || "";
  const cardDiagnosticsMap = useMemo(() => {
    const map = new Map<string, FitDiagnosticsResult | null>();
    for (const job of displayedJobs) {
      map.set(job.id, getJobDiagnostics(job, candidate));
    }
    return map;
  // Keyed on confirmedAt/confirmedResumeKey: the candidate object identity
  // changes every render, so depending on it would defeat the memo.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displayedJobs, candidate?.confirmedAt, confirmedResumeKey]);

  const selectedJobTrackedApp = useMemo(() => {
    if (!selectedJob) return null;
    return (
      trackedApplications.find((a) => isMatchingTrackerJob(a, selectedJob)) || null
    );
  }, [selectedJob, trackedApplications]);

  const handleResetFilters = () => {
    dismissSaved(SAVED_CONTROL_KEYS);
    setSearch("");
    setSelectedCategory("");
    setSelectedCountryCode("");
    setRemoteOnly(false);
    setSelectedLocation("");
    setSelectedLevel("");
    setSelectedJobType("");
    setSelectedWorkModel("");
    setSelectedDatePosted("");
    setSelectedIndustry("");
    setSelectedExperience("");
    setSelectedSalaryMin("");
    setSelectedSourceType("");
    setSelectedCompany("");
    setSelectedExcludedTitles([]);
    setSelectedIncludedCompanies([]);
    setSelectedExcludedCompanies([]);
    yearsEpoch.current++;
    setSelectedYears(INHERIT_YEARS);
    setViewHiddenJobs(false);
    setSortBy("match");
    setPage(1);
    setMobileFiltersOpen(false);
    setAllFiltersDrawerOpen(false);
    setOpenDropdown(null);
    if (typeof window !== "undefined") {
      const p = new URLSearchParams(window.location.search);
      p.delete("search");
      p.delete("category");
      p.delete("categories");
      p.delete("country");
      p.delete("country_code");
      p.delete("remote");
      p.delete("location");
      p.delete("level");
      p.delete("jobType");
      p.delete("workModel");
      p.delete("datePosted");
      p.delete("industry");
      p.delete("experience");
      p.delete("salaryMin");
      p.delete("years");
      p.delete("salary");
      p.delete("sourceType");
      p.delete("source");
      p.delete("company");
      p.delete("hidden");
      p.delete("sort");
      p.delete("sortBy");
      const qs = p.toString();
      const newUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
      router.replace(newUrl, { scroll: false });
    }
  };

  const handleToggleApplied = async (job: LiveJob) => {
    if (!user) {
      handleLockedAction();
      return;
    }
    // Synchronous lock check: immediately aborts duplicate same-tick invocations
    if (inFlightAppliedRef.current.has(job.id)) return;
    inFlightAppliedRef.current.add(job.id);
    setUpdatingAppliedJobId(job.id);

    try {
      const apps = await getTrackedApplications(user.id);
      const existing = apps.find((a) => isMatchingTrackerJob(a, job));

      if (!existing) {
        // No record: create at applied
        await quickTrackJob(
          {
            id: job.id,
            title: job.title,
            company: job.company,
            location: job.location,
            salary_text: job.salary,
            apply_url: job.applyUrl,
          },
          "applied"
        );
        trackFunnelEvent("apply_completed", { path: "/jobs" });
        toast.success(`Marked "${job.title}" as applied! Added to Tracker.`);
      } else if (existing.stage === "saved") {
        // Existing saved record: move to applied, preserving notes, dates, and other fields
        await updateApplicationStage(existing.id, "applied");
        trackFunnelEvent("apply_completed", { path: "/jobs" });
        toast.success(`Marked "${job.title}" as applied! Moved to Tracker Applied tab.`);
      } else if (existing.stage === "applied") {
        // Already applied: clicking again must NOT demote it
        toast.info(`"${job.title}" is already marked as applied in Tracker.`);
      } else {
        // Any other stage (interview, offer, rejected): preserve it, notes, dates and other fields
        const stageLabel = existing.stage.charAt(0).toUpperCase() + existing.stage.slice(1);
        toast.info(`"${job.title}" is currently in ${stageLabel} stage in Tracker.`);
      }

      const updatedApps = await getTrackedApplications(user.id);
      setTrackedApplications(updatedApps);
      const appliedApps = updatedApps.filter((a) => a.stage === "applied");
      setAppliedJobIds(appliedApps.map((a) => a.jobId || "").filter(Boolean));
      setAppliedCount(appliedApps.length);

      const savedApps = updatedApps.filter((a) => a.stage === "saved");
      setSavedJobIds(savedApps.map((a) => a.jobId || "").filter(Boolean));
    } catch {
      toast.error("Could not update application status.");
    } finally {
      inFlightAppliedRef.current.delete(job.id);
      setUpdatingAppliedJobId(null);
    }
  };

  const handleSaveJob = async (job: LiveJob) => {
    if (!user) {
      toast.info("Please create a free account or sign in to like and track jobs.");
      router.push(`/signup?next=${encodeURIComponent("/jobs")}`);
      return;
    }

    // Synchronous lock check (same pattern as handleUpdateApplied):
    // immediately aborts duplicate same-tick invocations (double-click race).
    if (inFlightSaveRef.current.has(job.id)) return;
    inFlightSaveRef.current.add(job.id);

    try {
      if (savedJobIds.includes(job.id)) {
        try {
          await removeApplicationFromTracker(job.id);
          setSavedJobIds((prev) => prev.filter((id) => id !== job.id));
          toast.info(`Removed "${job.title}" from Liked Jobs.`);
        } catch {
          toast.error("Could not update saved job.");
        }
        return;
      }

      try {
        await addApplicationToTracker({
          jobId: job.id,
          title: job.title,
          company: job.company,
          location: job.location,
          salaryText: job.salary,
          applyUrl: job.applyUrl,
          compMasked: job.comp_masked === true,
          stage: "saved",
        });
        setSavedJobIds((prev) => [...prev, job.id]);
        toast.success(`Liked "${job.title}"! Saved to your tracker.`);
      } catch {
        toast.error("Could not save job.");
      }
    } finally {
      inFlightSaveRef.current.delete(job.id);
    }
  };

  const handleRetryUnlock = async (jobId: string) => {
    const selectionToken = jobSelectionGateRef.current!.begin();
    setIsRetryingUnlock(true);
    try {
      const fullJob = await getLiveJobById(jobId, isPro);
      if (fullJob && jobSelectionGateRef.current!.isCurrent(selectionToken)) {
        setSelectedJob((current) => keepSameJobLogoIdentity(fullJob, current));
        if (!fullJob.proUnlockError) {
          toast.success("Job details unlocked!");
        } else {
          toast.error("Retry failed. Details remain locked.");
        }
      }
    } catch {
      toast.error("Retry failed. Please check connection.");
    } finally {
      setIsRetryingUnlock(false);
    }
  };

  const handleLoadCompanyProfile = async () => {
    if (!isPro || !selectedJob || selectedJob.companyProfile?.jobs.status === "ready" || selectedJob.companyProfile?.jobs.status === "error") return;
    const jobId = selectedJob.id;
    try {
      const fullJob = await getLiveJobById(jobId, true);
      if (fullJob && selectedJob?.id === jobId) setSelectedJob((current) => current?.id === jobId ? keepSameJobLogoIdentity({ ...current, ...fullJob }, current) : current);
    } catch (error) {
      console.warn("Failed to load company profile", error);
    }
  };

  const handleSelectJob = async (job: LiveJob) => {
    // Owner, 5 Dec: guests and known-Free who tap a job see the same full-page upgrade screen that
    // the Radar/Tracker nav taps show (ProUpgradeScreen); Pro opens the detail. While the plan is
    // still unknown (initial load, or signed in with no definitive answer) fall through to the detail path.
    if (shouldShowUpgradeOnTap({ contextReady: accessContextReady, isPro, isProDefinitive, signedIn: Boolean(user) })) {
      // Capture the list offset so "Back to all jobs" returns to the same scroll position,
      // and open the upgrade screen from the top like the detail view does.
      if (typeof window !== "undefined") {
        scrollPositionRef.current = window.scrollY;
        window.scrollTo({ top: 0, left: 0, behavior: "instant" as ScrollBehavior });
      }
      setJobTapUpgradeOpen(true);
      return;
    }
    const selectionToken = jobSelectionGateRef.current!.begin();
    pendingJobIdRef.current = null;
    // Only a LIST offset is worth restoring on Back. Opening another job (Similar jobs) from inside a detail page
    // must keep the list offset captured when the first detail opened, not the reader's detail scroll.
    if (typeof window !== "undefined" && !selectedJob) {
      scrollPositionRef.current = window.scrollY;
    }
    setSelectedJob(job);
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      params.set("id", job.id);
      window.history.pushState(
        { jobId: job.id, scrollPos: scrollPositionRef.current },
        "",
        `${window.location.pathname}?${params.toString()}`
      );
    }
    // Fetch full job record with description if missing, short, or has unlock error
    if (job.lean || !job.description || job.description.length < 50 || job.proUnlockError) {
      try {
        const fullJob = await getLiveJobById(job.id, isPro);
        if (fullJob && jobSelectionGateRef.current!.isCurrent(selectionToken)) {
          if (typeof job.matchScore === "number" && fullJob.scoreRevision && fullJob.scoreRevision === job.scoreRevision) {
            fullJob.matchScore = job.matchScore;
          }
          setSelectedJob(keepSameJobLogoIdentity({ ...fullJob, lean: false, experienceBuckets: undefined }, job));
        }
      } catch {}
    }
  };

  const handleBackToList = () => {
    jobSelectionGateRef.current!.cancel();
    pendingJobIdRef.current = null;
    setSelectedJob(null);
    setDetailLoading(false);
    setDetailStatus(null);
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      params.delete("id");
      params.delete("jobId");
      const nextQuery = params.toString();
      window.history.replaceState(
        { scrollPos: scrollPositionRef.current || 0 },
        "",
        nextQuery ? `${window.location.pathname}?${nextQuery}` : window.location.pathname
      );
      requestAnimationFrame(() => {
        window.scrollTo(0, scrollPositionRef.current || 0);
      });
    }
  };

  const handleUpgradeBackToList = () => {
    setJobTapUpgradeOpen(false);
    if (typeof window !== "undefined") {
      requestAnimationFrame(() => {
        window.scrollTo(0, scrollPositionRef.current || 0);
      });
    }
  };

  const handleHideJob = (e: React.MouseEvent, jobId: string) => {
    e.stopPropagation();
    // Already hidden: a repeat tap must not push a duplicate id (the count badge counts entries).
    if (hiddenJobIds.includes(jobId)) return;
    const updated = [...hiddenJobIds, jobId];
    setHiddenJobIds(updated);
    try {
      const storageKey = getScopedHiddenJobsKey(user?.id);
      localStorage.setItem(storageKey, JSON.stringify(updated));
    } catch {}
    toast.info(
      "Job hidden from feed",
      { autoClose: 3000 }
    );
  };

  const handleUnhideJob = (e: React.MouseEvent, jobId: string) => {
    e.stopPropagation();
    if (!hiddenJobIds.includes(jobId)) return;
    const updated = hiddenJobIds.filter((id) => id !== jobId);
    setHiddenJobIds(updated);
    try {
      const storageKey = getScopedHiddenJobsKey(user?.id);
      localStorage.setItem(storageKey, JSON.stringify(updated));
    } catch {}
    toast.info(
      "Job restored to feed",
      { autoClose: 3000 }
    );
  };

  const handleLockedAction = (e?: React.MouseEvent) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    if (!user) {
      const currentPath =
        typeof window !== "undefined"
          ? window.location.pathname + window.location.search
          : "/jobs";
      router.push(`/login?returnTo=${encodeURIComponent(currentPath)}`);
    } else {
      setIsPaywallOpen(true);
    }
  };

  useEffect(() => {
    const roles = (user && preferences?.roles ? preferences.roles : [])
      .filter((r): r is string => typeof r === "string" && Boolean(r.trim()))
      .slice(0, 3);
    const cacheKey = `suggested-searches:v1:${roles.join("|").toLowerCase()}`;
    try {
      const cached = sessionStorage.getItem(cacheKey);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setSuggestedSearches(parsed);
          return;
        }
      }
    } catch {}
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    const qs = roles.length ? `?roles=${encodeURIComponent(roles.join(","))}` : "";
    fetch(`/api/jobs/suggested-searches${qs}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`status ${r.status}`))))
      .then((body) => {
        const list: SavedFilterPreset[] = Array.isArray(body?.suggestions)
          ? body.suggestions.filter(
              (x: unknown): x is SavedFilterPreset =>
                Boolean(x) && typeof (x as SavedFilterPreset).name === "string" && typeof (x as SavedFilterPreset).category === "string"
            )
          : [];
        if (list.length > 0) {
          setSuggestedSearches(list);
          try {
            sessionStorage.setItem(cacheKey, JSON.stringify(list));
          } catch {}
        }
      })
      .catch(() => {
        // fail-open: the section stays hidden
      })
      .finally(() => clearTimeout(timer));
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, preferences?.roles]);

  const handleApplySavedFilter = (preset: SavedFilterPreset) => {
    // A suggested search replaces the filters instead of stacking on them: a stale category, work model, level or
    // company from the previous state would AND with the preset and return rows that do not fit it.
    handleResetFilters();
    setSearch(preset.search ?? "");
    setSelectedCategory(preset.category ?? "");
    setRemoteOnly(preset.remoteOnly ?? false);
    toast.info(`Applied filter: "${preset.name}"`);
  };

  // Right-panel summary rows, derived only from the live filter state.
  const currentFilterRows: Array<[string, string]> = [
    ["Search", search.trim()],
    ["Country", selectedCountryCode],
    ["Location", selectedLocation],
    ["Category", selectedCategory ? jobFunctionLabel(selectedCategory) : ""],
    ["Level", parseExperienceLevels(selectedLevel).map((l) => EXPERIENCE_LEVEL_LABELS[l]).join(", ")],
    ["Job type", filterValuesLabel(JOB_TYPE_FILTER_LABELS, selectedJobType)],
    ["Work model", filterValueLabel(WORK_MODEL_FILTER_LABELS, selectedWorkModel || (remoteOnly ? "remote" : ""))],
    ["Posted", selectedDatePosted ? filterValueLabel(DATE_POSTED_FILTER_LABELS, selectedDatePosted) : ""],
    ["Company", selectedCompany],
  ].filter((row): row is [string, string] => Boolean(row[1]));

  // One score per job + candidate snapshot + scoring version: remember what each card showed, and give the
  // detail the feed score, else that remembered score (reload / job not on this page), else its computed fallback.
  const scoreSnap = matchScoreSnapshot(candidate, preferences?.updatedAt);
  // A saved-input revision also refreshes an already-open detail. Never replace a different selection.
  useEffect(() => {
    const id = selectedJob?.id;
    if (!id) return;
    let cancelled = false;
    getLiveJobById(id, isPro).then((fresh) => {
      if (cancelled || !fresh) return;
      setSelectedJob((current) => current?.id === id ? keepSameJobLogoIdentity({ ...current, ...fresh, lean: false, experienceBuckets: undefined }, current) : current);
    }).catch((error) => console.warn("Failed to refresh selected job score:", error));
    return () => { cancelled = true; };
    // selectedJob identity, rather than the full object, avoids a refresh loop after the result is set.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scoreSnap, selectedJob?.id, isPro]);
  useEffect(() => {
    rememberMatchScores(scoreSnap, liveJobs);
  }, [scoreSnap, liveJobs]);
  // A detail fetch with a newer score-input revision makes that card's feed score stale: invalidate it there too.
  useEffect(() => {
    if (selectedJob) setLiveJobs((prev) => reconcileFeedWithDetail(prev, selectedJob, SCORE_REVISION_CHECK_ENABLED));
  }, [selectedJob]);
  // Paid-only score: entitlement is applied before any feed/remembered score reaches the detail (see detailJobForEntitlement).
  const detailJob = useMemo(() => detailJobForEntitlement(selectedJob, liveJobs, isPro, scoreSnap), [selectedJob, liveJobs, scoreSnap, isPro]);

  // The listing view (not detail/loading) uses the desktop two-column grid with the right panel.
  const isListView = !detailLoading && !(detailStatus === "not-found" && !selectedJob) && !selectedJob;

  const activeFiltersCount =
    (search.trim() ? 1 : 0) +
    (selectedCategory ? 1 : 0) +
    (selectedCountryCode ? 1 : 0) +
    (remoteOnly || selectedWorkModel ? 1 : 0) +
    (selectedLocation ? 1 : 0) +
    (selectedLevel ? 1 : 0) +
    (selectedJobType ? 1 : 0) +
    (selectedDatePosted && selectedDatePosted !== "all" && selectedDatePosted !== "Any time" ? 1 : 0) +
    (selectedExperience && selectedExperience !== "all" && selectedExperience !== "All Experience" ? 1 : 0) +
    (selectedSalaryMin ? 1 : 0) +
    (selectedSourceType ? 1 : 0) +
    (selectedCompany ? 1 : 0) +
    (selectedExcludedTitles.length ? 1 : 0) +
    (selectedIncludedCompanies.length ? 1 : 0) +
    (selectedExcludedCompanies.length ? 1 : 0) +
    (effectiveYears.mode !== "inherit" ? 1 : 0) +
    (effectiveViewHiddenJobs ? 1 : 0);
  const hasActiveFilters = activeFiltersCount > 0;
  // Phone + saved preferences: Filters is the saved-preferences sheet (as in the reference video); its badge counts them.
  const phoneSavedFilters = Boolean(isPhone && user && preferences);
  const savedPreferenceCount = preferences
    ? activePreferenceCount(draftFromPreferences(preferences), preferences.feedConstraintsAvailable !== false && savedFeedConstraintsEnforced())
    : 0;

  // Onboarding choices shown as pre-selected on the existing controls: display only (never sent as filters, not
  // counted, no pills). A control with its own value (URL or manual) or one cleared by the user shows that instead.
  const dismissSaved = (keys: SavedControlKey[]) => {
    if (keys.length) setDismissedSaved((prev) => Array.from(new Set([...prev, ...keys])));
  };
  const savedSummary = useMemo(
    () => (user && preferences && activeTab === "recommended" ? savedPrioritiesSummary(savedControlDisplay(preferences)) : ""),
    [user, preferences, activeTab]
  );
  const savedDisplay = useMemo(() => {
    if (!user || !preferences || activeTab !== "recommended") return undefined;
    const all = savedControlDisplay(preferences);
    const out: Partial<Record<SavedControlKey, string>> = {};
    for (const k of SAVED_CONTROL_KEYS) if (all[k] && !dismissedSaved.includes(k)) out[k] = all[k];
    return out;
  }, [user, preferences, activeTab, dismissedSaved]);

  // Saved onboarding priorities shown dashed on the filter bar are display-only (they rank, never filter),
  // but the panel must not claim "No filters applied" while the bar shows them: list them, labelled as saved.
  // A control with its own explicit value is already listed above; never list the same control twice.
  const savedFilterRows: Array<[string, string]> = (
    [
      ["Country", savedDisplay?.countryCode, selectedCountryCode],
      ["Job type", savedDisplay?.jobType ? filterValuesLabel(JOB_TYPE_FILTER_LABELS, savedDisplay.jobType) : undefined, selectedJobType],
      ["Work model", savedDisplay?.workModel ? filterValueLabel(WORK_MODEL_FILTER_LABELS, savedDisplay.workModel) : undefined, selectedWorkModel || (remoteOnly ? "remote" : "")],
    ] as Array<[string, string | undefined, string]>
  )
    .filter(([, saved, explicit]) => Boolean(saved) && !explicit)
    .map(([label, saved]) => [`${label} (saved)`, saved as string] as [string, string]);

  const filterValues: JobFilterValues = useMemo(() => ({
    countryCode: selectedCountryCode,
    location: selectedLocation,
    category: selectedCategory,
    level: selectedLevel,
    jobType: selectedJobType,
    workModel: selectedWorkModel || (remoteOnly ? "remote" : ""),
    datePosted: selectedDatePosted,
    experience: selectedExperience,
    salaryMin: selectedSalaryMin,
    // The number carries the currency it was entered in, so the server does not read an INR target as USD.
    salaryCurrency: preferences?.salaryCurrency ?? null,
    sourceType: selectedSourceType,
    company: selectedCompany,
    excludedTitles: selectedExcludedTitles,
    includedCompanies: selectedIncludedCompanies,
    excludedCompanies: selectedExcludedCompanies,
    requiredYears: selectedYears,
    hidden: effectiveViewHiddenJobs,
    sort: sortBy,
  }), [
    selectedCountryCode,
    selectedLocation,
    selectedCategory,
    selectedLevel,
    selectedJobType,
    selectedWorkModel,
    remoteOnly,
    selectedDatePosted,
    selectedExperience,
    selectedSalaryMin,
    selectedSourceType,
    selectedCompany,
    selectedExcludedTitles,
    selectedIncludedCompanies,
    selectedExcludedCompanies,
    selectedYears,
    viewHiddenJobs,
    effectiveViewHiddenJobs,
    sortBy,
  ]);

  const handleFilterChange = (patch: Partial<JobFilterValues>) => {
    dismissSaved(SAVED_CONTROL_KEYS.filter((k) => patch[k] !== undefined));
    if (patch.countryCode !== undefined) setSelectedCountryCode(patch.countryCode);
    if (patch.location !== undefined) setSelectedLocation(patch.location);
    if (patch.category !== undefined) setSelectedCategory(patch.category);
    if (patch.level !== undefined) setSelectedLevel(patch.level);
    if (patch.jobType !== undefined) setSelectedJobType(patch.jobType);
    if (patch.workModel !== undefined) {
      setSelectedWorkModel(patch.workModel);
      setRemoteOnly(isRemoteOnlyWorkModel(patch.workModel));
    }
    if (patch.datePosted !== undefined) setSelectedDatePosted(patch.datePosted);
    if (patch.experience !== undefined) setSelectedExperience(patch.experience);
    if (patch.salaryMin !== undefined) setSelectedSalaryMin(String(patch.salaryMin));
    if (patch.sourceType !== undefined) setSelectedSourceType(patch.sourceType);
    if (patch.company !== undefined) setSelectedCompany(patch.company);
    if (patch.hidden !== undefined) setViewHiddenJobs(patch.hidden);
    if (patch.sort !== undefined) setSortBy(patch.sort);
    setPage(1);
  };

  const handleApplyAllFiltersNow = (updated: JobFilterValues, nextYears: ExplicitYears | null) => {
    dismissSaved(SAVED_CONTROL_KEYS);
    phCapture("filter_changed", { path: "/jobs" });
    setSelectedCountryCode(updated.countryCode || "");
    setSelectedLocation(updated.location);
    setSelectedCategory(updated.category);
    setSelectedLevel(updated.level);
    setSelectedJobType(updated.jobType);
    setSelectedWorkModel(updated.workModel);
    setRemoteOnly(isRemoteOnlyWorkModel(updated.workModel));
    setSelectedDatePosted(updated.datePosted);
    if (updated.experience !== undefined) setSelectedExperience(updated.experience);
    setSelectedSalaryMin(updated.salaryMin !== undefined ? String(updated.salaryMin) : "");
    setSelectedSourceType(updated.sourceType || "");
    setSelectedCompany(updated.company || "");
    // Sheets without list controls (desktop drawers) leave these undefined: keep the current lists.
    if (updated.excludedTitles) setSelectedExcludedTitles(updated.excludedTitles);
    if (updated.includedCompanies) setSelectedIncludedCompanies(updated.includedCompanies);
    if (updated.excludedCompanies) setSelectedExcludedCompanies(updated.excludedCompanies);
    if (nextYears) setSelectedYears(nextYears);
    setViewHiddenJobs(updated.hidden);
    setSortBy(updated.sort);
    setPage(1);
    setAllFiltersDrawerOpen(false);
    setMobileFiltersOpen(false);
  };

  /**
   * Apply contract with the drawer: returns true (applied; the drawer may close) or false (rejected; nothing was
   * applied and the drawer keeps its open state and draft). A years choice is applied only after a fresh capability
   * answer and only if nothing newer (Apply, Clear, URL restore, tab change, auth change, unmount) happened meanwhile.
   */
  const handleApplyAllFilters = (updated: JobFilterValues): boolean | Promise<boolean> => {
    const epoch = ++yearsEpoch.current; // every Apply supersedes a pending commit, filter-only ones included
    if (updated.requiredYears === undefined) { handleApplyAllFiltersNow(updated, null); return true; }
    const nextYears = normalizeExplicitYears(updated.requiredYears);
    if (nextYears.mode === "inherit") { handleApplyAllFiltersNow(updated, nextYears); return true; }
    return refreshYearsCapability().catch(() => false).then((ok) => {
      if (epoch !== yearsEpoch.current || activeTabRef.current !== "recommended") return false;
      if (!ok) {
        toast.info("Required-years filter is not available right now, so nothing was applied. Your choices are kept.");
        return false;
      }
      handleApplyAllFiltersNow(updated, nextYears);
      return true;
    });
  };

  const jobTabs: TopBarTab[] = [
    {
      id: "recommended",
      label: "For You",
      active: activeTab === "recommended",
      onClick: () => {
        setActiveTab("recommended");
        setPage(1);
      },
    },
    {
      id: "saved",
      label: "Saved",
      count: savedCount,
      active: activeTab === "saved" || activeTab === "liked",
      onClick: () => {
        setActiveTab("saved");
        setPage(1);
      },
    },
    {
      id: "applied",
      label: "Applied",
      count: appliedCount,
      active: activeTab === "applied",
      onClick: () => {
        setActiveTab("applied");
        setPage(1);
      },
    },
  ];

  return (
    <div className={`cm-jobs-reference ${isListView ? "cm-mobile-list" : "cm-mobile-detail"} min-h-screen bg-[#F8FAFC] text-[#0F172A] flex flex-col font-sans`}>
      {/* <GuideHeader /> replaced by unified AppIconRail / AppTopBar shell before and after login (!user) */}

      {/* Left Icon Rail (fixed 72px wide narrow / 240px expanded on desktop, bottom tab bar on mobile) */}
      <AppIconRail />

      {/* Main Content Area (offset by 72px or 240px on desktop) */}
      <div className={`flex-1 ${isExpanded ? "md:pl-[240px]" : "md:pl-[72px]"} flex flex-col min-w-0 pb-6 md:pb-0 lg:bg-slate-100 transition-[padding] duration-300 ease-[cubic-bezier(0.2,0,0,1)]`}>
        {/* Top bar for both guest and signed-in users: 56px, white, 1px bottom border */}
        <AppTopBar
          pageLabel="JOBS"
          tabs={jobTabs}
          searchValue={search}
          onSearchChange={setSearch}
          searchPlaceholder={isPro ? "Search by title or company" : "Search by title"}
          user={user}
          isPro={isPro}
          hidePlanPill
          // Mobile feed shows the same tabs (the old External carve-out went away with the tab itself).
          mobileTabs={isListView ? jobTabs : undefined}
        />
        <main
          id="main-content"
          data-testid="jobs-main-content"
          className={`flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 pt-3 sm:pt-4 space-y-3 pb-4 md:pb-32 lg:pb-12 ${isListView ? "lg:grid lg:grid-cols-[minmax(0,1fr)_316px] lg:grid-rows-[auto_1fr] lg:gap-x-8 lg:items-start lg:max-w-none" : ""}`}
        >
          {detailLoading ? (
            <div data-testid="job-detail-skeleton" className="max-w-[880px] lg:max-w-[1240px] w-full mx-auto space-y-4 animate-pulse">
              <div className="bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-6 space-y-4">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-xl bg-slate-200" />
                  <div className="space-y-2 flex-1">
                    <div className="w-32 h-4 bg-slate-200 rounded" />
                    <div className="w-20 h-3 bg-slate-100 rounded" />
                  </div>
                </div>
                <div className="w-3/4 h-7 bg-slate-200 rounded" />
                <div className="flex gap-2 pt-2 border-t border-[#E2E8F0]">
                  <div className="w-24 h-7 bg-slate-100 rounded-full" />
                  <div className="w-28 h-7 bg-slate-100 rounded-full" />
                  <div className="w-24 h-7 bg-slate-100 rounded-full" />
                </div>
              </div>
              <div className="bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-6 space-y-3">
                <div className="w-36 h-5 bg-slate-200 rounded" />
                <div className="w-full h-4 bg-slate-100 rounded" />
                <div className="w-5/6 h-4 bg-slate-100 rounded" />
                <div className="w-4/6 h-4 bg-slate-100 rounded" />
              </div>
            </div>
          ) : detailStatus === "not-found" && !selectedJob ? (
            <div data-testid="job-not-found-state" className="bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-10 sm:p-14 text-center space-y-3 shadow-none max-w-[880px] mx-auto">
              <div className="w-12 h-12 rounded-full bg-slate-100 text-[#475569] flex items-center justify-center mx-auto">
                <AlertCircle className="w-6 h-6" />
              </div>
              <h3 className="text-base font-bold text-[#0F172A]">Job not found</h3>
              <p className="text-xs text-[#475569] max-w-sm mx-auto">
                This job posting might have been removed or the link is invalid.
              </p>
              <div className="pt-2">
                <button
                  type="button"
                  onClick={handleBackToList}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-bold transition cursor-pointer min-h-[44px]"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to all jobs</span>
                </button>
              </div>
            </div>
          ) : jobTapUpgradeOpen ? (
            /* Same full-page upgrade screen as the Radar/Tracker nav tap (owner, 5 Dec) */
            <div className="max-w-[880px] lg:max-w-[1240px] w-full mx-auto" data-testid="job-tap-upgrade-screen">
              <div className="mb-3">
                <button
                  type="button"
                  onClick={handleUpgradeBackToList}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-white ring-1 ring-[#E2E8F0] text-[#0F172A] text-xs font-bold transition cursor-pointer min-h-[44px] hover:bg-[#F1F5F9]"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to all jobs</span>
                </button>
              </div>
              <ProUpgradeScreen
                title="Unlock Full Job Details"
                subtitle="Upgrade to Career Monke Pro to see verified employer names, locations, salary ranges, match scores and official apply links."
              />
            </div>
          ) : selectedJob ? (
            /* In-place job detail swap inside the same shell */
            <div className="max-w-[880px] lg:max-w-[1240px] w-full mx-auto">
              <JobDetailView
                job={detailJob ?? selectedJob}
                candidate={candidate}
                resumeState={resumeState}
                user={user}
                isPro={isPro}
                isSaved={savedJobIds.includes(selectedJob.id)}
                isApplied={Boolean(selectedJobTrackedApp && selectedJobTrackedApp.stage !== "saved")}
                trackedStage={selectedJobTrackedApp?.stage || null}
                isUpdatingApplied={updatingAppliedJobId === selectedJob.id}
                onSave={() => handleSaveJob(selectedJob)}
                onToggleApplied={() => handleToggleApplied(selectedJob)}
                onApply={(e) => {
                  trackFunnelEvent("apply_started", { path: "/jobs" });
                  phCapture("job_apply_clicked", { jobId: selectedJob?.id });
                  if (!isPro || selectedJob?.proUnlockError) {
                    handleLockedAction(e);
                  }
                }}
                onBack={handleBackToList}
                onHide={(e) => {
                  handleHideJob(e || ({ stopPropagation: () => {} } as any), selectedJob.id);
                  handleBackToList();
                }}
                onRetryUnlock={() => handleRetryUnlock(selectedJob.id)}
                isRetryingUnlock={isRetryingUnlock}
                similarJobs={similarJobs}
                onSelectJob={(job) => {
                  void handleSelectJob(job);
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }}
                onSimilarLogoUnresolved={markLogoUnresolved}
                isExpired={detailStatus === "expired" || selectedJob.isExpired}
                onLoadCompanyProfile={handleLoadCompanyProfile}
              />
            </div>
          ) : (
            <>
              <div className="space-y-2 sm:space-y-3 lg:col-start-1">
                {/* Desktop saved-priorities banner and "Recommended uses your saved preferences" row removed (owner, 28 Nov 09:14).
                    Saved preferences stay editable: phone Filters button and the All Filters drawer open the same sheet. */}
                {user && preferences && (
                  <PreferencesSheet
                    key={user.id}
                    ownerId={user.id}
                    isOpen={preferencesOpen}
                    onClose={() => setPreferencesOpen(false)}
                    committed={preferences}
                    accountPlan={isPro ? "pro" : isProDefinitive ? "free" : "unknown"}
                    triggerRef={phoneSavedFilters ? filtersTriggerRef : preferencesTriggerRef}
                    onSave={async (next) => {
                      // Persist once; the saved-event re-reads the row, which changes the feed query key
                      // and resets pagination through the existing loader. A failure rejects to the sheet.
                      await saveUserPreferences(next, user.id);
                      toast.success("Preferences updated. Refreshing your recommendations.");
                    }}
                  />
                )}

                {/* 3. COMPACT FILTER TOOLBAR */}
                {/* Contract assertions: sticky top-[64px] z-tk-sticky Active: Clear all mobileFiltersOpen SlidersHorizontal aria-label="Sort by" */}
                <JobFilterBar
                  filters={filterValues}
                  onChange={handleFilterChange}
                  onClearAll={handleResetFilters}
                  activeCount={phoneSavedFilters ? savedPreferenceCount : activeFiltersCount}
                  hiddenCount={hiddenJobIds.length}
                  onOpenAllFilters={() => { yearsEpoch.current++; setAllFiltersDrawerOpen(true); }}
                  onOpenMobileFilters={() => (phoneSavedFilters ? setPreferencesOpen(true) : setMobileFiltersOpen(true))}
                  isMobileFiltersOpen={phoneSavedFilters ? preferencesOpen : mobileFiltersOpen}
                  mobileFiltersTriggerRef={filtersTriggerRef}
                  allFiltersTriggerRef={allFiltersTriggerRef}
                  hasConfirmedResume={hasConfirmedResume}
                  savedDisplay={savedDisplay}
                  isPro={isPro}
                />

                <AllFiltersDrawer
                  isOpen={allFiltersDrawerOpen && !isPhone}
                  onClose={() => {
                    yearsEpoch.current++; // closing/cancelling ends the session: a pending years Apply must not commit afterwards
                    setAllFiltersDrawerOpen(false);
                    allFiltersTriggerRef.current?.focus();
                  }}
                  filters={filterValues}
                  onApply={handleApplyAllFilters}
                  onResetAll={handleResetFilters}
                  activeCount={activeFiltersCount}
                  triggerRef={allFiltersTriggerRef}
                  yearsControl={{
                    ready: yearsFilterReady === true,
                    tabSupported: activeTab === "recommended",
                    checking: yearsChecking,
                    saved: preferences && (preferences.requiredYearsMin != null || preferences.requiredYearsMax != null)
                      ? { min: preferences.requiredYearsMin ?? null, max: preferences.requiredYearsMax ?? null }
                      : null,
                  }}
                  onYearsRecheck={() => { void refreshYearsCapability(); }}
                  savedPriorities={
                    savedSummary
                      ? { summary: savedSummary, onEdit: () => { yearsEpoch.current++; setAllFiltersDrawerOpen(false); setPreferencesOpen(true); } }
                      : undefined
                  }
                  isPro={isPro}
                />

                <PhoneVideoFilters
                  isOpen={mobileFiltersOpen && isPhone}
                  onClose={() => {
                    setMobileFiltersOpen(false);
                    filtersTriggerRef.current?.focus();
                  }}
                  filters={filterValues}
                  onApply={handleApplyAllFilters}
                  triggerRef={filtersTriggerRef}
                  isPro={isPro}
                />
                <MobileFilterSheet
                  isOpen={mobileFiltersOpen && !isPhone}
                  onClose={() => {
                    setMobileFiltersOpen(false);
                    filtersTriggerRef.current?.focus();
                  }}
                  filters={filterValues}
                  onApply={handleApplyAllFilters}
                  onResetAll={handleResetFilters}
                  activeCount={activeFiltersCount}
                  hiddenCount={hiddenJobIds.length}
                  hideHiddenJobs={isPhone}
                  triggerRef={filtersTriggerRef}
                />
              </div>

              {/* Jobs List Feed & Right Rail (Main Column ~1240px, Right Rail ~316px, Gap 32px on Desktop) */}
              <div className="flex flex-col lg:flex-row gap-8 items-start w-full min-w-0 lg:col-start-1">
                {/* Left Feed Column: about 1240px max on wide desktop, flex-1 */}
                <div className="w-full lg:max-w-[1240px] flex-1 space-y-3 min-w-0">
                  {loadingJobs ? (
                    /* Skeleton Loader matching layout exactly */
                    <div className="space-y-3" data-testid="jobs-skeleton-list">
                      {[1, 2, 3, 4, 5].map((i) => (
                        <div
                          key={i}
                          className="bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-5 shadow-none space-y-4"
                        >
                          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                            <div className="flex items-start gap-3.5 min-w-0 flex-1">
                              <div className="w-12 h-12 rounded-xl bg-slate-200/80 shrink-0 animate-pulse motion-reduce:animate-none" />
                              <div className="space-y-2 flex-1 min-w-0">
                                <div className="h-4 w-48 sm:w-64 bg-slate-200/80 rounded animate-pulse" />
                                <div className="h-3.5 w-32 bg-slate-100 rounded animate-pulse" />
                                <div className="flex flex-wrap gap-1.5 pt-1">
                                  <div className="h-5 w-20 bg-slate-100 rounded-full" />
                                  <div className="h-5 w-16 bg-slate-100 rounded-full" />
                                  <div className="h-5 w-24 bg-slate-100 rounded-full" />
                                </div>
                              </div>
                            </div>
                            <div className="w-44 h-28 rounded-[16px] bg-slate-100 shrink-0 hidden sm:block animate-pulse" />
                          </div>
                          <div className="flex items-center justify-between pt-3 border-t border-[#E2E8F0]">
                            <div className="w-10 h-10 rounded-full bg-slate-100 animate-pulse" />
                            <div className="w-24 h-10 rounded-full bg-slate-200/80 animate-pulse" />
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : showsDegradedFeedState(activeTab, isDegraded) ? (
                    /* Degraded / HTTP 503 error state */
                    <div data-testid="search-degraded-state" className="bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-6 sm:p-14 text-center space-y-3 shadow-none">
                      <div className="w-12 h-12 rounded-full bg-amber-50 text-amber-600 flex items-center justify-center mx-auto">
                        <AlertCircle className="w-6 h-6" />
                      </div>
                      <h3 className="text-base font-bold text-[#0F172A]">Couldn&apos;t load jobs</h3>
                      <p className="text-xs text-[#475569] max-w-sm mx-auto">
                        We encountered a temporary issue querying the jobs directory. Please try again.
                      </p>
                      <div className="pt-2">
                        <button
                          type="button"
                          onClick={() => {
                            setIsDegraded(false);
                            setLoadingJobs(true);
                            setRetryNonce((n) => n + 1);
                          }}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-bold transition cursor-pointer min-h-[44px]"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Retry</span>
                        </button>
                      </div>
                    </div>
                  ) : displayedJobs.length === 0 && !(canLoadMore && (loadingMore || loadMoreError || autoLoadPaused || logoHidAny)) ? (
                    /* With zero cards but a running, failed or paused continuation, the list branch below renders
                       its tail (loading, Retry or Load More) instead of an empty state that would hide recovery. */
                    /* Empty state distinguishing no saved vs filtered vs no applied */
                    <div className="bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-6 sm:p-14 text-center space-y-3 shadow-none">
                      <div className="w-12 h-12 rounded-full bg-[#F1F5F9] text-[#475569] flex items-center justify-center mx-auto">
                        {activeTab === "saved" || activeTab === "liked" ? (
                          <Heart className="w-6 h-6 text-[#475569]" />
                        ) : activeTab === "applied" ? (
                          <Briefcase className="w-6 h-6 text-[#475569]" />
                        ) : (
                          <Search className="w-6 h-6" />
                        )}
                      </div>
                      <h3 className="text-base font-bold text-[#0F172A]">
                        {effectiveViewHiddenJobs
                          ? "No hidden positions"
                          : (activeTab === "saved" || activeTab === "liked")
                          ? savedCount === 0
                            ? "No saved jobs yet"
                            : "No saved jobs match your active filters"
                          : activeTab === "applied"
                          ? appliedCount === 0
                            ? "No tracked applications yet"
                            : "No applied jobs match your active filters"
                          : hasActiveFilters
                          ? "No positions match your active filters"
                          : "No positions currently found"}
                      </h3>
                      <p className="text-xs text-[#475569] max-w-sm mx-auto">
                        {effectiveViewHiddenJobs
                          ? "Positions you hide from the feed will appear here so you can unhide them anytime."
                          : (activeTab === "saved" || activeTab === "liked")
                          ? savedCount === 0
                            ? "Save roles you're interested in by clicking the bookmark/heart icon on any job card to review them later."
                            : "Try clearing or broadening your filters to view all your saved roles."
                          : activeTab === "applied"
                          ? appliedCount === 0
                            ? "Mark jobs as applied to track interview stages, application dates, and notes in one place."
                            : "Try clearing or broadening your filters to view all your applied positions."
                          : hasActiveFilters
                          ? "Try adjusting your search keyword, work model, or level filters to view more opportunities."
                          : "We refresh verified career site postings regularly. Try checking back shortly."}
                      </p>
                      {hasActiveFilters && (
                        <div className="pt-2">
                          <button
                            type="button"
                            onClick={handleResetFilters}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#F1F5F9] hover:bg-[#E2E8F0] text-[#0F172A] text-xs font-bold transition cursor-pointer min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
                          >
                            <RotateCcw className="w-3.5 h-3.5 text-[#2563EB]" />
                            <span>Reset active filters</span>
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    /* Job Cards List (Single column, 12px gap) */
                    <div className="space-y-3">
                      {appliedEligibility && appliedEligibility.countries && appliedEligibility.countries.length > 0 && (
                        <div className="text-xs text-[#64748B] px-1 py-0.5" data-testid="eligibility-banner">
                          {/* No number: appliedEligibility.filteredOut is a page or scan drop, not a corpus count
                              (the search route sets it from the served page and from the scanned candidates), so a
                              "N hidden" here claimed a corpus total it never had. The sentence alone is true. */}
                          Showing jobs eligible in {appliedEligibility.countries.join(", ")} (+ worldwide remote)
                        </div>
                      )}
                      {displayedJobs.map((job, index) => {
                        const isSaved = savedJobIds.includes(job.id);
                        const staggerDelay = Math.min(index * 0.03, 0.3);
                        const diagnostics = cardDiagnosticsMap.get(job.id) ?? getJobDiagnostics(job, candidate);
                        const matchScore = getJobMatchScore(job, candidate, isPro, Boolean(user));
                        const cardZeroSkills = Boolean(diagnostics && diagnostics.matchedSkills && diagnostics.matchedSkills.length === 0);
                        const isRecent = Boolean(job.postedAt && isPostedUnder24Hours(job.postedAt) && isEarlyApplicant(job));
                        const postedRelative = arrivalAgeLabel(job.firstSeenAt) || null;
                        const companyPills = getCompanyTagPills(job.category);
                        const locInfo = parseJobLocation(job.location);
                        const jobLevel = inferJobLevel(job.title);
                        const formattedJobType = formatJobType(job.type);

                        return (
                          <motion.article
                            key={job.id}
                            data-testid="job-card"
                            data-job-id={job.id}
                            data-tour={index === 0 ? "tour-job-details" : undefined}
                            initial={shouldReduceMotion ? false : { opacity: 0, y: 10 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={
                              shouldReduceMotion
                                ? { duration: 0.01 }
                                : { duration: 0.22, delay: staggerDelay, ease: [0.22, 1, 0.36, 1] }
                            }
                            onClick={() => handleSelectJob(job)}
                            tabIndex={0}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && e.target === e.currentTarget) {
                                handleSelectJob(job);
                              }
                            }}
                            className="group bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-4 shadow-none transition-[box-shadow,border-color] duration-200 hover:ring-[#93C5FD] focus:ring-2 focus:ring-[#93C5FD] focus:outline-none cursor-pointer min-h-fit"
                          >
                            <JobCardContent
                              job={job}
                              index={index}
                              isPro={isPro}
                              locationVisible={isPro}
                              salaryVisible={isPro}
                              isSaved={isSaved}
                              matchScore={matchScore}
                              cardZeroSkills={cardZeroSkills}
                              isRecent={isRecent}
                              postedRelative={postedRelative}
                              companyPills={companyPills}
                              locInfo={locInfo}
                              jobLevel={jobLevel}
                              formattedJobType={formattedJobType}
                              getTagColorClass={getTagColorClass}
                              formatRelativeTime={arrivalAgeLabel}
                              handleHideJob={handleHideJob}
                              isHidden={hiddenJobIds.includes(job.id)}
                              handleUnhideJob={handleUnhideJob}
                              handleToggleApplied={handleToggleApplied}
                              handleSaveJob={handleSaveJob}
                              handleSelectJob={handleSelectJob}
                              handleLockedAction={handleLockedAction}
                              onLogoUnresolved={() => markLogoUnresolved(job.id)}
                            />
                          </motion.article>
                        );
                      })}

                      {/* Load More Pagination: strictly scoped to tabs with active server-side pagination.
                          Scrolling auto-loads via the sentinel; a button appears only for error or paused recovery. */}
                      {canLoadMore && (
                        // overflow-anchor:none: otherwise scroll anchoring keeps this block in view as cards are
                        // inserted above it, the sentinel stays visible and pages chain-load.
                        <div className="pt-4 text-center [overflow-anchor:none]" aria-live="polite">
                          <div ref={loadMoreSentinelRef} data-testid="jobs-load-more-sentinel" aria-hidden="true" />
                          {loadMoreError && (
                            <p className="text-xs text-[#B91C1C] pb-2" role="alert">Couldn&apos;t load more jobs.</p>
                          )}
                          {loadingMore && <p className="text-xs text-[#475569] py-3" role="status">Loading Positions...</p>}
                          {(isPhone ? !loadingMore : (loadMoreError || autoLoadPaused || hiddenFetchCapped)) && (
                            <button
                              type="button"
                              onClick={handleLoadMoreClick}
                              disabled={loadingMore}
                              className="px-6 py-3 rounded-xl border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[#0F172A] text-xs font-bold transition shadow-none cursor-pointer disabled:opacity-60 min-h-[44px]"
                            >
                              {loadMoreError ? "Retry" : "Load More Verified Positions"}
                            </button>
                          )}
                        </div>
                      )}
                      {activeTab === "recommended" && !canLoadMore && (isPhone ? (!loadingJobs && !isDegraded && displayedJobs.length > 0) : page > 1) && (
                        <p data-testid="jobs-list-end" className="pt-4 text-center text-xs text-[#475569]">
                          {isPhone ? "You've reached the end of this recommended list for your current search and filters." : "You've reached the end of this list."}
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {/* Right Rail Column: about 316px, sticky, hidden on mobile */}
              </div>
              {/* Right panel (desktop >=1024px only): continuous white surface, listing-only content.
                  Hidden below lg, so moving it out of the list row cannot change mobile/tablet. */}
              <aside
                aria-label="Listing summary"
                data-testid="jobs-right-panel"
                className="hidden lg:block lg:col-start-2 lg:row-start-1 lg:row-span-2 lg:self-stretch bg-white border-l border-[#E2E8F0] lg:-mr-8 lg:!-mt-4 lg:-mb-12 lg:min-h-[calc(100vh-56px)]"
              >
                <div className="sticky top-14 p-4 space-y-3 max-h-[calc(100vh-56px)] overflow-y-auto">
                  {/* User Profile & Subscription Card (signed-in only) */}
                  {user && (
                    <div className="bg-white rounded-[16px] border border-[#E2E8F0] p-4 space-y-3" data-testid="sidebar-user-card">
                      <div className="flex items-center justify-between gap-2.5">
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <div className="w-8 h-8 rounded-full bg-[#2563EB] text-white font-bold text-xs flex items-center justify-center shrink-0 shadow-xs">
                            {user.email ? user.email.slice(0, 1).toUpperCase() : "U"}
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="font-bold text-sm text-[#0F172A] truncate">
                              {((user.user_metadata?.full_name as string) ||
                                (user.user_metadata?.name as string) ||
                                (candidate?.name as string) ||
                                (user.email ? user.email.split("@")[0] : "Candidate")).replace(/^\w/, (c) => c.toUpperCase())}
                            </p>
                          </div>
                        </div>
                        {isProDefinitive ? (
                          <span
                            data-testid="sidebar-plan-badge"
                            className={`px-2 py-0.5 rounded text-[11px] font-semibold shrink-0 ${
                              isPro
                                ? "bg-[#EFF6FF] text-[#1E40AF] border border-[#BFDBFE]"
                                : "bg-slate-100 text-[#475569] border border-slate-200"
                            }`}
                          >
                            {isPro ? "Pro" : "Free"}
                          </span>
                        ) : (
                          <span
                            data-testid="sidebar-plan-badge"
                            className="w-10 h-5 rounded bg-slate-100 animate-pulse shrink-0 border border-slate-200"
                            aria-hidden="true"
                          />
                        )}
                      </div>
                      <div className="border-b border-[#E2E8F0]" />
                    </div>
                  )}

                  {/* Current filter summary, derived from the live filter state */}
                  <section className="space-y-2" data-testid="current-filter-summary" aria-labelledby="current-filters-title">
                    <div className="flex items-center justify-between">
                      <h3 id="current-filters-title" className="font-bold text-sm text-[#0F172A]">Current filters</h3>
                      {currentFilterRows.length > 0 && (
                        <button
                          type="button"
                          onClick={handleResetFilters}
                          className="text-xs font-semibold text-[#2563EB] hover:underline cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] rounded"
                        >
                          Clear all
                        </button>
                      )}
                    </div>
                    {currentFilterRows.length === 0 && savedFilterRows.length === 0 ? (
                      <p className="text-xs text-[#475569]">No filters applied. Showing all listings in this tab.</p>
                    ) : (
                      <dl className="space-y-1.5 text-xs">
                        {currentFilterRows.map(([label, value]) => (
                          <div key={label} className="flex items-start justify-between gap-3">
                            <dt className="text-[#475569] shrink-0">{label}</dt>
                            <dd className="font-semibold text-[#0F172A] text-right truncate" title={value}>{value}</dd>
                          </div>
                        ))}
                        {savedFilterRows.map(([label, value]) => (
                          <div key={label} className="flex items-start justify-between gap-3">
                            <dt className="text-[#475569] shrink-0" title="From your saved preferences. It ranks your results; confirm it on the filter bar to filter strictly.">{label}</dt>
                            <dd className="font-semibold text-[#0F172A] text-right truncate" title={value}>{value}</dd>
                          </div>
                        ))}
                      </dl>
                    )}
                  </section>

                  {suggestedSearches && suggestedSearches.length > 0 && (
                  <>
                  <div className="border-b border-[#E2E8F0]" />

                  {/* Live suggestions (signed-in: saved roles first, else biggest live categories); each applies its real category filter and had results when served */}
                  <section className="space-y-2" aria-labelledby="suggested-searches-title">
                    <h3 id="suggested-searches-title" className="font-bold text-sm text-[#0F172A]">Suggested Searches</h3>
                    <div className="space-y-1.5">
                      {suggestedSearches.map((preset) => {
                        const isActive = search === preset.search || (preset.category && selectedCategory === preset.category);
                        return (
                          <button
                            key={preset.name}
                            type="button"
                            onClick={() => handleApplySavedFilter(preset)}
                            className={`w-full text-left p-2.5 rounded-xl text-xs font-medium transition cursor-pointer flex items-center gap-2.5 ${
                              isActive ? "bg-blue-50 text-[#1E3A8A] font-bold" : "hover:bg-slate-50 text-slate-700"
                            }`}
                          >
                            <span className={`w-1 h-5 rounded-full shrink-0 ${isActive ? "bg-[#2563EB]" : "bg-emerald-500"}`} />
                            <span className="truncate">{preset.name}</span>
                          </button>
                        );
                      })}
                    </div>
                  </section>

import { shouldShowUpgradeOnTap } from "@/lib/jobs/tapEntitlement";
import { readFeedSnapshot } from "@/lib/jobs/feedBackRestore";
import React, { useState, useMemo, useCallback, useEffect, useLayoutEffect, useRef, Suspense, startTransition } from "react";
import dynamic from "next/dynamic";
import { useRouter } from "next/navigation";
import { motion, useReducedMotion } from "motion/react";
import { getLiveJobs, getLiveJobById, keepSameJobLogoIdentity, LatestJobSelectionGate, LiveJob, isEarlyApplicant, capJobsPerCompany, type GetJobsResult } from "@/lib/jobs/service";
import { getAuthUser, getUserPreferences, getUserPreferencesWithDeadline, saveUserPreferences } from "@/lib/auth/session";
import { createClient } from "@/lib/supabase/client";
import { getCandidateProfile } from "@/lib/resume/storage";
import { CandidateProfile } from "@/lib/resume/types";
import { UserPreferences } from "@/lib/auth/types";
import { TrackedApplication } from "@/lib/tracker/types";
import {
  addApplicationToTracker,
  getTrackedApplications,
  removeApplicationFromTracker,
  updateApplicationStage,
  quickTrackJob,
  isMatchingTrackerJob,
} from "@/lib/tracker/storage";
import { getProAccessStatus } from "@/lib/billing/subscription";
import AppIconRail from "@/components/shell/AppIconRail";
import { useSidebarMode } from "@/lib/sidebar";
import AppTopBar, { TopBarTab } from "@/components/shell/AppTopBar";
import "./mobile-reference.css";
import JobDetailView, { type ResumeState } from "@/components/jobs/JobDetailView";
import ProUpgradeScreen from "@/components/billing/ProUpgradeScreen";
import JobFilterBar, { JobFilterValues } from "@/components/jobs/JobFilterBar";
import { formatJobType } from "@/lib/jobs/formatJobType";
import AllFiltersDrawer from "@/components/jobs/AllFiltersDrawer";
import { matchCountryWithStrictFallback } from "@/lib/countries";
import MobileFilterSheet from "@/components/jobs/MobileFilterSheet";
import PhoneVideoFilters from "@/components/jobs/PhoneVideoFilters";
import PreferencesSheet from "@/components/jobs/PreferencesSheet";
import { activeCount as activePreferenceCount, draftFromPreferences } from "@/lib/preferences/model";
import JobCardContent from "@/components/jobs/JobCardContent";
import { applyLogoHidePolicy, isLogoHidden, welcomeRecommendedCount } from "@/lib/companies/logoDisplayPolicy";
import { phCapture } from "@/lib/analytics/posthog";
import { FAILED_LOGO_TTL_MS } from "@/components/CompanyLogo";

/** Extra network pages (one per automatic continuation) allowed per empty-feed incident under the #44 policy. */
const MAX_AUTO_HIDDEN_FETCHES = 3;
import { jobMatchesExperience } from "@/lib/jobs/leanList";
import { computeFitDiagnostics, FitDiagnosticsResult, compareByRecommendedRanking, shouldApplyRecommendedRanking, displayMatchScore, toFitInput } from "@/lib/matcher/scoring";
import { jobMatchScore } from "@/lib/matcher/displayScore";
import { detailJobForEntitlement, matchScoreSnapshot, reconcileFeedWithDetail, rememberMatchScores } from "@/lib/matcher/scoreCache";
// Rows 12/43 (default OFF): a card row replaced by a newer detail revision records the stale revision it superseded. No screen change.
const SCORE_REVISION_CHECK_ENABLED = process.env.NEXT_PUBLIC_SCORE_REVISION_CHECK_ENABLED === "true";
import type { User } from "@supabase/supabase-js";
import {
  Search,
  RotateCcw,
  Heart,
  Briefcase,
  AlertCircle,
  ArrowLeft,
} from "lucide-react";
import { toast } from "react-toastify";
import { trackFunnelEvent } from "@/lib/analytics/funnel";
import {
  EXPERIENCE_LEVEL_LABELS,
  formatExperienceLevels,
  matchesExperienceLevelFilter,
  parseExperienceLevels,
  type CanonicalExperienceLevel,
} from "@/lib/jobs/experienceLevels";
import { jobFunctionLabel } from "@/lib/jobs/jobFunctions";
import {
  DATE_POSTED_FILTER_LABELS,
  JOB_TYPE_FILTER_LABELS,
  WORK_MODEL_FILTER_LABELS,
  filterValueLabel,
  filterValuesLabel,
} from "@/lib/jobs/filterValueLabels";
import FirstJobsWelcome from "@/components/jobs/FirstJobsWelcome";
import { isRemoteOnlyWorkModel, matchesJobTypeFilter, matchesWorkModelFilter } from "@/lib/jobs/jobFilters";
import { appendPage, createNextPageLoader, FEED_PAGE_SIZE, isStalledCursor, PREFETCH_PAGES, refillTarget, type PageLoadOutcome } from "@/lib/jobs/pagination";
import { datePostedCutoff, savedFeedConstraintsEnforced } from "@/lib/preferences/feedConstraints";
import { useRequiredYearsCapability } from "@/lib/jobs/useRequiredYearsCapability";
import { INHERIT_YEARS, explicitYearsKey, normalizeExplicitYears, yearsFromUrlParam, yearsToUrlParam, type ExplicitYears } from "@/lib/jobs/requiredYears";
import { showsDegradedFeedState } from "@/lib/jobs/degradedVisibility";
import { feedPreferencesChanged, loadFeedContext } from "@/lib/jobs/feedContext";
import { arrivalAgeLabel } from "@/lib/jobs/cardAge";
import { savedControlDisplay, savedPrioritiesSummary, SAVED_CONTROL_KEYS, type SavedControlKey } from "@/lib/preferences/savedControlDisplay";
import JobsProductTour from "@/components/jobs/JobsProductTour";
import {
  consumeFirstRunMarker,
  isTourDismissed,
  markTourDismissed,
  shouldShowFirstJobsWelcome,
} from "@/lib/onboarding/firstJobsExperience";

const PaywallModal = dynamic(() => import("@/components/PaywallModal"), { ssr: false });

const GUEST_HIDDEN_JOBS_KEY = "cm_hidden_jobs_guest";

function getScopedHiddenJobsKey(userId?: string | null): string {
  if (userId && userId.trim()) {
    return `cm_hidden_jobs_${userId.trim()}`;
  }
  return GUEST_HIDDEN_JOBS_KEY;
}

type JobTab = "recommended" | "saved" | "liked" | "applied";

interface SavedFilterPreset {
  name: string;
  category?: string;
  search?: string;
  remoteOnly?: boolean;
}



function trackedAppToLiveJob(app: TrackedApplication, fullJob?: LiveJob): LiveJob {
  if (fullJob) {
    return {
      ...fullJob,
      title: app.title || fullJob.title,
      company: app.company || fullJob.company,
      location: app.location || fullJob.location,
      salary: app.salaryText || fullJob.salary,
      applyUrl: app.applyUrl || fullJob.applyUrl,
      trackerNotes: app.notes || undefined,
    };
  }
  // Missing metadata stays absent or explicitly unavailable without fabrication.
  // Private application notes are stored separately in trackerNotes, never repurposing
  // the employer job description or feeding into external AI / export flows.
  const appDate = app.appliedAt || app.createdAt || "";
  return {
    id: app.jobId || app.id,
    title: app.title || "Position Title Unavailable",
    company: app.company || "Employer not specified",
    location: app.location || "Location not specified",
    salary: app.salaryText || "Pay not disclosed",
    applyUrl: app.applyUrl || "",
    description: "Original job posting details unavailable for this tracked application.",
    trackerNotes: app.notes || undefined,
    date: appDate,
    postedAt: undefined, // Never fabricate a career-page posting date
    type: "",
    category: "",
    country: "",
    directSource: false, // Never fabricate direct-ATS feed badge
    skills: [],
    remote: false,
    remoteScope: undefined,
    remoteEligibility: undefined,
  };
}

function inferJobLevel(title: string): string {
  const t = (title || "").toLowerCase();
  if (t.includes("staff") || t.includes("principal") || t.includes("lead")) return "Staff / Lead";
  if (t.includes("senior") || t.includes("sr.")) return "Senior Level";
  if (t.includes("junior") || t.includes("entry") || t.includes("associate")) return "Entry Level";
  return "";
}

function isPostedUnder24Hours(dateStr?: string): boolean {
  if (!dateStr) return false;
  const s = dateStr.trim().toLowerCase();
  if (s === "today" || s === "just now" || s.includes("minute") || s.includes("sec")) {
    return true;
  }
  const hourMatch = s.match(/^(\d+)\s*(?:h|hour|hours)(?:\s*ago)?$/);
  if (hourMatch) {
    const h = parseInt(hourMatch[1], 10);
    return h >= 0 && h < 24;
  }
  const dayMatch = s.match(/^(\d+)\s*(?:d|day|days)(?:\s*ago)?$/);
  if (dayMatch) {
    const d = parseInt(dayMatch[1], 10);
    return d < 1;
  }
  const timestamp = Date.parse(dateStr);
  if (isNaN(timestamp)) return false;
  const diffMs = Date.now() - timestamp;
  return diffMs >= 0 && diffMs < 24 * 60 * 60 * 1000;
}

function getTagColorClass(text: string): string {
  let hash = 0;
  for (let i = 0; i < text.length; i++) {
    hash = (hash << 5) - hash + text.charCodeAt(i);
    hash |= 0;
  }
  const index = Math.abs(hash) % 4;
  const TINTS = [
    "bg-blue-50 text-[#1D4ED8] border-blue-200/70",
    "bg-emerald-50 text-emerald-800 border-emerald-200/70",
    "bg-violet-50 text-violet-800 border-violet-200/70",
    "bg-amber-50 text-amber-800 border-amber-200/70",
  ];
  return TINTS[index];
}

function formatPillLabel(text: string): string {
  const trimmed = text.trim();
  if (!trimmed) return "";
  if (trimmed.includes("-") && !trimmed.includes(" ")) {
    return trimmed
      .split("-")
      .map((w) => w.charAt(0).toUpperCase() + w.slice(1))
      .join(" ");
  }
  return trimmed.charAt(0).toUpperCase() + trimmed.slice(1);
}

function getCompanyTagPills(category?: string | null): string[] {
  if (!category || typeof category !== "string") return [];
  const pills: string[] = [];
  const seen = new Set<string>();

  const parts = category.includes("·")
    ? category.split("·")
    : category.includes(",")
    ? category.split(",")
    : [category];

  for (const part of parts) {
    const cleaned = formatPillLabel(part);
    const lower = cleaned.toLowerCase();
    if (cleaned && !seen.has(lower)) {
      seen.add(lower);
      pills.push(cleaned);
    }
  }

  return pills;
}

// Card score: the same displayMatchScore contract as the detail header and Match Insights.
/**
 * The card's gates live in jobMatchScore (src/lib/matcher/displayScore.ts), shared with the tracker badge so the two
 * surfaces cannot print different numbers for the same job. The card is the surface that may compute a local fit
 * fallback, because it holds the full row; that is the only difference, and it is the flag below.
 */
function getJobMatchScore(job: LiveJob, candidate: CandidateProfile | null, isPro: boolean, signedIn = true): number | null {
  return jobMatchScore(job, candidate, isPro, signedIn, { allowLocalFit: true });
}

function getJobDiagnostics(job: LiveJob, candidate: CandidateProfile | null): FitDiagnosticsResult | null {
  if (candidate && candidate.confirmedAt) {
    try {
      const res = computeFitDiagnostics(candidate, toFitInput(job));
      if (res && typeof res.score === "number" && !isNaN(res.score)) {
        return res;
      }
    } catch {}
  }
  return null;
}

function parseJobLocation(locationStr?: string | null): { primary: string; extraCount: number; all: string[] } {
  if (!locationStr || !locationStr.trim()) {
    return { primary: "Location unlisted", extraCount: 0, all: [] };
  }
  const raw = locationStr.trim();
  let parts: string[] = [];
  if (raw.includes(";")) {
    parts = raw.split(";").map((p) => p.trim()).filter(Boolean);
  } else if (raw.includes(" | ")) {
    parts = raw.split(" | ").map((p) => p.trim()).filter(Boolean);
  } else if (raw.includes(" / ")) {
    parts = raw.split(" / ").map((p) => p.trim()).filter(Boolean);
  } else {
    parts = [raw];
  }

  return {
    primary: parts[0] || raw,
    extraCount: Math.max(0, parts.length - 1),
    all: parts,
  };
}


/** The first laid-out job card still on screen and its viewport offset, or null when none is. */
function readScrollAnchor(): { id: string; top: number } | null {
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("[data-job-id]"))) {
    const rect = el.getBoundingClientRect();
    if (rect.height > 0 && rect.bottom > 0) return { id: el.dataset.jobId as string, top: rect.top };
  }
  return null;
}

function JobsPageInner() {
  const { isExpanded } = useSidebarMode();
  const router = useRouter();
  const shouldReduceMotion = useReducedMotion();

  // Active Tab: 'recommended' | 'liked' | 'applied' (the External tab was removed, owner 5 Dec)
  const [activeTab, setActiveTab] = useState<JobTab>("recommended");

  // In-place Selected Job for Detail View
  const [selectedJob, setSelectedJob] = useState<LiveJob | null>(null);
  const jobSelectionGateRef = useRef<LatestJobSelectionGate | null>(null);
  if (!jobSelectionGateRef.current) jobSelectionGateRef.current = new LatestJobSelectionGate();
  const pendingJobIdRef = useRef<string | null>(null);
  const scrollPositionRef = useRef<number>(0);
  const [viewHiddenJobs, setViewHiddenJobs] = useState(false);
  const [isPhone, setIsPhone] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639px)");
    const update = () => setIsPhone(mq.matches);
    update();
    mq.addEventListener?.("change", update);
    return () => mq.removeEventListener?.("change", update);
  }, []);
  const effectiveViewHiddenJobs = viewHiddenJobs && !isPhone;

  // Search & Filter state
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("");
  const [remoteOnly, setRemoteOnly] = useState(false);
  const [selectedLocation, setSelectedLocation] = useState("");
  const [selectedLevel, setSelectedLevel] = useState("");
  const [selectedJobType, setSelectedJobType] = useState("");
  const [selectedDatePosted, setSelectedDatePosted] = useState("");
  const [selectedCountryCode, setSelectedCountryCode] = useState("");
  const [selectedExperience, setSelectedExperience] = useState("");
  const [selectedWorkModel, setSelectedWorkModel] = useState("");
  const [selectedIndustry, setSelectedIndustry] = useState("");
  const [selectedSalaryMin, setSelectedSalaryMin] = useState("");
  const [selectedSourceType, setSelectedSourceType] = useState("");
  const [selectedCompany, setSelectedCompany] = useState("");
  const [selectedExcludedTitles, setSelectedExcludedTitles] = useState<string[]>([]);
  // Explicit required-years range from the All Filters drawer (null = no explicit choice; saved range then applies).
  const [selectedYears, setSelectedYears] = useState<ExplicitYears>(INHERIT_YEARS);
  // Shared readiness (server probe + this bundle's gate) with bounded freshness; unknown or failed = not ready.
  // Commit epoch for async years Apply: any newer Apply/Clear/URL restore/tab change/unmount invalidates a pending commit.
  const yearsEpoch = useRef(0);
  const activeTabRef = useRef<JobTab>("recommended");
  const { ready: yearsFilterReady, checking: yearsChecking, refresh: refreshYearsCapability } = useRequiredYearsCapability();
  // The years choice is applied only on the Recommended feed (saved/applied tabs have no numeric years predicate)
  // and only when the server says it can. Otherwise nothing is sent, nothing counts as active, the URL drops it.
  activeTabRef.current = activeTab;
  useEffect(() => { yearsEpoch.current++; }, [activeTab]);
  useEffect(() => () => { yearsEpoch.current++; }, []);
  // Same-session auth/account change (no remount): invalidate any pending years commit synchronously, drop the
  // session years choice (it belongs to the previous identity), and supersede + redo the capability check.
  useEffect(() => {
    const onAuth = () => {
      yearsEpoch.current++;
      setSelectedYears(INHERIT_YEARS);
      void refreshYearsCapability();
    };
    window.addEventListener("careermonke_auth_updated", onAuth);
    return () => window.removeEventListener("careermonke_auth_updated", onAuth);
  }, [refreshYearsCapability]);
  const effectiveYears: ExplicitYears = activeTab === "recommended" && yearsFilterReady === true ? selectedYears : INHERIT_YEARS;
  const effectiveYearsKey = explicitYearsKey(effectiveYears);
  const [selectedIncludedCompanies, setSelectedIncludedCompanies] = useState<string[]>([]);
  const [selectedExcludedCompanies, setSelectedExcludedCompanies] = useState<string[]>([]);
  const [allFiltersDrawerOpen, setAllFiltersDrawerOpen] = useState(false);
  const allFiltersTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [sortBy, setSortBy] = useState<"match" | "newest">("match");
  const [mobileFiltersOpen, setMobileFiltersOpen] = useState(false);
  const [preferencesOpen, setPreferencesOpen] = useState(false);
  // Saved-preference values the user has cleared or replaced on the controls this visit.
  const [dismissedSaved, setDismissedSaved] = useState<SavedControlKey[]>([]);
  const preferencesTriggerRef = useRef<HTMLButtonElement | null>(null);
  const [_openDropdown, setOpenDropdown] = useState<string | null>(null);

  // Debounced search for server-side execution (300ms)
  useEffect(() => {
    const handler = setTimeout(() => {
      // Mark the filter/render pass as non-urgent so typing stays responsive
      // while the job list re-renders (concurrent feature).
      startTransition(() => {
        setDebouncedSearch(search);
      });
    }, 300);
    return () => clearTimeout(handler);
  }, [search]);

  // User state
  const [user, setUser] = useState<User | null>(null);
  // A different signed-in identity invalidates any pending years commit (the capability refresh is not tied to the account).
  useEffect(() => { yearsEpoch.current++; }, [user?.id]);

  // Hidden jobs list persisted in localStorage
  const [hiddenJobIds, setHiddenJobIds] = useState<string[]>([]);

  useEffect(() => {
    try {
      const storageKey = getScopedHiddenJobsKey(user?.id);
      const stored = localStorage.getItem(storageKey);
      if (stored) {
        const parsed = JSON.parse(stored);
        if (Array.isArray(parsed)) {
          setHiddenJobIds(parsed);
          return;
        }
      }
      setHiddenJobIds([]);
    } catch {
      setHiddenJobIds([]);
    }
  }, [user?.id]);

  const [isPro, setIsPro] = useState(false);
  const [isProDefinitive, setIsProDefinitive] = useState(false);
  const [accessContextReady, setAccessContextReady] = useState(false);
  const [candidate, setCandidate] = useState<CandidateProfile | null>(null);
  // Where the viewer's resume stands, so the detail shows an honest state instead of a score (candidate stays null unless confirmed).
  const [resumeState, setResumeState] = useState<ResumeState>("loading");
  const [preferences, setPreferences] = useState<UserPreferences | null>(null);
  // Suggested Searches (owner, 9 Dec): live, per-user suggestions from /api/jobs/suggested-searches.
  // null = not loaded or unavailable: the sidebar section is then simply not rendered (fail-open,
  // never a stale hardcoded list).
  const [suggestedSearches, setSuggestedSearches] = useState<SavedFilterPreset[] | null>(null);
  const [trackedApplications, setTrackedApplications] = useState<TrackedApplication[]>([]);
  const [resolvedJobsMap, setResolvedJobsMap] = useState<Record<string, LiveJob>>({});
  const [savedJobIds, setSavedJobIds] = useState<string[]>([]);
  const [_appliedJobIds, setAppliedJobIds] = useState<string[]>([]);
  const [appliedCount, setAppliedCount] = useState<number>(0);
  const [updatingAppliedJobId, setUpdatingAppliedJobId] = useState<string | null>(null);
  const inFlightAppliedRef = useRef<Set<string>>(new Set());
  const inFlightSaveRef = useRef<Set<string>>(new Set());
  const filtersTriggerRef = useRef<HTMLButtonElement | null>(null);
  const filterDialogRef = useRef<HTMLDivElement | null>(null);
  const hasInitializedFromUrl = useRef(false);
  const [isPaywallOpen, setIsPaywallOpen] = useState(false);
  const [jobTapUpgradeOpen, setJobTapUpgradeOpen] = useState(false);
  const [isRetryingUnlock, setIsRetryingUnlock] = useState(false);
  const [page, setPage] = useState(1);
  const [hasNextPage, setHasNextPage] = useState<boolean>(false);

  // Live Supabase Jobs Data
  const [liveJobs, setLiveJobs] = useState<LiveJob[]>([]);
  // Authoritative rows for growth checks. The look-ahead chain runs several requests from the
  // closure of the render that started it, so reading the liveJobs state there would compare a new
  // page against stale rows and report growth for an all-duplicate page. This ref is updated
  // synchronously wherever a page is applied.
  const liveJobsRef = useRef<LiveJob[]>([]);
  useEffect(() => {
    liveJobsRef.current = liveJobs;
  }, [liveJobs]);
  // null = unknown (a degraded answer reported no total). Never a row count in place of it.
  const [totalCount, setTotalCount] = useState<number | null>(0);
  const [totalCountScope, setTotalCountScope] = useState<"matched" | "unfiltered_estimate">("matched");
  const [appliedEligibility, setAppliedEligibility] = useState<{ countries: string[]; filteredOut: number } | null>(null);
  const [loadingJobs, setLoadingJobs] = useState<boolean>(true);
  const [isDegraded, setIsDegraded] = useState<boolean>(false);
  const [retryNonce, setRetryNonce] = useState<number>(0);

  // First-run welcome + guided tour: desktop (>=1024px) only; mobile/tablet Jobs is unchanged.
  const [isDesktop, setIsDesktop] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(min-width: 1024px)");
    const update = () => setIsDesktop(mq.matches);
    update();
    mq.addEventListener?.("change", update);
    return () => mq.removeEventListener?.("change", update);
  }, []);
  const [welcomeOpen, setWelcomeOpen] = useState(false);
  const [tourActive, setTourActive] = useState(false);
  const welcomeTriggeredRef = useRef(false);

  useEffect(() => {
    // Once per mount; only after the verified user's recommended feed has loaded (not degraded).
    if (welcomeTriggeredRef.current || !isDesktop || loadingJobs || isDegraded || !user?.id) return;
    if (
      shouldShowFirstJobsWelcome({
        userId: user.id,
        isVerifiedUser: true,
        isRecommendedTab: activeTab === "recommended",
      })
    ) {
      welcomeTriggeredRef.current = true;
      setWelcomeOpen(true);
    }
  }, [isDesktop, loadingJobs, isDegraded, user, activeTab]);

  const finishWelcome = (levels: CanonicalExperienceLevel[] | null) => {
    if (user?.id) consumeFirstRunMarker(user.id);
    // Confirm applies the OR Level filter to the current feed/URL only (not an account preference).
    if (levels) {
      setSelectedLevel(formatExperienceLevels(levels));
      setPage(1);
    }
    setWelcomeOpen(false);
    if (user?.id && !isTourDismissed(user.id)) setTourActive(true);
  };

  const endTour = () => {
    if (user?.id) markTourDismissed(user.id);
    setTourActive(false);
  };
  const [apiSimilarJobs, setApiSimilarJobs] = useState<LiveJob[]>([]);
  const [detailLoading, setDetailLoading] = useState<boolean>(false);
  const [detailStatus, setDetailStatus] = useState<"not-found" | "expired" | null>(null);
  const lastQueryKeyRef = useRef<string>("");

  // Static export safe: Read URL query parameters client-side via window.location.search
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const qSearch = params.get("search") || params.get("q") || "";
    const qCategory = params.get("category") || params.get("categories") || "";
    const qRemote = params.get("remote") === "true";
    const qLocation = params.get("location") || "";
    const qLevel = params.get("level") || "";
    const qType = params.get("type") || params.get("jobType") || "";
    const qDate = params.get("datePosted") || params.get("date") || "";
    const qExp = params.get("experience") || params.get("exp") || "";
    const qWorkModel = params.get("workModel") || "";
    const qIndustry = params.get("industry") || "";
    const qCountry = params.get("country") || params.get("countryCode") || params.get("country_code") || "";
    const qSalaryMin = params.get("salaryMin") || params.get("salary") || "";
    const qSourceType = params.get("sourceType") || params.get("source") || "";
    const qCompany = params.get("company") || "";
    const qYears = yearsFromUrlParam(params.get("years"));
    const qHidden = params.get("hidden") === "true";
    const qTab = params.get("tab");
    const qSort = params.get("sort") || params.get("sortBy");
    const qId = params.get("id") || params.get("jobId");

    if (qYears.mode !== "inherit") setSelectedYears(qYears);
    if (qSearch) setSearch(qSearch);
    if (qCategory) setSelectedCategory(qCategory);
    // A stale remote=true next to Remote + Hybrid/Onsite (written by the old handlers) is not a Remote-only link.
    if (qRemote && (!qWorkModel || isRemoteOnlyWorkModel(qWorkModel))) setRemoteOnly(true);
    if (qLocation) setSelectedLocation(qLocation);
    if (qLevel) setSelectedLevel(qLevel);
    if (qType) setSelectedJobType(qType);
    if (qDate) setSelectedDatePosted(qDate);
    if (qExp) setSelectedExperience(qExp);
    if (qWorkModel) setSelectedWorkModel(qWorkModel);
    if (qIndustry) setSelectedIndustry(qIndustry);
    if (qSalaryMin) setSelectedSalaryMin(qSalaryMin);
    if (qCountry) setSelectedCountryCode(qCountry);
    if (qSourceType) setSelectedSourceType(qSourceType);
    if (qCompany) setSelectedCompany(qCompany);
    if (qHidden) setViewHiddenJobs(true);
    if (qSort === "match" || qSort === "newest") setSortBy(qSort);

    if (qTab === "liked" || qTab === "saved") {
      setActiveTab("saved");
    } else if (qTab === "applied") {
      setActiveTab("applied");
    } else if (qTab === "recommended" || qTab === "foryou" || qTab === "all") {
      setActiveTab("recommended");
    }

    if (qId) {
      pendingJobIdRef.current = qId;
      setDetailLoading(true);
      setDetailStatus(null);
      getLiveJobById(qId, isPro)
        .then((job) => {
          pendingJobIdRef.current = null;
          setDetailLoading(false);
          if (job) {
            if (job.isExpired || job.status === "expired" || job.status === "closed") {
              setDetailStatus("expired");
            }
            setSelectedJob(job);
          } else {
            setDetailStatus("not-found");
          }
        })
        .catch(() => {
          pendingJobIdRef.current = null;
          setDetailLoading(false);
          setDetailStatus("not-found");
        });
    }

    hasInitializedFromUrl.current = true;
  }, [isPro]);

  // Synchronize state changes back to URL query parameters
  useEffect(() => {
    if (!hasInitializedFromUrl.current) return;
    if (typeof window === "undefined") return;

    const current = new URLSearchParams(window.location.search);
    const syncParam = (key: string, val: string | null | undefined) => {
      if (val && String(val).trim()) {
        current.set(key, String(val).trim());
      } else {
        current.delete(key);
      }
    };

    syncParam("tab", activeTab === "recommended" ? null : activeTab);
    syncParam("search", debouncedSearch);
    syncParam("category", selectedCategory);
    syncParam("location", selectedLocation);
    syncParam("level", selectedLevel);
    syncParam("type", selectedJobType);
    syncParam("datePosted", selectedDatePosted);
    syncParam("experience", selectedExperience);
    syncParam("remote", remoteOnly ? "true" : null);
    syncParam("workModel", selectedWorkModel);
    syncParam("industry", selectedIndustry);
    syncParam("salaryMin", selectedSalaryMin);
    syncParam("sourceType", selectedSourceType);
    syncParam("company", selectedCompany);
    // While readiness is unknown the URL years param is left as is; once known-unavailable it is dropped.
    if (yearsFilterReady !== null) syncParam("years", yearsToUrlParam(effectiveYears));
    syncParam("country", selectedCountryCode);
    syncParam("hidden", viewHiddenJobs ? "true" : null);
    syncParam("sort", sortBy === "newest" ? "newest" : null);
    syncParam("id", selectedJob?.id || pendingJobIdRef.current || null);

    // Clean up legacy aliases
    current.delete("liked");
    current.delete("jobId");
    current.delete("sortBy");
    current.delete("q");

    const qs = current.toString();
    const newUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    const currentUrl = `${window.location.pathname}${window.location.search}`;
    if (newUrl !== currentUrl) {
      router.replace(newUrl, { scroll: false });
    }
  }, [
    activeTab,
    debouncedSearch,
    selectedCategory,
    selectedLocation,
    selectedLevel,
    selectedJobType,
    selectedDatePosted,
    selectedExperience,
    remoteOnly,
    viewHiddenJobs,
    effectiveViewHiddenJobs,
    sortBy,
    selectedWorkModel,
    selectedIndustry,
    selectedSalaryMin,
    selectedSourceType,
    selectedCompany,
    effectiveYearsKey,
    yearsFilterReady,
    selectedCountryCode,
    selectedJob,
    router,
  ]);

  // Focus trap, keyboard escape, inert background, and scroll locking for mobile filter sheet
  useEffect(() => {
    if (!mobileFiltersOpen) return;

    const dialog = filterDialogRef.current;
    if (!dialog) return;

    const focusable = dialog.querySelectorAll<HTMLElement>(
      'button, [href], input, select, textarea, [tabindex]:not([tabindex="-1"])'
    );
    const first = focusable[0];
    const last = focusable[focusable.length - 1];
    first?.focus();

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        e.preventDefault();
        setMobileFiltersOpen(false);
        filtersTriggerRef.current?.focus();
        return;
      }
      if (e.key === "Tab") {
        if (e.shiftKey) {
          if (document.activeElement === first) {
            e.preventDefault();
            last?.focus();
          }
        } else {
          if (document.activeElement === last) {
            e.preventDefault();
            first?.focus();
          }
        }
      }
    };

    dialog.addEventListener("keydown", handleKeyDown);
    const mainEl = document.getElementById("main-content");
    mainEl?.setAttribute("aria-hidden", "true");
    const origOverflow = document.body.style.overflow;
    document.body.style.overflow = "hidden";

    return () => {
      dialog.removeEventListener("keydown", handleKeyDown);
      mainEl?.removeAttribute("aria-hidden");
      document.body.style.overflow = origOverflow;
    };
  }, [mobileFiltersOpen]);


  // Synchronize browser back/forward buttons with all filters, tab, and in-place detail view
  useEffect(() => {
    if (typeof window === "undefined") return;

    const handlePopState = (e: PopStateEvent) => {
      const params = new URLSearchParams(window.location.search);
      const qSearch = params.get("search") || params.get("q") || "";
      const qCategory = params.get("category") || params.get("categories") || "";
      const qRemote = params.get("remote") === "true";
      const qLocation = params.get("location") || "";
      const qLevel = params.get("level") || "";
      const qType = params.get("type") || params.get("jobType") || "";
      const qDate = params.get("datePosted") || params.get("date") || "";
      const qExp = params.get("experience") || params.get("exp") || "";
      const qCountry = params.get("country") || params.get("countryCode") || params.get("country_code") || "";
      const qWorkModel = params.get("workModel") || "";
      const qIndustry = params.get("industry") || "";
      const qSalaryMin = params.get("salaryMin") || params.get("salary") || "";
      const qSourceType = params.get("sourceType") || params.get("source") || "";
      const qCompany = params.get("company") || "";
      const qHidden = params.get("hidden") === "true";
      const qTab = params.get("tab");
      const qSort = params.get("sort") || params.get("sortBy");
      const qId = params.get("id") || params.get("jobId");

      // Every history step starts a new selection: a detail still loading for an earlier step must not land on this one.
      const popToken = jobSelectionGateRef.current!.begin();
      const popStillCurrent = () => jobSelectionGateRef.current!.isCurrent(popToken)
        && (new URLSearchParams(window.location.search).get("id") || new URLSearchParams(window.location.search).get("jobId")) === qId;

      yearsEpoch.current++;
      setSelectedYears(yearsFromUrlParam(params.get("years")));
      setSearch(qSearch);
      setSelectedCategory(qCategory);
      setRemoteOnly(qRemote && (!qWorkModel || isRemoteOnlyWorkModel(qWorkModel)));
      setSelectedLocation(qLocation);
      setSelectedLevel(qLevel);
      setSelectedJobType(qType);
      setSelectedDatePosted(qDate);
      setSelectedExperience(qExp);
      setSelectedCountryCode(qCountry);
      setSelectedWorkModel(qWorkModel);
      setSelectedIndustry(qIndustry);
      setSelectedSalaryMin(qSalaryMin);
      setSelectedSourceType(qSourceType);
      setSelectedCompany(qCompany);
      setViewHiddenJobs(qHidden);
      setSortBy(qSort === "newest" ? "newest" : "match");

      if (qTab === "liked" || qTab === "saved") {
        setActiveTab("saved");
      } else if (qTab === "applied") {
        setActiveTab("applied");
      } else {
        setActiveTab("recommended");
      }

      if (qId) {
        pendingJobIdRef.current = qId;
        // A lean list row is not a detail: Back/Forward onto it loads the full record like a row that is not on the page.
        const found = liveJobs.find((j) => j.id === qId && !j.lean);
        if (found) {
          pendingJobIdRef.current = null;
          setDetailLoading(false);
          setDetailStatus(found.isExpired ? "expired" : null);
          setSelectedJob(found);
        } else {
          setDetailLoading(true);
          setDetailStatus(null);
          getLiveJobById(qId, isPro)
            .then((job) => {
              if (!popStillCurrent()) return;
              pendingJobIdRef.current = null;
              setDetailLoading(false);
              if (job) {
                if (job.isExpired || job.status === "expired" || job.status === "closed") {
                  setDetailStatus("expired");
                }
                setSelectedJob(job);
              } else {
                setDetailStatus("not-found");
              }
            })
            .catch(() => {
              if (!popStillCurrent()) return;
              pendingJobIdRef.current = null;
              setDetailLoading(false);
              setDetailStatus("not-found");
            });
        }
      } else {
        pendingJobIdRef.current = null;
        setSelectedJob(null);
        setDetailLoading(false);
        setDetailStatus(null);
        const targetScroll = e.state?.scrollPos ?? scrollPositionRef.current ?? 0;
        requestAnimationFrame(() => {
          window.scrollTo(0, targetScroll);
        });
      }
    };

    window.addEventListener("popstate", handlePopState);
    return () => window.removeEventListener("popstate", handlePopState);
  }, [liveJobs, isPro]);

  // Leaving the page cancels any selection still loading, so a late detail never lands on an unmounted page.
  useEffect(() => {
    const gate = jobSelectionGateRef.current!;
    return () => gate.cancel();
  }, []);

  useEffect(() => {
    let cancelled = false;

    // True once any context load (mount or auth-listener recovery) found a signed-in user.
    let hasUser = false;
    let contextLoading = false;
    // Set when a recovery request arrived mid-load; honoured once after the load settles.
    let contextRerunRequested = false;

    async function loadInitialContext() {
      if (contextLoading) {
        // The mount load can still end with u=null (the 5s auth timeout this recovery
        // exists for), so a session event arriving mid-load must not be dropped.
        contextRerunRequested = true;
        return;
      }
      contextLoading = true;
      try {
        // One deadline around the whole account context (lib/jobs/feedContext). Each read inside it is
        // individually bounded, but their sum was not: the subscription read alone can take 10s, and while the
        // gate waited the feed effect issued no request at all, so the page showed skeletons with nothing in
        // flight. On the deadline the load resolves ready with whatever had arrived, and the feed goes out.
        const { context, timedOut, lateApplications, latePreferences } = await loadFeedContext({
          getAuthUser,
          getProAccessStatus,
          getCandidateProfile,
          getTrackedApplications,
          getUserPreferencesWithDeadline,
        });
        if (cancelled) return;
        const u = context.user;
        hasUser = Boolean(u);

        const applyTracked = (list: TrackedApplication[]) => {
          setTrackedApplications(list);
          setSavedJobIds(list.filter((a) => a.stage === "saved").map((a) => a.jobId || "").filter(Boolean));
          const appliedIds = list.filter((a) => a.stage === "applied").map((a) => a.jobId || "").filter(Boolean);
          setAppliedJobIds(appliedIds);
          setAppliedCount(appliedIds.length);
        };

        setUser(u);
        setIsPro(context.isPro);
        setIsProDefinitive(context.isProDefinitive);
        setAccessContextReady(true);
        setCandidate(context.candidate);
        setResumeState(context.resumeState);
        applyTracked(context.applications);
        if (u && context.preferences) setPreferences(context.preferences);
        if (timedOut) {
          // The tracker read missed the deadline. Its rows land here when they arrive instead of being lost;
          // tracker state is not part of the feed query key, so this cannot fire a second page-1 request.
          void lateApplications.then((apps) => {
            if (cancelled || !apps) return;
            applyTracked(apps);
          });
          // Preferences that missed the deadline: apply them only when they differ from what this feed already
          // used. A differing value costs one more page-1 request, and that is the right trade - the feed is
          // otherwise showing jobs that are not the user's search. An identical value changes no key and fires
          // nothing, so the common case stays a single request.
          void latePreferences.then((prefs) => {
            if (cancelled || !prefs) return;
            if (feedPreferencesChanged(context.preferences, prefs)) setPreferences(prefs);
          });
        }
      } catch (err) {
        console.warn("Failed to load initial context on jobs page:", err);
        if (!cancelled) setResumeState("none");
        // The feed gate waits on accessContextReady: a partial context failure must never
        // strand the feed on skeletons, so the context counts as settled even here.
        if (!cancelled) setAccessContextReady(true);
      } finally {
        contextLoading = false;
        if (contextRerunRequested) {
          contextRerunRequested = false;
          if (!cancelled && !hasUser) loadInitialContext();
        }
      }
    }

    loadInitialContext();

    // Cold-boot recovery: on a hard navigation the mount read above can settle before the client
    // finishes restoring the session from cookies (refresh contention, slow network, or the 5s
    // auth timeout). Re-run the load once a session appears so a signed-in user never stays on
    // the guest render until a client-side remount.
    const { data: authListener } = createClient().auth.onAuthStateChange((event: string, session: any) => {
      if (cancelled || event === "SIGNED_OUT") return;
      if (!session?.user || hasUser) return;
      loadInitialContext();
    });

    const handleSubUpdate = () => {
      getProAccessStatus().then((res) => {
        setIsPro(res.isPro);
        setIsProDefinitive(Boolean(res.isDefinitive));
      });
    };

    const handlePreferencesUpdate = () => {
      getAuthUser().then(async (currentUser) => {
        if (!currentUser) return;
        const nextPreferences = await getUserPreferences(currentUser.id);
        if (!cancelled) setPreferences(nextPreferences);
      }).catch((error) => console.warn("Failed to refresh job preferences:", error));
    };

    const handleProfileUpdate = () => {
      handlePreferencesUpdate();
      getCandidateProfile().then((cp) => {
        if (cp && cp.confirmedAt) {
          setCandidate(cp);
        } else {
          setCandidate(null);
        }
        setResumeState(cp?.confirmedAt ? "confirmed" : cp ? "unconfirmed" : "none");
      });
    };

    const handleTrackerUpdate = () => {
      getTrackedApplications(user?.id).then((apps) => {
        if (!cancelled) {
          setTrackedApplications(apps);
          const savedApps = apps.filter((a) => a.stage === "saved");
          setSavedJobIds(savedApps.map((a) => a.jobId || "").filter(Boolean));
          const appliedApps = apps.filter((a) => a.stage === "applied");
          setAppliedJobIds(appliedApps.map((a) => a.jobId || "").filter(Boolean));
          setAppliedCount(appliedApps.length);
        }
      });
    };

    window.addEventListener("careermonke_pro_updated", handleSubUpdate);
    window.addEventListener("careermonke_auth_updated", handleSubUpdate);
    window.addEventListener("careermonke_profile_updated", handleProfileUpdate);
    window.addEventListener("careermonke_preferences_updated", handlePreferencesUpdate);
    window.addEventListener("careermonke_tracker_updated", handleTrackerUpdate);
    return () => {
      cancelled = true;
      authListener.subscription.unsubscribe();
      window.removeEventListener("careermonke_pro_updated", handleSubUpdate);
      window.removeEventListener("careermonke_auth_updated", handleSubUpdate);
      window.removeEventListener("careermonke_profile_updated", handleProfileUpdate);
      window.removeEventListener("careermonke_preferences_updated", handlePreferencesUpdate);
      window.removeEventListener("careermonke_tracker_updated", handleTrackerUpdate);
    };
    // Mount-once bootstrap + event subscriptions. user?.id is read inside the
    // tracker handler via closure; re-running on its change would duplicate
    // the initial load. Intentional empty deps.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const hasConfirmedResume = Boolean(candidate && candidate.confirmedAt);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState(false);
  const [autoLoadPaused, setAutoLoadPaused] = useState(false);
  // One next-page request at a time; reset (abort + stale) when the list query (filters/tab/search/sort) changes.
  const pageLoaderRef = useRef(createNextPageLoader<GetJobsResult>());
  const loadedPageRef = useRef(1);
  const cursorRef = useRef<string | null>(null);
  // Keyset anchor for the feed tail (the cards served past the matched pool): page N+1 continues where N
  // stopped instead of re-reading the newest rows. Cleared with the cursor whenever the query changes.
  const tailCursorRef = useRef<string | null>(null);
  const hasNextPageRef = useRef(false);
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  const autoLoadArmedRef = useRef(true);
  // Bounded look-ahead (see refillTarget): the rendered page the reader has read into, the
  // last page the current request chain aims for, and ONE coalesced refill asked for while that
  // chain runs. chainGenRef ends a chain between requests on query reset or unmount.
  const reachedPageRef = useRef(1);
  const refillTargetRef = useRef(1);
  const pendingRefillRef = useRef(false);
  const chainGenRef = useRef(0);
  // Cursors this query has consumed, to detect a server that repeats one instead of advancing.
  const seenCursorsRef = useRef<Set<string>>(new Set());
  // Reader progress: distinct cards that have actually been on screen for this query. Client re-ranking
  // can insert later pages above earlier cards, so page boundaries in the displayed list are not progress.
  const seenJobIdsRef = useRef<Set<string>>(new Set());
  // The card the reader is looking at when a background page is applied, held in place after render.
  const scrollAnchorRef = useRef<{ id: string; top: number } | null>(null);
  // True once the reader has moved the page themselves (wheel, touch, keys, scrollbar drag, jump) since the
  // last background append. Our own anchor correction is excluded, so re-ranked appends never count as reading.
  const readerScrolledRef = useRef(false);
  const programmaticScrollRef = useRef(false);
  const programmaticRafOuterRef = useRef(0);
  const programmaticRafInnerRef = useRef(0);
  useEffect(() => () => {
    cancelAnimationFrame(programmaticRafOuterRef.current);
    cancelAnimationFrame(programmaticRafInnerRef.current);
  }, []);
  // Page 1 of the current query; aborted when the query changes or the page unmounts.
  const firstPageAbortRef = useRef<AbortController | null>(null);
  useEffect(() => () => {
    chainGenRef.current++;
    pendingRefillRef.current = false;
    firstPageAbortRef.current?.abort();
    pageLoaderRef.current.reset();
    // A remount (React StrictMode in dev) must request page 1 again rather than keep the aborted one.
    lastQueryKeyRef.current = "";
  }, []);

  // Scroll offset to return to after a Back restore (row 69); applied once the restored rows are on screen.
  const restoreScrollYRef = useRef<number | null>(null);
  useEffect(() => {
    const y = restoreScrollYRef.current;
    if (y === null || liveJobs.length === 0) return;
    restoreScrollYRef.current = null;
    const id = requestAnimationFrame(() => window.scrollTo(0, y));
    return () => cancelAnimationFrame(id);
  }, [liveJobs]);

  // Fetch live active jobs from Supabase whenever search, category, filters, sorting, or profile updates
  useEffect(() => {
    // Wait for the initial auth/account context before the first page-1 request. Firing as a
    // guest while the cookie session is still restoring dooms that request (owner report 6 Dec:
    // it aborts at ~1.6s and a second, personalized request does the real work, doubling feed
    // load). The skeleton stays up until the context settles; the stall guard bounds slow loads.
    if (!accessContextReady) {
      setLoadingJobs(true);
      return;
    }
    // Owner P0 9 Dec: the feed used to wait here while the billing answer was unknown, so a signed-in
    // user whose subscription read failed never had a request issued at all and the stall guard turned
    // that into the error card. The server decides masking from the subscription and the bearer token,
    // so the feed does not need the client's billing answer in order to be issued.

    const isRecommended = activeTab === "recommended";
    const effectiveSortBy = sortBy;
    const effectiveCandidate = (isRecommended || sortBy === "match") ? candidate : null;
    const effectivePreferences = (isRecommended || sortBy === "match") ? preferences : null;

    // The Applied, Saved and Liked tabs list what the user already stored (trackedApplications, loaded with the
    // account context above) and resolve card details per id in the effect below. None of them runs the feed
    // pipeline (the 1000-row jobs_public pool plus the pro call), which is what made them take 12-22 s.
    // Nothing in the feed query applies to a stored list, so no page-1 request is issued; the sentinel key makes
    // a return to a feed tab fetch fresh instead of trusting a feed that was aborted here.
    if (activeTab === "applied" || activeTab === "saved" || activeTab === "liked") {
      lastQueryKeyRef.current = `tab:${activeTab}`;
      pageLoaderRef.current.reset();
      firstPageAbortRef.current?.abort();
      chainGenRef.current++;
      pendingRefillRef.current = false;
      hasNextPageRef.current = false;
      setHasNextPage(false);
      setLoadingMore(false);
      setLoadMoreError(false);
      setAppliedEligibility(null);
      setLoadingJobs(false);
      return;
    }

    const queryKey = JSON.stringify({
      retryNonce,
      tab: activeTab,
      category: selectedCategory,
      search: debouncedSearch.trim(),
      remoteOnly,
      location: selectedLocation,
      level: selectedLevel,
      jobType: selectedJobType,
      countryCode: selectedCountryCode,
      workModel: selectedWorkModel,
      datePosted: selectedDatePosted,
      experience: selectedExperience,
      salaryMin: selectedSalaryMin,
      // The number carries the currency it was entered in, so the server does not read an INR target as USD.
      salaryCurrency: preferences?.salaryCurrency ?? null,
      sourceType: selectedSourceType,
      company: selectedCompany,
      excludedTitles: selectedExcludedTitles,
      includedCompanies: selectedIncludedCompanies,
      excludedCompanies: selectedExcludedCompanies,
      requiredYears: effectiveYears,
      isPro,
      sortBy: effectiveSortBy,
      candidateUpdated: effectiveCandidate?.updatedAt || null,
      preferencesUpdated: effectivePreferences?.updatedAt || null,
    });

    if (queryKey === lastQueryKeyRef.current) {
      return;
    }
    lastQueryKeyRef.current = queryKey;

    // Row 69: Back from a card tap returns to the saved list and scroll offset instead of reloading page 1.
    const restored = readFeedSnapshot(queryKey);
    if (restored) {
      chainGenRef.current++;
      pendingRefillRef.current = false;
      autoLoadArmedRef.current = false;
      reachedPageRef.current = restored.loadedPage;
      loadedPageRef.current = restored.loadedPage;
      refillTargetRef.current = restored.loadedPage;
      hasNextPageRef.current = restored.hasNextPage;
      cursorRef.current = null;
      tailCursorRef.current = null;
      seenCursorsRef.current = new Set();
      seenJobIdsRef.current = new Set();
      scrollAnchorRef.current = null;
      liveJobsRef.current = restored.rows;
      restoreScrollYRef.current = restored.scrollY;
      setLoadMoreError(false);
      setAutoLoadPaused(false);
      setLoadingMore(false);
      setPage(restored.loadedPage);
      setLiveJobs(restored.rows);
      setTotalCount(restored.totalCount);
      setTotalCountScope(restored.totalCountScope);
      setHasNextPage(restored.hasNextPage);
      setLoadingJobs(false);
      return;
    }

    pageLoaderRef.current.reset();
    firstPageAbortRef.current?.abort();
    const firstPage = new AbortController();
    firstPageAbortRef.current = firstPage;
    chainGenRef.current++;
    // The warm-up supplies the first pages; the tail sentinel waits for a real downward gesture.
    autoLoadArmedRef.current = false;
    pendingRefillRef.current = false;
    reachedPageRef.current = 1;
    refillTargetRef.current = 1;
    seenCursorsRef.current = new Set();
    seenJobIdsRef.current = new Set();
    scrollAnchorRef.current = null;
    setLoadingMore(false);
    setLoadMoreError(false);
    setAutoLoadPaused(false);
    setLoadingJobs(true);
    setPage(1);
    loadedPageRef.current = 1;
    cursorRef.current = null;
    tailCursorRef.current = null;
    hasNextPageRef.current = false;

    getLiveJobs({
      page: 1,
      pageSize: FEED_PAGE_SIZE,
      category: selectedCategory,
      search: debouncedSearch,
      remoteOnly,
      location: selectedLocation,
      level: selectedLevel,
      jobType: selectedJobType,
      countryCode: selectedCountryCode,
      workModel: selectedWorkModel,
      datePosted: selectedDatePosted,
      experience: selectedExperience,
      salaryMin: selectedSalaryMin,
      // The number carries the currency it was entered in, so the server does not read an INR target as USD.
      salaryCurrency: preferences?.salaryCurrency ?? null,
      sourceType: selectedSourceType,
      company: selectedCompany,
      excludedTitles: selectedExcludedTitles,
      includedCompanies: selectedIncludedCompanies,
      excludedCompanies: selectedExcludedCompanies,
      requiredYears: effectiveYears,
      isPro,
      sortBy: effectiveSortBy,
      candidate: effectiveCandidate,
      preferences: effectivePreferences,
      signal: firstPage.signal,
    })
      .then((res) => {
        if (queryKey === lastQueryKeyRef.current && !firstPage.signal.aborted) {
          liveJobsRef.current = res.jobs;
          resetUnresolvedLogos(); // new query/source: logo failures from the previous list do not carry over
          setLiveJobs(res.jobs);
          setTotalCount(res.totalCount);
          setTotalCountScope(res.totalCountScope ?? "matched");
          setHasNextPage(Boolean(res.hasNextPage));
          cursorRef.current = res.nextCursor ?? null;
          tailCursorRef.current = res.tailCursor ?? null;
          if (res.nextCursor) seenCursorsRef.current.add(res.nextCursor);
          hasNextPageRef.current = Boolean(res.hasNextPage);
          // The server's own isPro is authoritative for what it sent us. While the client's billing answer
          // is still unknown, adopt it for rendering so a Pro user is not drawn as Free (and a Free user is
          // never drawn as Pro, since the server masks their rows anyway). A definitive answer is never
          // overridden here.
          if (!isProDefinitive && typeof res.isPro === "boolean") setIsPro(res.isPro);
          setIsDegraded(Boolean(res.isDegraded || res.error === "degraded"));
          setAppliedEligibility(res.appliedEligibility || null);
          setLoadingJobs(false);
          // Page 1 is on screen; warm pages 2-3 in the background, one request after another.
          if (isRecommended && res.hasNextPage && !res.isDegraded && !res.error) {
            refillTargetRef.current = PREFETCH_PAGES;
            void loadAhead();
          }
        }
      })
      .catch((err) => {
        console.warn("Failed to fetch live jobs:", err);
        if (queryKey !== lastQueryKeyRef.current || firstPage.signal.aborted) return;
        // Owner P0 (6 Dec): a failed personalized call must not blank the feed behind the error state
        // when the plain list is fine - retry once without the personalization inputs and keep that
        // list on screen. Only the error state remains if the plain call fails too.
        if (isRecommended && (effectivePreferences || effectiveCandidate)) {
          getLiveJobs({
            page: 1,
            pageSize: FEED_PAGE_SIZE,
            category: selectedCategory,
            search: debouncedSearch,
            remoteOnly,
            location: selectedLocation,
            level: selectedLevel,
            jobType: selectedJobType,
            countryCode: selectedCountryCode,
            workModel: selectedWorkModel,
            datePosted: selectedDatePosted,
            experience: selectedExperience,
            salaryMin: selectedSalaryMin,
            // The number carries the currency it was entered in, so the server does not read an INR target as USD.
            salaryCurrency: preferences?.salaryCurrency ?? null,
            sourceType: selectedSourceType,
            company: selectedCompany,
            excludedTitles: selectedExcludedTitles,
            includedCompanies: selectedIncludedCompanies,
            excludedCompanies: selectedExcludedCompanies,
            requiredYears: effectiveYears,
            isPro,
            sortBy: effectiveSortBy,
            candidate: null,
            preferences: null,
            signal: firstPage.signal,
          })
            .then((res) => {
              if (queryKey === lastQueryKeyRef.current && !firstPage.signal.aborted && !res.error && !res.isDegraded) {
                liveJobsRef.current = res.jobs;
                resetUnresolvedLogos();
                setLiveJobs(res.jobs);
                setTotalCount(res.totalCount);
                setTotalCountScope(res.totalCountScope ?? "matched");
                setHasNextPage(Boolean(res.hasNextPage));
                cursorRef.current = res.nextCursor ?? null;
                tailCursorRef.current = res.tailCursor ?? null;
                if (res.nextCursor) seenCursorsRef.current.add(res.nextCursor);
                hasNextPageRef.current = Boolean(res.hasNextPage);
                setAppliedEligibility(res.appliedEligibility || null);
                setIsDegraded(false);
                setLoadingJobs(false);
              } else if (queryKey === lastQueryKeyRef.current && !firstPage.signal.aborted) {
                setIsDegraded(true);
                setLoadingJobs(false);
              }
            })
            .catch(() => {
              if (queryKey === lastQueryKeyRef.current && !firstPage.signal.aborted) {
                setIsDegraded(true);
                setLoadingJobs(false);
              }
            });
          return;
        }
        setIsDegraded(true);
        setLoadingJobs(false);
      });
    // loadAhead is this render's closure over the same query; queryKey above owns re-running.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    retryNonce,
    selectedCategory,
    debouncedSearch,
    remoteOnly,
    selectedLocation,
    selectedLevel,
    selectedJobType,
    selectedCountryCode,
    selectedWorkModel,
    selectedDatePosted,
    selectedExperience,
    selectedSalaryMin,
    selectedSourceType,
    selectedCompany,
    selectedExcludedTitles,
    selectedIncludedCompanies,
    selectedExcludedCompanies,
    effectiveYearsKey,
    isPro,
    isProDefinitive,
    accessContextReady,
    user,
    sortBy,
    activeTab,
    candidate,
    preferences,
  ]);

  // One ordered request chain toward refillTargetRef, following real continuations one at a time.
  // Short, empty or duplicate-only pages do not stop it while the server reports more; it pauses on a
  // stalled cursor, on a whole chain that added nothing, and on errors (never advancing past the
  // failed continuation). A query reset or unmount ends it between requests.
  const loadAhead = async () => {
    const loader = pageLoaderRef.current;
    if (loader.busy) {
      pendingRefillRef.current = true;
      return;
    }
    const gen = chainGenRef.current;
    const isRecommended = activeTab === "recommended";
    const effectiveSortBy = sortBy;
    const effectiveCandidate = (isRecommended || sortBy === "match") ? candidate : null;
    const effectivePreferences = (isRecommended || sortBy === "match") ? preferences : null;
    setLoadingMore(true);
    setLoadMoreError(false);
    let outcome: PageLoadOutcome = "applied";
    let requested = 0;
    let grew = false;
    let stalled = false;

    try {
    while (!stalled && gen === chainGenRef.current && hasNextPageRef.current && loadedPageRef.current < refillTargetRef.current) {
      const nextPage = loadedPageRef.current + 1;
      const sentCursor = cursorRef.current;
      requested++;
      outcome = await loader.load(
        (signal) =>
          getLiveJobs({
            page: nextPage,
            pageSize: FEED_PAGE_SIZE,
            cursor: sentCursor ?? undefined,
            tailCursor: tailCursorRef.current ?? undefined,
            category: selectedCategory,
            search: debouncedSearch,
            remoteOnly,
            location: selectedLocation,
            level: selectedLevel,
            jobType: selectedJobType,
            countryCode: selectedCountryCode,
            workModel: selectedWorkModel,
            datePosted: selectedDatePosted,
            experience: selectedExperience,
            salaryMin: selectedSalaryMin,
            // The number carries the currency it was entered in, so the server does not read an INR target as USD.
            salaryCurrency: preferences?.salaryCurrency ?? null,
            sourceType: selectedSourceType,
            company: selectedCompany,
            excludedTitles: selectedExcludedTitles,
            includedCompanies: selectedIncludedCompanies,
            excludedCompanies: selectedExcludedCompanies,
            requiredYears: effectiveYears,
            isPro,
            sortBy: effectiveSortBy,
            candidate: effectiveCandidate,
            preferences: effectivePreferences,
            signal,
          }),
        (res) => {
          // Degraded/forbidden pages are failures: nothing is applied and the cursor stays put.
          if (res.isDegraded || res.error) throw new Error(res.error || "degraded");
          // Server order kept; ids already shown or repeated within this page are skipped.
          const prevRows = liveJobsRef.current;
          const nextRows = appendPage(prevRows, res.jobs);
          const added = nextRows.slice(prevRows.length);
          if (added.length) {
            grew = true;
            // Re-ranking may place new cards above the reader; remember their card to hold it in place.
            scrollAnchorRef.current ??= readScrollAnchor();
          }
          stalled = isStalledCursor(sentCursor, res, seenCursorsRef.current);
          if (res.nextCursor) seenCursorsRef.current.add(res.nextCursor);
          liveJobsRef.current = nextRows;
          setLiveJobs(nextRows);
          setHasNextPage(Boolean(res.hasNextPage));
          setPage(nextPage);
          loadedPageRef.current = nextPage;
          cursorRef.current = res.nextCursor ?? null;
          tailCursorRef.current = res.tailCursor ?? null;
          hasNextPageRef.current = Boolean(res.hasNextPage);
          if (res.totalCount) setTotalCount(res.totalCount);
          if (res.totalCountScope) setTotalCountScope(res.totalCountScope);
        }
      );
      if (outcome !== "applied") break;
    }
    } catch {
      // An unexpected throw must end as the Retry state, never leave "Loading Positions..." on screen.
      outcome = "error";
    }
    // A stale chain belongs to an old query or an unmounted page; its reset already cleared state.
    // Superseded by a query reset: the reset owns the flags. A stale outcome on the CURRENT generation clears its own label.
    if (gen !== chainGenRef.current) return;
    setLoadingMore(false);
    if (outcome === "stale") return;
    if (outcome === "error") {
      // Recovery is the Retry button at this same continuation, never a queued refill.
      pendingRefillRef.current = false;
      setLoadMoreError(true);
      return;
    }
    const paused = stalled || (requested > 0 && !grew && hasNextPageRef.current);
    setAutoLoadPaused(paused);
    if (paused) {
      pendingRefillRef.current = false;
    } else if (pendingRefillRef.current) {
      pendingRefillRef.current = false;
      reachPage(reachedPageRef.current);
    }
  };

  // The reader reached rendered page `page` (a page's worth of cards seen, or the tail with a gesture).
  // Repeated reports coalesce: the deepest page wins and a running chain re-checks once it settles.
  const reachPage = (page: number) => {
    reachedPageRef.current = Math.max(reachedPageRef.current, page);
    if (pageLoaderRef.current.busy) {
      pendingRefillRef.current = true;
      return;
    }
    const target = hasNextPageRef.current ? refillTarget(loadedPageRef.current, reachedPageRef.current) : null;
    if (target === null) return;
    refillTargetRef.current = target;
    void loadAhead();
  };

  // Load More / Retry: the user's own intent. Retry resumes the unfinished chain at the failed
  // continuation; otherwise one more bounded refill.
  const handleLoadMore = () => {
    autoLoadArmedRef.current = false;
    if (refillTargetRef.current <= loadedPageRef.current) refillTargetRef.current = loadedPageRef.current + PREFETCH_PAGES;
    void loadAhead();
  };

  // getLiveJobs always reports hasNextPage; a totalCount fallback would show a phantom button once
  // duplicates are dropped (shown < total while the server has no next page).
  const canLoadMore = activeTab === "recommended" && hasNextPage;

  // Keep the feed supplied while scrolling on every screen size. Cards the reader has seen drive the
  // bounded refill; the tail sentinel is the fallback when the reader outruns the network, and it still
  // needs a fresh downward gesture (anchoring after an append is not input).
  useEffect(() => {
    const el = loadMoreSentinelRef.current;
    if (!el || !canLoadMore || loadMoreError || autoLoadPaused || loadingJobs || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (autoLoadArmedRef.current && entries.some((e) => e.isIntersecting)) {
          autoLoadArmedRef.current = false;
          reachPage(loadedPageRef.current);
        }
      },
      { rootMargin: "400px 0px" }
    );
    observer.observe(el);
    // Only cards that are actually on screen count. Initial callbacks of a recreated observer report the
    // same visible cards again, and appended/re-ranked cards land off screen (see the scroll anchor), so
    // neither adds progress; reading past a page's worth of cards does.
    const cardObserver = new IntersectionObserver((entries) => {
      const cardsBefore = Array.from(document.querySelectorAll<HTMLElement>("[data-job-id]"));
      let furthestSeenBefore = -1;
      cardsBefore.forEach((c, i) => {
        if (seenJobIdsRef.current.has(c.dataset.jobId ?? "")) furthestSeenBefore = i;
      });
      for (const e of entries) {
        const id = (e.target as HTMLElement).dataset.jobId;
        if (e.isIntersecting && id) seenJobIdsRef.current.add(id);
      }
      // Depth is the count of distinct cards seen. A reader-driven jump (scrollbar drag, End) lands on cards far
      // below the furthest one seen, skipping the ones between; after reader scrolling those skipped cards count
      // as passed. Measured against the furthest SEEN card in the current order, so re-ranked appends (which move
      // seen cards down) never create a gap, and nothing counts without reader scrolling.
      let depth = seenJobIdsRef.current.size;
      if (readerScrolledRef.current) {
        let furthestVisible = -1;
        for (const e of entries) {
          if (e.isIntersecting) furthestVisible = Math.max(furthestVisible, cardsBefore.indexOf(e.target as HTMLElement));
        }
        // Cards strictly between the previous furthest seen card and the visible ones were skipped, not read.
        const skipped = furthestVisible > furthestSeenBefore ? furthestVisible - furthestSeenBefore - 1 : 0;
        depth += skipped;
      }
      const page = Math.floor((depth - 1) / FEED_PAGE_SIZE) + 1;
      if (page > reachedPageRef.current) reachPage(page);
    });
    document.querySelectorAll("[data-job-id]").forEach((card) => cardObserver.observe(card));
    let frame = 0;
    let touchY: number | null = null;
    // A gesture near the tail during a running chain is not lost: reachPage keeps ONE pending refill.
    const armFromInput = () => {
      autoLoadArmedRef.current = true;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const rect = el.getBoundingClientRect();
        if (autoLoadArmedRef.current && rect.top <= window.innerHeight + 400 && rect.bottom >= -400) {
          autoLoadArmedRef.current = false;
          reachPage(loadedPageRef.current);
        }
      });
    };
    const onWheel = (event: WheelEvent) => { if (event.deltaY > 0) armFromInput(); };
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null;
      if (event.repeat || target?.closest("input,textarea,select,[contenteditable=true]")) return;
      if (["End", "PageDown", "ArrowDown", " "].includes(event.key)) armFromInput();
    };
    const onTouchStart = (event: TouchEvent) => { touchY = event.touches[0]?.clientY ?? null; };
    const onTouchMove = (event: TouchEvent) => {
      const nextY = event.touches[0]?.clientY ?? null;
      if (touchY !== null && nextY !== null && nextY < touchY) armFromInput();
      touchY = nextY;
    };
    // Only real reader input arms the jump credit (never a bare scroll event: Chrome's own scroll anchoring and
    // our anchor hold also fire scroll events). Scrollbar drags arrive as a mouse/pointer press on the page.
    const onReaderInput = () => {
      readerScrolledRef.current = true;
      window.clearTimeout(readerInputTimer);
      readerInputTimer = window.setTimeout(() => { readerScrolledRef.current = false; }, 2500);
    };
    let readerInputTimer = 0;
    // A scroll we did not cause (scrollbar drag, programmatic jump, End key) also counts; our own anchor
    // correction is instant (never smooth) and flagged, so it cannot arm this.
    const onScroll = () => { if (!programmaticScrollRef.current) onReaderInput(); };
    window.addEventListener("scroll", onScroll, { passive: true });
    const inputEvents = ["wheel", "touchmove", "pointerdown", "mousedown", "keydown"] as const;
    inputEvents.forEach((n) => window.addEventListener(n, onReaderInput, { passive: true, capture: true }));
    window.addEventListener("wheel", onWheel, { passive: true });
    window.addEventListener("keydown", onKey);
    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: true });
    return () => {
      observer.disconnect();
      cardObserver.disconnect();
      cancelAnimationFrame(frame);
      inputEvents.forEach((n) => window.removeEventListener(n, onReaderInput, { capture: true }));
      window.removeEventListener("scroll", onScroll);
      window.clearTimeout(readerInputTimer);
      window.removeEventListener("wheel", onWheel);
      window.removeEventListener("keydown", onKey);
      window.removeEventListener("touchstart", onTouchStart);
      window.removeEventListener("touchmove", onTouchMove);
    };
    // Refresh closures when the list changes, but preserve the consumed intent across observers
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [canLoadMore, loadMoreError, autoLoadPaused, loadingJobs, loadingMore, liveJobs.length]);

  const savedApps = useMemo(() => trackedApplications.filter((a) => a.stage === "saved"), [trackedApplications]);
  const appliedApps = useMemo(() => trackedApplications.filter((a) => a.stage === "applied"), [trackedApplications]);
  const savedCount = savedApps.length;

  // Background resolution for saved/applied jobs that may not be on the current page of Recommended results
  useEffect(() => {
    if (activeTab !== "saved" && activeTab !== "liked" && activeTab !== "applied") return;
    const targetApps = (activeTab === "saved" || activeTab === "liked") ? savedApps : appliedApps;
    const missingJobIds = targetApps
      .map((a) => a.jobId)
      .filter((id): id is string => Boolean(id) && !liveJobs.some((j) => j.id === id) && !resolvedJobsMap[id!]);

    if (missingJobIds.length === 0) return;

    let cancelled = false;
    Promise.allSettled(
      missingJobIds.slice(0, 15).map(async (id) => {
        const fullJob = await getLiveJobById(id, isPro);
        return { id, job: fullJob };
      })
    ).then((results) => {
      if (cancelled) return;
      const updates: Record<string, LiveJob> = {};
      for (const res of results) {
        if (res.status === "fulfilled" && res.value.job) {
          updates[res.value.id] = res.value.job;
        }
      }
      if (Object.keys(updates).length > 0) {
        setResolvedJobsMap((prev) => ({ ...prev, ...updates }));
      }
    });

    return () => {
      cancelled = true;
    };
  }, [activeTab, savedApps, appliedApps, liveJobs, resolvedJobsMap, isPro]);

  // #44: jobs whose logo has nothing left to show (every candidate failed to load), reported by the rendered cards.
  const [unresolvedLogoIds, setUnresolvedLogoIds] = useState<ReadonlySet<string>>(() => new Set());
  const autoHiddenFetchesRef = useRef(0);
  const [hiddenFetchCapped, setHiddenFetchCapped] = useState(false);
  // Expiry time per unresolved job, drained by ONE sweep timer (kept in a ref and cleared on reset and unmount).
  const logoUnresolvedExpiryRef = useRef<Map<string, number>>(new Map());
  const logoSweepTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scheduleLogoSweep = useCallback((delayMs: number) => {
    if (logoSweepTimerRef.current !== null) clearTimeout(logoSweepTimerRef.current);
    logoSweepTimerRef.current = setTimeout(() => {
      logoSweepTimerRef.current = null;
      const now = Date.now();
      const expired: string[] = [];
      let nextAt = Infinity;
      logoUnresolvedExpiryRef.current.forEach((at, id) => {
        if (at <= now) expired.push(id);
        else if (at < nextAt) nextAt = at;
      });
      expired.forEach((id) => logoUnresolvedExpiryRef.current.delete(id));
      if (expired.length) {
        setUnresolvedLogoIds((prev) => {
          const next = new Set(prev);
          expired.forEach((id) => next.delete(id));
          return next.size === prev.size ? prev : next;
        });
      }
      if (nextAt !== Infinity) scheduleLogoSweep(Math.max(0, nextAt - now));
    }, delayMs);
  }, []);
  const markLogoUnresolved = useCallback((id: string) => {
    setUnresolvedLogoIds((prev) => (prev.has(id) ? prev : new Set(prev).add(id)));
    // Same memory as CompanyLogo's failed-image cache: after FAILED_LOGO_TTL_MS the job is shown again and its
    // logo is retried (a fresh failure hides it again).
    if (!logoUnresolvedExpiryRef.current.has(id)) {
      logoUnresolvedExpiryRef.current.set(id, Date.now() + FAILED_LOGO_TTL_MS);
      if (logoSweepTimerRef.current === null) scheduleLogoSweep(FAILED_LOGO_TTL_MS);
    }
  }, [scheduleLogoSweep]);
  const resetUnresolvedLogos = useCallback(() => {
    if (logoSweepTimerRef.current !== null) clearTimeout(logoSweepTimerRef.current);
    logoSweepTimerRef.current = null;
    logoUnresolvedExpiryRef.current.clear();
    autoHiddenFetchesRef.current = 0;
    setHiddenFetchCapped(false);
    setUnresolvedLogoIds((prev) => (prev.size ? new Set() : prev));
  }, []);
  useEffect(() => () => {
    if (logoSweepTimerRef.current !== null) clearTimeout(logoSweepTimerRef.current);
    logoSweepTimerRef.current = null;
  }, []);

  // Filtered Jobs based on activeTab, client-side secondary filters, and hidden ids
  const filteredJobs = useMemo(() => {
    let sourceJobs: LiveJob[];
    const isSavedTab = activeTab === "saved" || activeTab === "liked";
    const isAppliedTab = activeTab === "applied";

    if (isSavedTab) {
      sourceJobs = savedApps.map((app) => {
        const found = liveJobs.find((j) => j.id === app.jobId) || (app.jobId ? resolvedJobsMap[app.jobId] : undefined);
        return trackedAppToLiveJob(app, found);
      });
    } else if (isAppliedTab) {
      sourceJobs = appliedApps.map((app) => {
        const found = liveJobs.find((j) => j.id === app.jobId) || (app.jobId ? resolvedJobsMap[app.jobId] : undefined);
        return trackedAppToLiveJob(app, found);
      });
    } else {
      sourceJobs = liveJobs;
    }

    let result = sourceJobs.filter((job) => {
      if (effectiveViewHiddenJobs) {
        return hiddenJobIds.includes(job.id);
      }
      return !hiddenJobIds.includes(job.id);
    });

    // #44 hide policy: display-only, Pro (employer visible) feed tabs only.
    result = applyLogoHidePolicy(result, { isPro, activeTab, viewingHidden: Boolean(effectiveViewHiddenJobs), unresolvedIds: unresolvedLogoIds });

    if (selectedCountryCode && selectedCountryCode.toLowerCase() !== "all") {
      result = result.filter((job) =>
        matchCountryWithStrictFallback(job.country, job.location, selectedCountryCode)
      );
    }

    if (selectedLocation) {
      result = result.filter((job) =>
        (job.location || "").toLowerCase().includes(selectedLocation.toLowerCase())
      );
    }

    if (selectedWorkModel) {
      result = result.filter((job) => matchesWorkModelFilter(job, selectedWorkModel));
    }

    if (selectedLevel) {
      result = result.filter((job) =>
        matchesExperienceLevelFilter(job, selectedLevel)
      );
    }

    if (selectedJobType) {
      result = result.filter((job) => matchesJobTypeFilter(job.type, selectedJobType));
    }

    // Same window as the server (datePostedCutoff); an unknown posting date never counts as recent.
    const postedCutoff = datePostedCutoff(selectedDatePosted);
    if (postedCutoff) {
      const cutoffMs = new Date(postedCutoff).getTime();
      result = result.filter((job) => {
        const jobTime = job.postedAt ? new Date(job.postedAt).getTime() : NaN;
        return !isNaN(jobTime) && jobTime >= cutoffMs;
      });
    }

    if (selectedExperience) {
      result = result.filter((job) => {
        // Same rules as before; a lean Pro row carries the server-derived buckets instead of the description.
        return jobMatchesExperience(job, selectedExperience);
      });
    }

    // Top matched uses the shared ranking. Most recent preserves server chronological order.
    if (shouldApplyRecommendedRanking(activeTab, sortBy)) {
      const now = Date.now(); // one snapshot for the whole sort pass, not per-comparison
      result = [...result].sort((a, b) =>
        compareByRecommendedRanking(
          a,
          b,
          candidate,
          preferences ? { preferredCountryCode: preferences.countryCode, remotePreference: preferences.remotePreference } : null,
          now
        )
      );
    }

    if (activeTab === "recommended") {
      result = capJobsPerCompany(result, 3, 30);
    }

    return result;
  }, [
    liveJobs,
    activeTab,
    savedApps,
    appliedApps,
    resolvedJobsMap,
    hiddenJobIds,
    viewHiddenJobs,
    effectiveViewHiddenJobs,
    isPro,
    unresolvedLogoIds,
    selectedCountryCode,
    selectedLocation,
    selectedWorkModel,
    selectedLevel,
    selectedJobType,
    selectedDatePosted,
    selectedExperience,
    sortBy,
    candidate,
    preferences,
  ]);

  const displayedJobs = filteredJobs;
  // True when the #44 policy removed something from this feed. An empty page then still has more to fetch, so it
  // must show the continuation tail (sentinel / Retry / Load More), never a false "no jobs" empty state.
  const logoHidAny = useMemo(() => {
    const args = { isPro, activeTab, viewingHidden: Boolean(effectiveViewHiddenJobs), unresolvedIds: unresolvedLogoIds };
    return applyLogoHidePolicy(liveJobs, args).length < liveJobs.length;
  }, [liveJobs, isPro, activeTab, effectiveViewHiddenJobs, unresolvedLogoIds]);
  // Every loaded card was hidden by the policy and more pages exist: fetch the next one ourselves. With no cards on
  // screen there is nothing to scroll, so the sentinel (which needs a fresh scroll gesture) would never fire.
  // Bounded: at most MAX_AUTO_HIDDEN_FETCHES single-page requests per incident, then the Load More button (desktop and
  // phone). Only a deliberate click or a new query re-arms the budget; a click fetches the normal refill batch.
  useEffect(() => {
    if (displayedJobs.length > 0) {
      // The budget is NOT reset here: a card that shows briefly and then fails to load must not re-arm it.
      if (hiddenFetchCapped) setHiddenFetchCapped(false);
      return;
    }
    if (!logoHidAny || !canLoadMore || loadingMore || loadingJobs || loadMoreError || autoLoadPaused || hiddenFetchCapped) return;
    if (autoHiddenFetchesRef.current >= MAX_AUTO_HIDDEN_FETCHES) {
      setHiddenFetchCapped(true);
      return;
    }
    autoHiddenFetchesRef.current += 1; // one increment = exactly one network page requested below
    autoLoadArmedRef.current = false;
    refillTargetRef.current = loadedPageRef.current + 1;
    void loadAhead();
    // handleLoadMore is a fresh closure each render over the same refs; the guards above own re-running.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [logoHidAny, displayedJobs.length, canLoadMore, loadingMore, loadingJobs, loadMoreError, autoLoadPaused, hiddenFetchCapped]);
  const handleLoadMoreClick = () => {
    // A deliberate click buys exactly one normal refill batch; if every card is still hidden afterwards the
    // budget is spent again (no new automatic pages) and the button returns. A new query resets the budget.
    autoHiddenFetchesRef.current = MAX_AUTO_HIDDEN_FETCHES;
    setHiddenFetchCapped(false);
    handleLoadMore();
  };
  // A background page re-ranked into the list must not move the card the reader is looking at: after the
  // DOM updates and before paint, scroll by however far that card moved (a no-op when nothing moved or
  // the browser's own scroll anchoring already held it).
  useLayoutEffect(() => {
    const anchor = scrollAnchorRef.current;
    if (!anchor) return;
    scrollAnchorRef.current = null;
    const card = Array.from(document.querySelectorAll<HTMLElement>("[data-job-id]")).find((el) => el.dataset.jobId === anchor.id);
    const moved = card ? card.getBoundingClientRect().top - anchor.top : 0;
    if (Math.abs(moved) >= 1) {
      programmaticScrollRef.current = true;
      window.scrollBy({ top: moved, left: 0, behavior: "instant" as ScrollBehavior });
      cancelAnimationFrame(programmaticRafOuterRef.current);
      cancelAnimationFrame(programmaticRafInnerRef.current);
      programmaticRafOuterRef.current = requestAnimationFrame(() => {
        programmaticRafInnerRef.current = requestAnimationFrame(() => { programmaticScrollRef.current = false; });
      });
    }
    readerScrolledRef.current = false;
  }, [displayedJobs]);

  // Reset only when entering a detail identity, after React commits the shorter detail DOM.
  // List offsets remain in scrollPositionRef for Back; same-job enrichment must not jump the reader.
  useLayoutEffect(() => {
    if (selectedJob?.id) window.scrollTo({ top: 0, left: 0, behavior: "instant" as ScrollBehavior });
  }, [selectedJob?.id]);

  // Analytics: a job detail view, keyed by identity so same-job enrichment does not double-count.
  useEffect(() => {
    if (selectedJob?.id) phCapture("job_viewed", { jobId: selectedJob.id });
  }, [selectedJob?.id]);

  // Similar jobs: same category first, country only as fallback; API-fetched if direct link
  const similarJobs = useMemo(() => {
    if (!selectedJob) return [];
    const pool = liveJobs.length > 1 ? liveJobs : (apiSimilarJobs.length > 0 ? apiSimilarJobs : liveJobs);
    const sameCategory = pool.filter((j) => j.id !== selectedJob.id && selectedJob.category && j.category && j.category.toLowerCase() === selectedJob.category.toLowerCase());
    const sameCountryFallback = pool.filter((j) => j.id !== selectedJob.id && (!selectedJob.category || !j.category || j.category.toLowerCase() !== selectedJob.category.toLowerCase()) && selectedJob.country && j.country && j.country.toUpperCase() === selectedJob.country.toUpperCase());
    const merged = [...sameCategory, ...sameCountryFallback];
    // Row 44 rollout: the Similar rail is a discovery feed, never the viewer's own records, so the settled hide
    // policy applies on it wherever the employer is shown (Pro with a working unlock), on any list tab.
    const visible = isPro && !selectedJob.proUnlockError
      ? merged.filter((j) => !isLogoHidden(j, { isPro: true, activeTab: "similar", viewingHidden: false, unresolvedIds: unresolvedLogoIds }))
      : merged;
    return visible.slice(0, 5);
  }, [selectedJob, liveJobs, apiSimilarJobs, isPro, unresolvedLogoIds]);

  // When opened by direct link (liveJobs is empty/minimal), fetch similar jobs from API
  useEffect(() => {
    if (!selectedJob || !selectedJob.id) return;
    if (liveJobs.length <= 1) {
      getLiveJobs({
        category: selectedJob.category || undefined,
        pageSize: 6,
      })
        .then((res) => {
          if (Array.isArray(res.jobs)) {
            setApiSimilarJobs(res.jobs.filter((j) => j.id !== selectedJob.id));
          }
        })
        .catch(() => {});
    }
  // Deps are the primitives that actually drive the refetch; depending on the
  // whole selectedJob object would re-fetch on unrelated field changes.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedJob?.id, selectedJob?.category, liveJobs.length]);

  // Memoize per-card fit diagnostics keyed by confirmed resume facts and job.id
  const confirmedResumeKey = candidate?.confirmedAt || "";
  const cardDiagnosticsMap = useMemo(() => {
    const map = new Map<string, FitDiagnosticsResult | null>();
    for (const job of displayedJobs) {
      map.set(job.id, getJobDiagnostics(job, candidate));
    }
    return map;
  // Keyed on confirmedAt/confirmedResumeKey: the candidate object identity
  // changes every render, so depending on it would defeat the memo.
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [displayedJobs, candidate?.confirmedAt, confirmedResumeKey]);

  const selectedJobTrackedApp = useMemo(() => {
    if (!selectedJob) return null;
    return (
      trackedApplications.find((a) => isMatchingTrackerJob(a, selectedJob)) || null
    );
  }, [selectedJob, trackedApplications]);

  const handleResetFilters = () => {
    dismissSaved(SAVED_CONTROL_KEYS);
    setSearch("");
    setSelectedCategory("");
    setSelectedCountryCode("");
    setRemoteOnly(false);
    setSelectedLocation("");
    setSelectedLevel("");
    setSelectedJobType("");
    setSelectedWorkModel("");
    setSelectedDatePosted("");
    setSelectedIndustry("");
    setSelectedExperience("");
    setSelectedSalaryMin("");
    setSelectedSourceType("");
    setSelectedCompany("");
    setSelectedExcludedTitles([]);
    setSelectedIncludedCompanies([]);
    setSelectedExcludedCompanies([]);
    yearsEpoch.current++;
    setSelectedYears(INHERIT_YEARS);
    setViewHiddenJobs(false);
    setSortBy("match");
    setPage(1);
    setMobileFiltersOpen(false);
    setAllFiltersDrawerOpen(false);
    setOpenDropdown(null);
    if (typeof window !== "undefined") {
      const p = new URLSearchParams(window.location.search);
      p.delete("search");
      p.delete("category");
      p.delete("categories");
      p.delete("country");
      p.delete("country_code");
      p.delete("remote");
      p.delete("location");
      p.delete("level");
      p.delete("jobType");
      p.delete("workModel");
      p.delete("datePosted");
      p.delete("industry");
      p.delete("experience");
      p.delete("salaryMin");
      p.delete("years");
      p.delete("salary");
      p.delete("sourceType");
      p.delete("source");
      p.delete("company");
      p.delete("hidden");
      p.delete("sort");
      p.delete("sortBy");
      const qs = p.toString();
      const newUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
      router.replace(newUrl, { scroll: false });
    }
  };

  const handleToggleApplied = async (job: LiveJob) => {
    if (!user) {
      handleLockedAction();
      return;
    }
    // Synchronous lock check: immediately aborts duplicate same-tick invocations
    if (inFlightAppliedRef.current.has(job.id)) return;
    inFlightAppliedRef.current.add(job.id);
    setUpdatingAppliedJobId(job.id);

    try {
      const apps = await getTrackedApplications(user.id);
      const existing = apps.find((a) => isMatchingTrackerJob(a, job));

      if (!existing) {
        // No record: create at applied
        await quickTrackJob(
          {
            id: job.id,
            title: job.title,
            company: job.company,
            location: job.location,
            salary_text: job.salary,
            apply_url: job.applyUrl,
          },
          "applied"
        );
        trackFunnelEvent("apply_completed", { path: "/jobs" });
        toast.success(`Marked "${job.title}" as applied! Added to Tracker.`);
      } else if (existing.stage === "saved") {
        // Existing saved record: move to applied, preserving notes, dates, and other fields
        await updateApplicationStage(existing.id, "applied");
        trackFunnelEvent("apply_completed", { path: "/jobs" });
        toast.success(`Marked "${job.title}" as applied! Moved to Tracker Applied tab.`);
      } else if (existing.stage === "applied") {
        // Already applied: clicking again must NOT demote it
        toast.info(`"${job.title}" is already marked as applied in Tracker.`);
      } else {
        // Any other stage (interview, offer, rejected): preserve it, notes, dates and other fields
        const stageLabel = existing.stage.charAt(0).toUpperCase() + existing.stage.slice(1);
        toast.info(`"${job.title}" is currently in ${stageLabel} stage in Tracker.`);
      }

      const updatedApps = await getTrackedApplications(user.id);
      setTrackedApplications(updatedApps);
      const appliedApps = updatedApps.filter((a) => a.stage === "applied");
      setAppliedJobIds(appliedApps.map((a) => a.jobId || "").filter(Boolean));
      setAppliedCount(appliedApps.length);

      const savedApps = updatedApps.filter((a) => a.stage === "saved");
      setSavedJobIds(savedApps.map((a) => a.jobId || "").filter(Boolean));
    } catch {
      toast.error("Could not update application status.");
    } finally {
      inFlightAppliedRef.current.delete(job.id);
      setUpdatingAppliedJobId(null);
    }
  };

  const handleSaveJob = async (job: LiveJob) => {
    if (!user) {
      toast.info("Please create a free account or sign in to like and track jobs.");
      router.push(`/signup?next=${encodeURIComponent("/jobs")}`);
      return;
    }

    // Synchronous lock check (same pattern as handleUpdateApplied):
    // immediately aborts duplicate same-tick invocations (double-click race).
    if (inFlightSaveRef.current.has(job.id)) return;
    inFlightSaveRef.current.add(job.id);

    try {
      if (savedJobIds.includes(job.id)) {
        try {
          await removeApplicationFromTracker(job.id);
          setSavedJobIds((prev) => prev.filter((id) => id !== job.id));
          toast.info(`Removed "${job.title}" from Liked Jobs.`);
        } catch {
          toast.error("Could not update saved job.");
        }
        return;
      }

      try {
        await addApplicationToTracker({
          jobId: job.id,
          title: job.title,
          company: job.company,
          location: job.location,
          salaryText: job.salary,
          applyUrl: job.applyUrl,
          compMasked: job.comp_masked === true,
          stage: "saved",
        });
        setSavedJobIds((prev) => [...prev, job.id]);
        toast.success(`Liked "${job.title}"! Saved to your tracker.`);
      } catch {
        toast.error("Could not save job.");
      }
    } finally {
      inFlightSaveRef.current.delete(job.id);
    }
  };

  const handleRetryUnlock = async (jobId: string) => {
    const selectionToken = jobSelectionGateRef.current!.begin();
    setIsRetryingUnlock(true);
    try {
      const fullJob = await getLiveJobById(jobId, isPro);
      if (fullJob && jobSelectionGateRef.current!.isCurrent(selectionToken)) {
        setSelectedJob((current) => keepSameJobLogoIdentity(fullJob, current));
        if (!fullJob.proUnlockError) {
          toast.success("Job details unlocked!");
        } else {
          toast.error("Retry failed. Details remain locked.");
        }
      }
    } catch {
      toast.error("Retry failed. Please check connection.");
    } finally {
      setIsRetryingUnlock(false);
    }
  };

  const handleLoadCompanyProfile = async () => {
    if (!isPro || !selectedJob || selectedJob.companyProfile?.jobs.status === "ready" || selectedJob.companyProfile?.jobs.status === "error") return;
    const jobId = selectedJob.id;
    try {
      const fullJob = await getLiveJobById(jobId, true);
      if (fullJob && selectedJob?.id === jobId) setSelectedJob((current) => current?.id === jobId ? keepSameJobLogoIdentity({ ...current, ...fullJob }, current) : current);
    } catch (error) {
      console.warn("Failed to load company profile", error);
    }
  };

  const handleSelectJob = async (job: LiveJob) => {
    // Owner, 5 Dec: guests and known-Free who tap a job see the same full-page upgrade screen that
    // the Radar/Tracker nav taps show (ProUpgradeScreen); Pro opens the detail. While the plan is
    // still unknown (initial load, or signed in with no definitive answer) fall through to the detail path.
    if (shouldShowUpgradeOnTap({ contextReady: accessContextReady, isPro, isProDefinitive, signedIn: Boolean(user) })) {
      // Capture the list offset so "Back to all jobs" returns to the same scroll position,
      // and open the upgrade screen from the top like the detail view does.
      if (typeof window !== "undefined") {
        scrollPositionRef.current = window.scrollY;
        window.scrollTo({ top: 0, left: 0, behavior: "instant" as ScrollBehavior });
      }
      setJobTapUpgradeOpen(true);
      return;
    }
    const selectionToken = jobSelectionGateRef.current!.begin();
    pendingJobIdRef.current = null;
    // Only a LIST offset is worth restoring on Back. Opening another job (Similar jobs) from inside a detail page
    // must keep the list offset captured when the first detail opened, not the reader's detail scroll.
    if (typeof window !== "undefined" && !selectedJob) {
      scrollPositionRef.current = window.scrollY;
    }
    setSelectedJob(job);
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      params.set("id", job.id);
      window.history.pushState(
        { jobId: job.id, scrollPos: scrollPositionRef.current },
        "",
        `${window.location.pathname}?${params.toString()}`
      );
    }
    // Fetch full job record with description if missing, short, or has unlock error
    if (job.lean || !job.description || job.description.length < 50 || job.proUnlockError) {
      try {
        const fullJob = await getLiveJobById(job.id, isPro);
        if (fullJob && jobSelectionGateRef.current!.isCurrent(selectionToken)) {
          if (typeof job.matchScore === "number" && fullJob.scoreRevision && fullJob.scoreRevision === job.scoreRevision) {
            fullJob.matchScore = job.matchScore;
          }
          setSelectedJob(keepSameJobLogoIdentity({ ...fullJob, lean: false, experienceBuckets: undefined }, job));
        }
      } catch {}
    }
  };

  const handleBackToList = () => {
    jobSelectionGateRef.current!.cancel();
    pendingJobIdRef.current = null;
    setSelectedJob(null);
    setDetailLoading(false);
    setDetailStatus(null);
    if (typeof window !== "undefined") {
      const params = new URLSearchParams(window.location.search);
      params.delete("id");
      params.delete("jobId");
      const nextQuery = params.toString();
      window.history.replaceState(
        { scrollPos: scrollPositionRef.current || 0 },
        "",
        nextQuery ? `${window.location.pathname}?${nextQuery}` : window.location.pathname
      );
      requestAnimationFrame(() => {
        window.scrollTo(0, scrollPositionRef.current || 0);
      });
    }
  };

  const handleUpgradeBackToList = () => {
    setJobTapUpgradeOpen(false);
    if (typeof window !== "undefined") {
      requestAnimationFrame(() => {
        window.scrollTo(0, scrollPositionRef.current || 0);
      });
    }
  };

  const handleHideJob = (e: React.MouseEvent, jobId: string) => {
    e.stopPropagation();
    // Already hidden: a repeat tap must not push a duplicate id (the count badge counts entries).
    if (hiddenJobIds.includes(jobId)) return;
    const updated = [...hiddenJobIds, jobId];
    setHiddenJobIds(updated);
    try {
      const storageKey = getScopedHiddenJobsKey(user?.id);
      localStorage.setItem(storageKey, JSON.stringify(updated));
    } catch {}
    toast.info(
      "Job hidden from feed",
      { autoClose: 3000 }
    );
  };

  const handleUnhideJob = (e: React.MouseEvent, jobId: string) => {
    e.stopPropagation();
    if (!hiddenJobIds.includes(jobId)) return;
    const updated = hiddenJobIds.filter((id) => id !== jobId);
    setHiddenJobIds(updated);
    try {
      const storageKey = getScopedHiddenJobsKey(user?.id);
      localStorage.setItem(storageKey, JSON.stringify(updated));
    } catch {}
    toast.info(
      "Job restored to feed",
      { autoClose: 3000 }
    );
  };

  const handleLockedAction = (e?: React.MouseEvent) => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    if (!user) {
      const currentPath =
        typeof window !== "undefined"
          ? window.location.pathname + window.location.search
          : "/jobs";
      router.push(`/login?returnTo=${encodeURIComponent(currentPath)}`);
    } else {
      setIsPaywallOpen(true);
    }
  };

  useEffect(() => {
    const roles = (user && preferences?.roles ? preferences.roles : [])
      .filter((r): r is string => typeof r === "string" && Boolean(r.trim()))
      .slice(0, 3);
    const cacheKey = `suggested-searches:v1:${roles.join("|").toLowerCase()}`;
    try {
      const cached = sessionStorage.getItem(cacheKey);
      if (cached) {
        const parsed = JSON.parse(cached);
        if (Array.isArray(parsed) && parsed.length > 0) {
          setSuggestedSearches(parsed);
          return;
        }
      }
    } catch {}
    const ctrl = new AbortController();
    const timer = setTimeout(() => ctrl.abort(), 4000);
    const qs = roles.length ? `?roles=${encodeURIComponent(roles.join(","))}` : "";
    fetch(`/api/jobs/suggested-searches${qs}`, { signal: ctrl.signal })
      .then((r) => (r.ok ? r.json() : Promise.reject(new Error(`status ${r.status}`))))
      .then((body) => {
        const list: SavedFilterPreset[] = Array.isArray(body?.suggestions)
          ? body.suggestions.filter(
              (x: unknown): x is SavedFilterPreset =>
                Boolean(x) && typeof (x as SavedFilterPreset).name === "string" && typeof (x as SavedFilterPreset).category === "string"
            )
          : [];
        if (list.length > 0) {
          setSuggestedSearches(list);
          try {
            sessionStorage.setItem(cacheKey, JSON.stringify(list));
          } catch {}
        }
      })
      .catch(() => {
        // fail-open: the section stays hidden
      })
      .finally(() => clearTimeout(timer));
    return () => {
      ctrl.abort();
      clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [user, preferences?.roles]);

  const handleApplySavedFilter = (preset: SavedFilterPreset) => {
    // A suggested search replaces the filters instead of stacking on them: a stale category, work model, level or
    // company from the previous state would AND with the preset and return rows that do not fit it.
    handleResetFilters();
    setSearch(preset.search ?? "");
    setSelectedCategory(preset.category ?? "");
    setRemoteOnly(preset.remoteOnly ?? false);
    toast.info(`Applied filter: "${preset.name}"`);
  };

  // Right-panel summary rows, derived only from the live filter state.
  const currentFilterRows: Array<[string, string]> = [
    ["Search", search.trim()],
    ["Country", selectedCountryCode],
    ["Location", selectedLocation],
    ["Category", selectedCategory ? jobFunctionLabel(selectedCategory) : ""],
    ["Level", parseExperienceLevels(selectedLevel).map((l) => EXPERIENCE_LEVEL_LABELS[l]).join(", ")],
    ["Job type", filterValuesLabel(JOB_TYPE_FILTER_LABELS, selectedJobType)],
    ["Work model", filterValueLabel(WORK_MODEL_FILTER_LABELS, selectedWorkModel || (remoteOnly ? "remote" : ""))],
    ["Posted", selectedDatePosted ? filterValueLabel(DATE_POSTED_FILTER_LABELS, selectedDatePosted) : ""],
    ["Company", selectedCompany],
  ].filter((row): row is [string, string] => Boolean(row[1]));

  // One score per job + candidate snapshot + scoring version: remember what each card showed, and give the
  // detail the feed score, else that remembered score (reload / job not on this page), else its computed fallback.
  const scoreSnap = matchScoreSnapshot(candidate, preferences?.updatedAt);
  // A saved-input revision also refreshes an already-open detail. Never replace a different selection.
  useEffect(() => {
    const id = selectedJob?.id;
    if (!id) return;
    let cancelled = false;
    getLiveJobById(id, isPro).then((fresh) => {
      if (cancelled || !fresh) return;
      setSelectedJob((current) => current?.id === id ? keepSameJobLogoIdentity({ ...current, ...fresh, lean: false, experienceBuckets: undefined }, current) : current);
    }).catch((error) => console.warn("Failed to refresh selected job score:", error));
    return () => { cancelled = true; };
    // selectedJob identity, rather than the full object, avoids a refresh loop after the result is set.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [scoreSnap, selectedJob?.id, isPro]);
  useEffect(() => {
    rememberMatchScores(scoreSnap, liveJobs);
  }, [scoreSnap, liveJobs]);
  // A detail fetch with a newer score-input revision makes that card's feed score stale: invalidate it there too.
  useEffect(() => {
    if (selectedJob) setLiveJobs((prev) => reconcileFeedWithDetail(prev, selectedJob, SCORE_REVISION_CHECK_ENABLED));
  }, [selectedJob]);
  // Paid-only score: entitlement is applied before any feed/remembered score reaches the detail (see detailJobForEntitlement).
  const detailJob = useMemo(() => detailJobForEntitlement(selectedJob, liveJobs, isPro, scoreSnap), [selectedJob, liveJobs, scoreSnap, isPro]);

  // The listing view (not detail/loading) uses the desktop two-column grid with the right panel.
  const isListView = !detailLoading && !(detailStatus === "not-found" && !selectedJob) && !selectedJob;

  const activeFiltersCount =
    (search.trim() ? 1 : 0) +
    (selectedCategory ? 1 : 0) +
    (selectedCountryCode ? 1 : 0) +
    (remoteOnly || selectedWorkModel ? 1 : 0) +
    (selectedLocation ? 1 : 0) +
    (selectedLevel ? 1 : 0) +
    (selectedJobType ? 1 : 0) +
    (selectedDatePosted && selectedDatePosted !== "all" && selectedDatePosted !== "Any time" ? 1 : 0) +
    (selectedExperience && selectedExperience !== "all" && selectedExperience !== "All Experience" ? 1 : 0) +
    (selectedSalaryMin ? 1 : 0) +
    (selectedSourceType ? 1 : 0) +
    (selectedCompany ? 1 : 0) +
    (selectedExcludedTitles.length ? 1 : 0) +
    (selectedIncludedCompanies.length ? 1 : 0) +
    (selectedExcludedCompanies.length ? 1 : 0) +
    (effectiveYears.mode !== "inherit" ? 1 : 0) +
    (effectiveViewHiddenJobs ? 1 : 0);
  const hasActiveFilters = activeFiltersCount > 0;
  // Phone + saved preferences: Filters is the saved-preferences sheet (as in the reference video); its badge counts them.
  const phoneSavedFilters = Boolean(isPhone && user && preferences);
  const savedPreferenceCount = preferences
    ? activePreferenceCount(draftFromPreferences(preferences), preferences.feedConstraintsAvailable !== false && savedFeedConstraintsEnforced())
    : 0;

  // Onboarding choices shown as pre-selected on the existing controls: display only (never sent as filters, not
  // counted, no pills). A control with its own value (URL or manual) or one cleared by the user shows that instead.
  const dismissSaved = (keys: SavedControlKey[]) => {
    if (keys.length) setDismissedSaved((prev) => Array.from(new Set([...prev, ...keys])));
  };
  const savedSummary = useMemo(
    () => (user && preferences && activeTab === "recommended" ? savedPrioritiesSummary(savedControlDisplay(preferences)) : ""),
    [user, preferences, activeTab]
  );
  const savedDisplay = useMemo(() => {
    if (!user || !preferences || activeTab !== "recommended") return undefined;
    const all = savedControlDisplay(preferences);
    const out: Partial<Record<SavedControlKey, string>> = {};
    for (const k of SAVED_CONTROL_KEYS) if (all[k] && !dismissedSaved.includes(k)) out[k] = all[k];
    return out;
  }, [user, preferences, activeTab, dismissedSaved]);

  // Saved onboarding priorities shown dashed on the filter bar are display-only (they rank, never filter),
  // but the panel must not claim "No filters applied" while the bar shows them: list them, labelled as saved.
  // A control with its own explicit value is already listed above; never list the same control twice.
  const savedFilterRows: Array<[string, string]> = (
    [
      ["Country", savedDisplay?.countryCode, selectedCountryCode],
      ["Job type", savedDisplay?.jobType ? filterValuesLabel(JOB_TYPE_FILTER_LABELS, savedDisplay.jobType) : undefined, selectedJobType],
      ["Work model", savedDisplay?.workModel ? filterValueLabel(WORK_MODEL_FILTER_LABELS, savedDisplay.workModel) : undefined, selectedWorkModel || (remoteOnly ? "remote" : "")],
    ] as Array<[string, string | undefined, string]>
  )
    .filter(([, saved, explicit]) => Boolean(saved) && !explicit)
    .map(([label, saved]) => [`${label} (saved)`, saved as string] as [string, string]);

  const filterValues: JobFilterValues = useMemo(() => ({
    countryCode: selectedCountryCode,
    location: selectedLocation,
    category: selectedCategory,
    level: selectedLevel,
    jobType: selectedJobType,
    workModel: selectedWorkModel || (remoteOnly ? "remote" : ""),
    datePosted: selectedDatePosted,
    experience: selectedExperience,
    salaryMin: selectedSalaryMin,
    // The number carries the currency it was entered in, so the server does not read an INR target as USD.
    salaryCurrency: preferences?.salaryCurrency ?? null,
    sourceType: selectedSourceType,
    company: selectedCompany,
    excludedTitles: selectedExcludedTitles,
    includedCompanies: selectedIncludedCompanies,
    excludedCompanies: selectedExcludedCompanies,
    requiredYears: selectedYears,
    hidden: effectiveViewHiddenJobs,
    sort: sortBy,
  }), [
    selectedCountryCode,
    selectedLocation,
    selectedCategory,
    selectedLevel,
    selectedJobType,
    selectedWorkModel,
    remoteOnly,
    selectedDatePosted,
    selectedExperience,
    selectedSalaryMin,
    selectedSourceType,
    selectedCompany,
    selectedExcludedTitles,
    selectedIncludedCompanies,
    selectedExcludedCompanies,
    selectedYears,
    viewHiddenJobs,
    effectiveViewHiddenJobs,
    sortBy,
  ]);

  const handleFilterChange = (patch: Partial<JobFilterValues>) => {
    dismissSaved(SAVED_CONTROL_KEYS.filter((k) => patch[k] !== undefined));
    if (patch.countryCode !== undefined) setSelectedCountryCode(patch.countryCode);
    if (patch.location !== undefined) setSelectedLocation(patch.location);
    if (patch.category !== undefined) setSelectedCategory(patch.category);
    if (patch.level !== undefined) setSelectedLevel(patch.level);
    if (patch.jobType !== undefined) setSelectedJobType(patch.jobType);
    if (patch.workModel !== undefined) {
      setSelectedWorkModel(patch.workModel);
      setRemoteOnly(isRemoteOnlyWorkModel(patch.workModel));
    }
    if (patch.datePosted !== undefined) setSelectedDatePosted(patch.datePosted);
    if (patch.experience !== undefined) setSelectedExperience(patch.experience);
    if (patch.salaryMin !== undefined) setSelectedSalaryMin(String(patch.salaryMin));
    if (patch.sourceType !== undefined) setSelectedSourceType(patch.sourceType);
    if (patch.company !== undefined) setSelectedCompany(patch.company);
    if (patch.hidden !== undefined) setViewHiddenJobs(patch.hidden);
    if (patch.sort !== undefined) setSortBy(patch.sort);
    setPage(1);
  };

  const handleApplyAllFiltersNow = (updated: JobFilterValues, nextYears: ExplicitYears | null) => {
    dismissSaved(SAVED_CONTROL_KEYS);
    phCapture("filter_changed", { path: "/jobs" });
    setSelectedCountryCode(updated.countryCode || "");
    setSelectedLocation(updated.location);
    setSelectedCategory(updated.category);
    setSelectedLevel(updated.level);
    setSelectedJobType(updated.jobType);
    setSelectedWorkModel(updated.workModel);
    setRemoteOnly(isRemoteOnlyWorkModel(updated.workModel));
    setSelectedDatePosted(updated.datePosted);
    if (updated.experience !== undefined) setSelectedExperience(updated.experience);
    setSelectedSalaryMin(updated.salaryMin !== undefined ? String(updated.salaryMin) : "");
    setSelectedSourceType(updated.sourceType || "");
    setSelectedCompany(updated.company || "");
    // Sheets without list controls (desktop drawers) leave these undefined: keep the current lists.
    if (updated.excludedTitles) setSelectedExcludedTitles(updated.excludedTitles);
    if (updated.includedCompanies) setSelectedIncludedCompanies(updated.includedCompanies);
    if (updated.excludedCompanies) setSelectedExcludedCompanies(updated.excludedCompanies);
    if (nextYears) setSelectedYears(nextYears);
    setViewHiddenJobs(updated.hidden);
    setSortBy(updated.sort);
    setPage(1);
    setAllFiltersDrawerOpen(false);
    setMobileFiltersOpen(false);
  };

  /**
   * Apply contract with the drawer: returns true (applied; the drawer may close) or false (rejected; nothing was
   * applied and the drawer keeps its open state and draft). A years choice is applied only after a fresh capability
   * answer and only if nothing newer (Apply, Clear, URL restore, tab change, auth change, unmount) happened meanwhile.
   */
  const handleApplyAllFilters = (updated: JobFilterValues): boolean | Promise<boolean> => {
    const epoch = ++yearsEpoch.current; // every Apply supersedes a pending commit, filter-only ones included
    if (updated.requiredYears === undefined) { handleApplyAllFiltersNow(updated, null); return true; }
    const nextYears = normalizeExplicitYears(updated.requiredYears);
    if (nextYears.mode === "inherit") { handleApplyAllFiltersNow(updated, nextYears); return true; }
    return refreshYearsCapability().catch(() => false).then((ok) => {
      if (epoch !== yearsEpoch.current || activeTabRef.current !== "recommended") return false;
      if (!ok) {
        toast.info("Required-years filter is not available right now, so nothing was applied. Your choices are kept.");
        return false;
      }
      handleApplyAllFiltersNow(updated, nextYears);
      return true;
    });
  };

  const jobTabs: TopBarTab[] = [
    {
      id: "recommended",
      label: "For You",
      active: activeTab === "recommended",
      onClick: () => {
        setActiveTab("recommended");
        setPage(1);
      },
    },
    {
      id: "saved",
      label: "Saved",
      count: savedCount,
      active: activeTab === "saved" || activeTab === "liked",
      onClick: () => {
        setActiveTab("saved");
        setPage(1);
      },
    },
    {
      id: "applied",
      label: "Applied",
      count: appliedCount,
      active: activeTab === "applied",
      onClick: () => {
        setActiveTab("applied");
        setPage(1);
      },
    },
  ];

  return (
    <div className={`cm-jobs-reference ${isListView ? "cm-mobile-list" : "cm-mobile-detail"} min-h-screen bg-[#F8FAFC] text-[#0F172A] flex flex-col font-sans`}>
      {/* <GuideHeader /> replaced by unified AppIconRail / AppTopBar shell before and after login (!user) */}

      {/* Left Icon Rail (fixed 72px wide narrow / 240px expanded on desktop, bottom tab bar on mobile) */}
      <AppIconRail />

      {/* Main Content Area (offset by 72px or 240px on desktop) */}
      <div className={`flex-1 ${isExpanded ? "md:pl-[240px]" : "md:pl-[72px]"} flex flex-col min-w-0 pb-6 md:pb-0 lg:bg-slate-100 transition-[padding] duration-300 ease-[cubic-bezier(0.2,0,0,1)]`}>
        {/* Top bar for both guest and signed-in users: 56px, white, 1px bottom border */}
        <AppTopBar
          pageLabel="JOBS"
          tabs={jobTabs}
          searchValue={search}
          onSearchChange={setSearch}
          searchPlaceholder={isPro ? "Search by title or company" : "Search by title"}
          user={user}
          isPro={isPro}
          hidePlanPill
          // Mobile feed shows the same tabs (the old External carve-out went away with the tab itself).
          mobileTabs={isListView ? jobTabs : undefined}
        />
        <main
          id="main-content"
          data-testid="jobs-main-content"
          className={`flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 pt-3 sm:pt-4 space-y-3 pb-4 md:pb-32 lg:pb-12 ${isListView ? "lg:grid lg:grid-cols-[minmax(0,1fr)_316px] lg:grid-rows-[auto_1fr] lg:gap-x-8 lg:items-start lg:max-w-none" : ""}`}
        >
          {detailLoading ? (
            <div data-testid="job-detail-skeleton" className="max-w-[880px] lg:max-w-[1240px] w-full mx-auto space-y-4 animate-pulse">
              <div className="bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-6 space-y-4">
                <div className="flex items-center gap-3">
                  <div className="w-12 h-12 rounded-xl bg-slate-200" />
                  <div className="space-y-2 flex-1">
                    <div className="w-32 h-4 bg-slate-200 rounded" />
                    <div className="w-20 h-3 bg-slate-100 rounded" />
                  </div>
                </div>
                <div className="w-3/4 h-7 bg-slate-200 rounded" />
                <div className="flex gap-2 pt-2 border-t border-[#E2E8F0]">
                  <div className="w-24 h-7 bg-slate-100 rounded-full" />
                  <div className="w-28 h-7 bg-slate-100 rounded-full" />
                  <div className="w-24 h-7 bg-slate-100 rounded-full" />
                </div>
              </div>
              <div className="bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-6 space-y-3">
                <div className="w-36 h-5 bg-slate-200 rounded" />
                <div className="w-full h-4 bg-slate-100 rounded" />
                <div className="w-5/6 h-4 bg-slate-100 rounded" />
                <div className="w-4/6 h-4 bg-slate-100 rounded" />
              </div>
            </div>
          ) : detailStatus === "not-found" && !selectedJob ? (
            <div data-testid="job-not-found-state" className="bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-10 sm:p-14 text-center space-y-3 shadow-none max-w-[880px] mx-auto">
              <div className="w-12 h-12 rounded-full bg-slate-100 text-[#475569] flex items-center justify-center mx-auto">
                <AlertCircle className="w-6 h-6" />
              </div>
              <h3 className="text-base font-bold text-[#0F172A]">Job not found</h3>
              <p className="text-xs text-[#475569] max-w-sm mx-auto">
                This job posting might have been removed or the link is invalid.
              </p>
              <div className="pt-2">
                <button
                  type="button"
                  onClick={handleBackToList}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-bold transition cursor-pointer min-h-[44px]"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to all jobs</span>
                </button>
              </div>
            </div>
          ) : jobTapUpgradeOpen ? (
            /* Same full-page upgrade screen as the Radar/Tracker nav tap (owner, 5 Dec) */
            <div className="max-w-[880px] lg:max-w-[1240px] w-full mx-auto" data-testid="job-tap-upgrade-screen">
              <div className="mb-3">
                <button
                  type="button"
                  onClick={handleUpgradeBackToList}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-white ring-1 ring-[#E2E8F0] text-[#0F172A] text-xs font-bold transition cursor-pointer min-h-[44px] hover:bg-[#F1F5F9]"
                >
                  <ArrowLeft className="w-3.5 h-3.5" />
                  <span>Back to all jobs</span>
                </button>
              </div>
              <ProUpgradeScreen
                title="Unlock Full Job Details"
                subtitle="Upgrade to Career Monke Pro to see verified employer names, locations, salary ranges, match scores and official apply links."
              />
            </div>
          ) : selectedJob ? (
            /* In-place job detail swap inside the same shell */
            <div className="max-w-[880px] lg:max-w-[1240px] w-full mx-auto">
              <JobDetailView
                job={detailJob ?? selectedJob}
                candidate={candidate}
                resumeState={resumeState}
                user={user}
                isPro={isPro}
                isSaved={savedJobIds.includes(selectedJob.id)}
                isApplied={Boolean(selectedJobTrackedApp && selectedJobTrackedApp.stage !== "saved")}
                trackedStage={selectedJobTrackedApp?.stage || null}
                isUpdatingApplied={updatingAppliedJobId === selectedJob.id}
                onSave={() => handleSaveJob(selectedJob)}
                onToggleApplied={() => handleToggleApplied(selectedJob)}
                onApply={(e) => {
                  trackFunnelEvent("apply_started", { path: "/jobs" });
                  phCapture("job_apply_clicked", { jobId: selectedJob?.id });
                  if (!isPro || selectedJob?.proUnlockError) {
                    handleLockedAction(e);
                  }
                }}
                onBack={handleBackToList}
                onHide={(e) => {
                  handleHideJob(e || ({ stopPropagation: () => {} } as any), selectedJob.id);
                  handleBackToList();
                }}
                onRetryUnlock={() => handleRetryUnlock(selectedJob.id)}
                isRetryingUnlock={isRetryingUnlock}
                similarJobs={similarJobs}
                onSelectJob={(job) => {
                  void handleSelectJob(job);
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }}
                onSimilarLogoUnresolved={markLogoUnresolved}
                isExpired={detailStatus === "expired" || selectedJob.isExpired}
                onLoadCompanyProfile={handleLoadCompanyProfile}
              />
            </div>
          ) : (
            <>
              <div className="space-y-2 sm:space-y-3 lg:col-start-1">
                {/* Desktop saved-priorities banner and "Recommended uses your saved preferences" row removed (owner, 28 Nov 09:14).
                    Saved preferences stay editable: phone Filters button and the All Filters drawer open the same sheet. */}
                {user && preferences && (
                  <PreferencesSheet
                    key={user.id}
                    ownerId={user.id}
                    isOpen={preferencesOpen}
                    onClose={() => setPreferencesOpen(false)}
                    committed={preferences}
                    accountPlan={isPro ? "pro" : isProDefinitive ? "free" : "unknown"}
                    triggerRef={phoneSavedFilters ? filtersTriggerRef : preferencesTriggerRef}
                    onSave={async (next) => {
                      // Persist once; the saved-event re-reads the row, which changes the feed query key
                      // and resets pagination through the existing loader. A failure rejects to the sheet.
                      await saveUserPreferences(next, user.id);
                      toast.success("Preferences updated. Refreshing your recommendations.");
                    }}
                  />
                )}

                {/* 3. COMPACT FILTER TOOLBAR */}
                {/* Contract assertions: sticky top-[64px] z-tk-sticky Active: Clear all mobileFiltersOpen SlidersHorizontal aria-label="Sort by" */}
                <JobFilterBar
                  filters={filterValues}
                  onChange={handleFilterChange}
                  onClearAll={handleResetFilters}
                  activeCount={phoneSavedFilters ? savedPreferenceCount : activeFiltersCount}
                  hiddenCount={hiddenJobIds.length}
                  onOpenAllFilters={() => { yearsEpoch.current++; setAllFiltersDrawerOpen(true); }}
                  onOpenMobileFilters={() => (phoneSavedFilters ? setPreferencesOpen(true) : setMobileFiltersOpen(true))}
                  isMobileFiltersOpen={phoneSavedFilters ? preferencesOpen : mobileFiltersOpen}
                  mobileFiltersTriggerRef={filtersTriggerRef}
                  allFiltersTriggerRef={allFiltersTriggerRef}
                  hasConfirmedResume={hasConfirmedResume}
                  savedDisplay={savedDisplay}
                  isPro={isPro}
                />

                <AllFiltersDrawer
                  isOpen={allFiltersDrawerOpen && !isPhone}
                  onClose={() => {
                    yearsEpoch.current++; // closing/cancelling ends the session: a pending years Apply must not commit afterwards
                    setAllFiltersDrawerOpen(false);
                    allFiltersTriggerRef.current?.focus();
                  }}
                  filters={filterValues}
                  onApply={handleApplyAllFilters}
                  onResetAll={handleResetFilters}
                  activeCount={activeFiltersCount}
                  triggerRef={allFiltersTriggerRef}
                  yearsControl={{
                    ready: yearsFilterReady === true,
                    tabSupported: activeTab === "recommended",
                    checking: yearsChecking,
                    saved: preferences && (preferences.requiredYearsMin != null || preferences.requiredYearsMax != null)
                      ? { min: preferences.requiredYearsMin ?? null, max: preferences.requiredYearsMax ?? null }
                      : null,
                  }}
                  onYearsRecheck={() => { void refreshYearsCapability(); }}
                  savedPriorities={
                    savedSummary
                      ? { summary: savedSummary, onEdit: () => { yearsEpoch.current++; setAllFiltersDrawerOpen(false); setPreferencesOpen(true); } }
                      : undefined
                  }
                  isPro={isPro}
                />

                <PhoneVideoFilters
                  isOpen={mobileFiltersOpen && isPhone}
                  onClose={() => {
                    setMobileFiltersOpen(false);
                    filtersTriggerRef.current?.focus();
                  }}
                  filters={filterValues}
                  onApply={handleApplyAllFilters}
                  triggerRef={filtersTriggerRef}
                  isPro={isPro}
                />
                <MobileFilterSheet
                  isOpen={mobileFiltersOpen && !isPhone}
                  onClose={() => {
                    setMobileFiltersOpen(false);
                    filtersTriggerRef.current?.focus();
                  }}
                  filters={filterValues}
                  onApply={handleApplyAllFilters}
                  onResetAll={handleResetFilters}
                  activeCount={activeFiltersCount}
                  hiddenCount={hiddenJobIds.length}
                  hideHiddenJobs={isPhone}
                  triggerRef={filtersTriggerRef}
                />
              </div>

              {/* Jobs List Feed & Right Rail (Main Column ~1240px, Right Rail ~316px, Gap 32px on Desktop) */}
              <div className="flex flex-col lg:flex-row gap-8 items-start w-full min-w-0 lg:col-start-1">
                {/* Left Feed Column: about 1240px max on wide desktop, flex-1 */}
                <div className="w-full lg:max-w-[1240px] flex-1 space-y-3 min-w-0">
                  {loadingJobs ? (
                    /* Skeleton Loader matching layout exactly */
                    <div className="space-y-3" data-testid="jobs-skeleton-list">
                      {[1, 2, 3, 4, 5].map((i) => (
                        <div
                          key={i}
                          className="bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-5 shadow-none space-y-4"
                        >
                          <div className="flex flex-col sm:flex-row sm:items-start justify-between gap-4">
                            <div className="flex items-start gap-3.5 min-w-0 flex-1">
                              <div className="w-12 h-12 rounded-xl bg-slate-200/80 shrink-0 animate-pulse motion-reduce:animate-none" />
                              <div className="space-y-2 flex-1 min-w-0">
                                <div className="h-4 w-48 sm:w-64 bg-slate-200/80 rounded animate-pulse" />
                                <div className="h-3.5 w-32 bg-slate-100 rounded animate-pulse" />
                                <div className="flex flex-wrap gap-1.5 pt-1">
                                  <div className="h-5 w-20 bg-slate-100 rounded-full" />
                                  <div className="h-5 w-16 bg-slate-100 rounded-full" />
                                  <div className="h-5 w-24 bg-slate-100 rounded-full" />
                                </div>
                              </div>
                            </div>
                            <div className="w-44 h-28 rounded-[16px] bg-slate-100 shrink-0 hidden sm:block animate-pulse" />
                          </div>
                          <div className="flex items-center justify-between pt-3 border-t border-[#E2E8F0]">
                            <div className="w-10 h-10 rounded-full bg-slate-100 animate-pulse" />
                            <div className="w-24 h-10 rounded-full bg-slate-200/80 animate-pulse" />
                          </div>
                        </div>
                      ))}
                    </div>
                  ) : showsDegradedFeedState(activeTab, isDegraded) ? (
                    /* Degraded / HTTP 503 error state */
                    <div data-testid="search-degraded-state" className="bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-6 sm:p-14 text-center space-y-3 shadow-none">
                      <div className="w-12 h-12 rounded-full bg-amber-50 text-amber-600 flex items-center justify-center mx-auto">
                        <AlertCircle className="w-6 h-6" />
                      </div>
                      <h3 className="text-base font-bold text-[#0F172A]">Couldn&apos;t load jobs</h3>
                      <p className="text-xs text-[#475569] max-w-sm mx-auto">
                        We encountered a temporary issue querying the jobs directory. Please try again.
                      </p>
                      <div className="pt-2">
                        <button
                          type="button"
                          onClick={() => {
                            setIsDegraded(false);
                            setLoadingJobs(true);
                            setRetryNonce((n) => n + 1);
                          }}
                          className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-bold transition cursor-pointer min-h-[44px]"
                        >
                          <RotateCcw className="w-3.5 h-3.5" />
                          <span>Retry</span>
                        </button>
                      </div>
                    </div>
                  ) : displayedJobs.length === 0 && !(canLoadMore && (loadingMore || loadMoreError || autoLoadPaused || logoHidAny)) ? (
                    /* With zero cards but a running, failed or paused continuation, the list branch below renders
                       its tail (loading, Retry or Load More) instead of an empty state that would hide recovery. */
                    /* Empty state distinguishing no saved vs filtered vs no applied */
                    <div className="bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-6 sm:p-14 text-center space-y-3 shadow-none">
                      <div className="w-12 h-12 rounded-full bg-[#F1F5F9] text-[#475569] flex items-center justify-center mx-auto">
                        {activeTab === "saved" || activeTab === "liked" ? (
                          <Heart className="w-6 h-6 text-[#475569]" />
                        ) : activeTab === "applied" ? (
                          <Briefcase className="w-6 h-6 text-[#475569]" />
                        ) : (
                          <Search className="w-6 h-6" />
                        )}
                      </div>
                      <h3 className="text-base font-bold text-[#0F172A]">
                        {effectiveViewHiddenJobs
                          ? "No hidden positions"
                          : (activeTab === "saved" || activeTab === "liked")
                          ? savedCount === 0
                            ? "No saved jobs yet"
                            : "No saved jobs match your active filters"
                          : activeTab === "applied"
                          ? appliedCount === 0
                            ? "No tracked applications yet"
                            : "No applied jobs match your active filters"
                          : hasActiveFilters
                          ? "No positions match your active filters"
                          : "No positions currently found"}
                      </h3>
                      <p className="text-xs text-[#475569] max-w-sm mx-auto">
                        {effectiveViewHiddenJobs
                          ? "Positions you hide from the feed will appear here so you can unhide them anytime."
                          : (activeTab === "saved" || activeTab === "liked")
                          ? savedCount === 0
                            ? "Save roles you're interested in by clicking the bookmark/heart icon on any job card to review them later."
                            : "Try clearing or broadening your filters to view all your saved roles."
                          : activeTab === "applied"
                          ? appliedCount === 0
                            ? "Mark jobs as applied to track interview stages, application dates, and notes in one place."
                            : "Try clearing or broadening your filters to view all your applied positions."
                          : hasActiveFilters
                          ? "Try adjusting your search keyword, work model, or level filters to view more opportunities."
                          : "We refresh verified career site postings regularly. Try checking back shortly."}
                      </p>
                      {hasActiveFilters && (
                        <div className="pt-2">
                          <button
                            type="button"
                            onClick={handleResetFilters}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#F1F5F9] hover:bg-[#E2E8F0] text-[#0F172A] text-xs font-bold transition cursor-pointer min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
                          >
                            <RotateCcw className="w-3.5 h-3.5 text-[#2563EB]" />
                            <span>Reset active filters</span>
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    /* Job Cards List (Single column, 12px gap) */
                    <div className="space-y-3">
                      {appliedEligibility && appliedEligibility.countries && appliedEligibility.countries.length > 0 && (
                        <div className="text-xs text-[#64748B] px-1 py-0.5" data-testid="eligibility-banner">
                          {/* No number: appliedEligibility.filteredOut is a page or scan drop, not a corpus count
                              (the search route sets it from the served page and from the scanned candidates), so a
                              "N hidden" here claimed a corpus total it never had. The sentence alone is true. */}
                          Showing jobs eligible in {appliedEligibility.countries.join(", ")} (+ worldwide remote)
                        </div>
                      )}
                      {displayedJobs.map((job, index) => {
                        const isSaved = savedJobIds.includes(job.id);
                        const staggerDelay = Math.min(index * 0.03, 0.3);
                        const diagnostics = cardDiagnosticsMap.get(job.id) ?? getJobDiagnostics(job, candidate);
                        const matchScore = getJobMatchScore(job, candidate, isPro, Boolean(user));
                        const cardZeroSkills = Boolean(diagnostics && diagnostics.matchedSkills && diagnostics.matchedSkills.length === 0);
                        const isRecent = Boolean(job.postedAt && isPostedUnder24Hours(job.postedAt) && isEarlyApplicant(job));
                        const postedRelative = arrivalAgeLabel(job.firstSeenAt) || null;
                        const companyPills = getCompanyTagPills(job.category);
                        const locInfo = parseJobLocation(job.location);
                        const jobLevel = inferJobLevel(job.title);
                        const formattedJobType = formatJobType(job.type);

                        return (
                          <motion.article
                            key={job.id}
                            data-testid="job-card"
                            data-job-id={job.id}
                            data-tour={index === 0 ? "tour-job-details" : undefined}
                            initial={shouldReduceMotion ? false : { opacity: 0, y: 10 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={
                              shouldReduceMotion
                                ? { duration: 0.01 }
                                : { duration: 0.22, delay: staggerDelay, ease: [0.22, 1, 0.36, 1] }
                            }
                            onClick={() => handleSelectJob(job)}
                            tabIndex={0}
                            onKeyDown={(e) => {
                              if (e.key === "Enter" && e.target === e.currentTarget) {
                                handleSelectJob(job);
                              }
                            }}
                            className="group bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-4 shadow-none transition-[box-shadow,border-color] duration-200 hover:ring-[#93C5FD] focus:ring-2 focus:ring-[#93C5FD] focus:outline-none cursor-pointer min-h-fit"
                          >
                            <JobCardContent
                              job={job}
                              index={index}
                              isPro={isPro}
                              locationVisible={isPro}
                              salaryVisible={isPro}
                              isSaved={isSaved}
                              matchScore={matchScore}
                              cardZeroSkills={cardZeroSkills}
                              isRecent={isRecent}
                              postedRelative={postedRelative}
                              companyPills={companyPills}
                              locInfo={locInfo}
                              jobLevel={jobLevel}
                              formattedJobType={formattedJobType}
                              getTagColorClass={getTagColorClass}
                              formatRelativeTime={arrivalAgeLabel}
                              handleHideJob={handleHideJob}
                              isHidden={hiddenJobIds.includes(job.id)}
                              handleUnhideJob={handleUnhideJob}
                              handleToggleApplied={handleToggleApplied}
                              handleSaveJob={handleSaveJob}
                              handleSelectJob={handleSelectJob}
                              handleLockedAction={handleLockedAction}
                              onLogoUnresolved={() => markLogoUnresolved(job.id)}
                            />
                          </motion.article>
                        );
                      })}

                      {/* Load More Pagination: strictly scoped to tabs with active server-side pagination.
                          Scrolling auto-loads via the sentinel; a button appears only for error or paused recovery. */}
                      {canLoadMore && (
                        // overflow-anchor:none: otherwise scroll anchoring keeps this block in view as cards are
                        // inserted above it, the sentinel stays visible and pages chain-load.
                        <div className="pt-4 text-center [overflow-anchor:none]" aria-live="polite">
                          <div ref={loadMoreSentinelRef} data-testid="jobs-load-more-sentinel" aria-hidden="true" />
                          {loadMoreError && (
                            <p className="text-xs text-[#B91C1C] pb-2" role="alert">Couldn&apos;t load more jobs.</p>
                          )}
                          {loadingMore && <p className="text-xs text-[#475569] py-3" role="status">Loading Positions...</p>}
                          {(isPhone ? !loadingMore : (loadMoreError || autoLoadPaused || hiddenFetchCapped)) && (
                            <button
                              type="button"
                              onClick={handleLoadMoreClick}
                              disabled={loadingMore}
                              className="px-6 py-3 rounded-xl border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[#0F172A] text-xs font-bold transition shadow-none cursor-pointer disabled:opacity-60 min-h-[44px]"
                            >
                              {loadMoreError ? "Retry" : "Load More Verified Positions"}
                            </button>
                          )}
                        </div>
                      )}
                      {activeTab === "recommended" && !canLoadMore && (isPhone ? (!loadingJobs && !isDegraded && displayedJobs.length > 0) : page > 1) && (
                        <p data-testid="jobs-list-end" className="pt-4 text-center text-xs text-[#475569]">
                          {isPhone ? "You've reached the end of this recommended list for your current search and filters." : "You've reached the end of this list."}
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {/* Right Rail Column: about 316px, sticky, hidden on mobile */}
              </div>
              {/* Right panel (desktop >=1024px only): continuous white surface, listing-only content.
                  Hidden below lg, so moving it out of the list row cannot change mobile/tablet. */}
              <aside
                aria-label="Listing summary"
                data-testid="jobs-right-panel"
                className="hidden lg:block lg:col-start-2 lg:row-start-1 lg:row-span-2 lg:self-stretch bg-white border-l border-[#E2E8F0] lg:-mr-8 lg:!-mt-4 lg:-mb-12 lg:min-h-[calc(100vh-56px)]"
              >
                <div className="sticky top-14 p-4 space-y-3 max-h-[calc(100vh-56px)] overflow-y-auto">
                  {/* User Profile & Subscription Card (signed-in only) */}
                  {user && (
                    <div className="bg-white rounded-[16px] border border-[#E2E8F0] p-4 space-y-3" data-testid="sidebar-user-card">
                      <div className="flex items-center justify-between gap-2.5">
                        <div className="flex items-center gap-2.5 min-w-0 flex-1">
                          <div className="w-8 h-8 rounded-full bg-[#2563EB] text-white font-bold text-xs flex items-center justify-center shrink-0 shadow-xs">
                            {user.email ? user.email.slice(0, 1).toUpperCase() : "U"}
                          </div>
                          <div className="min-w-0 flex-1">
                            <p className="font-bold text-sm text-[#0F172A] truncate">
                              {((user.user_metadata?.full_name as string) ||
                                (user.user_metadata?.name as string) ||
                                (candidate?.name as string) ||
                                (user.email ? user.email.split("@")[0] : "Candidate")).replace(/^\w/, (c) => c.toUpperCase())}
                            </p>
                          </div>
                        </div>
                        {isProDefinitive ? (
                          <span
                            data-testid="sidebar-plan-badge"
                            className={`px-2 py-0.5 rounded text-[11px] font-semibold shrink-0 ${
                              isPro
                                ? "bg-[#EFF6FF] text-[#1E40AF] border border-[#BFDBFE]"
                                : "bg-slate-100 text-[#475569] border border-slate-200"
                            }`}
                          >
                            {isPro ? "Pro" : "Free"}
                          </span>
                        ) : (
                          <span
                            data-testid="sidebar-plan-badge"
                            className="w-10 h-5 rounded bg-slate-100 animate-pulse shrink-0 border border-slate-200"
                            aria-hidden="true"
                          />
                        )}
                      </div>
                      <div className="border-b border-[#E2E8F0]" />
                    </div>
                  )}

                  {/* Current filter summary, derived from the live filter state */}
                  <section className="space-y-2" data-testid="current-filter-summary" aria-labelledby="current-filters-title">
                    <div className="flex items-center justify-between">
                      <h3 id="current-filters-title" className="font-bold text-sm text-[#0F172A]">Current filters</h3>
                      {currentFilterRows.length > 0 && (
                        <button
                          type="button"
                          onClick={handleResetFilters}
                          className="text-xs font-semibold text-[#2563EB] hover:underline cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] rounded"
                        >
                          Clear all
                        </button>
                      )}
                    </div>
                    {currentFilterRows.length === 0 && savedFilterRows.length === 0 ? (
                      <p className="text-xs text-[#475569]">No filters applied. Showing all listings in this tab.</p>
                    ) : (
                      <dl className="space-y-1.5 text-xs">
                        {currentFilterRows.map(([label, value]) => (
                          <div key={label} className="flex items-start justify-between gap-3">
                            <dt className="text-[#475569] shrink-0">{label}</dt>
                            <dd className="font-semibold text-[#0F172A] text-right truncate" title={value}>{value}</dd>
                          </div>
                        ))}
                        {savedFilterRows.map(([label, value]) => (
                          <div key={label} className="flex items-start justify-between gap-3">
                            <dt className="text-[#475569] shrink-0" title="From your saved preferences. It ranks your results; confirm it on the filter bar to filter strictly.">{label}</dt>
                            <dd className="font-semibold text-[#0F172A] text-right truncate" title={value}>{value}</dd>
                          </div>
                        ))}
                      </dl>
                    )}
                  </section>

                  {suggestedSearches && suggestedSearches.length > 0 && (
                  <>
                  <div className="border-b border-[#E2E8F0]" />

                  {/* Live suggestions (signed-in: saved roles first, else biggest live categories); each applies its real category filter and had results when served */}
                  <section className="space-y-2" aria-labelledby="suggested-searches-title">
                    <h3 id="suggested-searches-title" className="font-bold text-sm text-[#0F172A]">Suggested Searches</h3>
                    <div className="space-y-1.5">
                      {suggestedSearches.map((preset) => {
                        const isActive = search === preset.search || (preset.category && selectedCategory === preset.category);
                        return (
                          <button
                            key={preset.name}
                            type="button"
                            onClick={() => handleApplySavedFilter(preset)}
                            className={`w-full text-left p-2.5 rounded-xl text-xs font-medium transition cursor-pointer flex items-center gap-2.5 ${
                              isActive ? "bg-blue-50 text-[#1E3A8A] font-bold" : "hover:bg-slate-50 text-slate-700"
                            }`}
                          >
                            <span className={`w-1 h-5 rounded-full shrink-0 ${isActive ? "bg-[#2563EB]" : "bg-emerald-500"}`} />
                            <span className="truncate">{preset.name}</span>
                          </button>
                        );
                      })}
                    </div>
                  </section>
                  </>
                  )}

                  <div className="border-b border-[#E2E8F0]" />

                  <section className="space-y-1.5 text-xs text-[#475569]" aria-labelledby="listing-help-title">
                    <h3 id="listing-help-title" className="font-bold text-sm text-[#0F172A]">Using this list</h3>
                    <p>Use All Filters to narrow by location, job type and work model.</p>
                    <p>Open a job to read its listed requirements before you apply.</p>
                  </section>
                </div>
              </aside>
            </>
          )}
        </main>
      </div>


      {/* Paywall Modal */}
      <PaywallModal
        open={isPaywallOpen}
        onOpenChange={setIsPaywallOpen}
        user={user}
        featureTitle="Unlock Company Names & Application Links"
      />

      {isDesktop && (
        <>
          <FirstJobsWelcome
            isOpen={welcomeOpen}
            onClose={() => finishWelcome(null)}
            onConfirm={(levels) => finishWelcome(levels)}
            recommendedCount={welcomeRecommendedCount({ isDegraded, logoHidAny, totalCount, totalCountScope, loaded: liveJobs.length })}
            initialLevels={selectedLevel}
            savedExperienceLevel={preferences?.experienceLevel}
          />
          <JobsProductTour isActive={tourActive && !welcomeOpen} onComplete={endTour} onExit={endTour} />
        </>
      )}
    </div>
  );
}

function JobsPageFallback() {
  return (
    <div className="min-h-screen bg-[#F8FAFC] text-[#0F172A] flex flex-col font-sans">
      <div className="flex-1 max-w-[880px] w-full mx-auto px-4 sm:px-6 py-6 space-y-4">
        <div className="h-8 w-48 bg-slate-200/80 rounded-lg animate-pulse" />
        <div className="h-14 w-full bg-white rounded-xl border border-slate-200 animate-pulse" />
        <div className="space-y-3" data-testid="jobs-skeleton-list">
          {[1, 2, 3].map((i) => (
            <div key={i} className="h-40 bg-white rounded-[16px] border border-[#E2E8F0] animate-pulse" />
          ))}
        </div>
      </div>
    </div>
  );
}

export default function JobsPage() {
  return (
    <Suspense fallback={<JobsPageFallback />}>
      <JobsPageInner />
    </Suspense>
  );
}
