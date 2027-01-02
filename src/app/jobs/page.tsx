"use client";

import { CANONICAL_CATEGORIES, resolveCategorySlug } from "@/lib/taxonomy";
import { resolveFeedCountry } from "@/lib/jobs/feedCountry";
import { shouldShowUpgradeOnTap } from "@/lib/jobs/tapEntitlement";
import { isTextFieldEventTarget } from "@/lib/dom/closestEventTarget";
import { readFeedSnapshot, saveFeedSnapshot } from "@/lib/jobs/feedBackRestore";
import React, { useState, useMemo, useCallback, useEffect, useLayoutEffect, useRef, Suspense, startTransition } from "react";
import { listedCardRows } from "@/lib/jobs/openingsByCard";
import dynamic from "next/dynamic";
import { usePathname, useRouter } from "next/navigation";
import { motion, useReducedMotion } from "motion/react";
import { consumeOnboardingReplaced } from "@/lib/auth/onboardingReplaced";
import { getLiveJobs, getLiveJobById, readLiveJobById, keepSameJobLogoIdentity, LatestJobSelectionGate, LiveJob, isEarlyApplicant, capJobsPerCompany, similarJobsFor, raisesDegradedNotice, type GetJobsResult } from "@/lib/jobs/service";
import { countryEqualityFromCapabilities } from "@/lib/jobs/countryEqualityCapability";
import { useProUnlockOnEntitlement } from "./useProUnlockOnEntitlement";
import { getAuthUser, getUserPreferences, saveUserPreferences } from "@/lib/auth/session";
import { dateWindowPatch, effectiveDateWindow } from "@/lib/jobs/dateWindowSave";
import { dateWindowClearedByReader, savedDateWindowFor } from "@/lib/preferences/feedConstraints";
import { createClient } from "@/lib/supabase/client";
import { candidateProfileReadFailed, getCandidateProfile } from "@/lib/resume/storage";
import { fetchOnboardingResumePresence, resumeStateFrom } from "@/lib/resume/presence";
import { CandidateProfile } from "@/lib/resume/types";
import { UserPreferences } from "@/lib/auth/types";
import { trackedTitle, TrackedApplication } from "@/lib/tracker/types";
import {
  addApplicationToTracker,
  deleteApplicationFromTracker,
  getTrackedApplications,
  readTrackedApplications,
  removeApplicationFromTracker,
  updateApplicationStage,
  quickTrackJob,
  isMatchingTrackerJob,
} from "@/lib/tracker/storage";
import { getProAccessStatus } from "@/lib/billing/subscription";
import AppIconRail, { NavPrefetchOnIdle } from "@/components/shell/AppIconRail";
import { useSidebarMode } from "@/lib/sidebar";
import AppTopBar, { TopBarTab } from "@/components/shell/AppTopBar";
import "./mobile-reference.css";
import JobDetailView, { type ResumeState } from "@/components/jobs/JobDetailView";
import JobFilterBar, { JobFilterValues } from "@/components/jobs/JobFilterBar";
import AllFiltersDrawer from "@/components/jobs/AllFiltersDrawer";
import { isJobEligible } from "@/lib/jobs/eligibility";
import MobileFilterSheet from "@/components/jobs/MobileFilterSheet";
import PhoneVideoFilters from "@/components/jobs/PhoneVideoFilters";
import PreferencesSheet from "@/components/jobs/PreferencesSheet";
import JobCardContent from "@/components/jobs/JobCardContent";
import FeedRowBoundary from "@/components/jobs/FeedRowBoundary";
import { welcomeRecommendedCount } from "@/lib/companies/logoDisplayPolicy";
import { trackFilterChanged } from "@/lib/analytics/filters";
import { phCapture } from "@/lib/analytics/posthog";

import { jobMatchesExperience } from "@/lib/jobs/leanList";
import { recommendedRowTier, shouldApplyRecommendedRanking, displayMatchScore } from "@/lib/matcher/scoring";
import { compareByPostedAtDesc } from "@/lib/jobs/pageOrder";
import { openRowsFirst } from "@/lib/jobs/openRows";
import { orderByExactCategory, splitByExactCategory } from "@/lib/jobs/exactCategory";
import { cardMatchScore } from "@/lib/matcher/displayScore";
import { detailJobForEntitlement, matchScoreSnapshot, reconcileFeedWithDetail, rememberMatchScores } from "@/lib/matcher/scoreCache";
import { computeDetailRequirementChecks } from "@/lib/matcher/detailRequirementChecks";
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
import { categoryPickLabel } from "@/lib/jobs/jobFunctions";
import { reportClientError } from "@/components/monitoring/GlobalErrorReporter";
import { reportNonDeadlineDegradedAnswer } from "@/app/jobs/degradedServeReport";
import {
  DATE_POSTED_FILTER_LABELS,
  JOB_TYPE_FILTER_LABELS,
  SOURCE_TYPE_FILTER_LABELS,
  WORK_MODEL_FILTER_LABELS,
  filterValueLabel,
  filterValuesLabel,
  salaryFloorLabel,
} from "@/lib/jobs/filterValueLabels";
import { floorCurrencyFromRequest } from "@/lib/salary/floorCurrency";
import FirstJobsWelcome from "@/components/jobs/FirstJobsWelcome";
import { isRemoteOnlyWorkModel, matchesJobTypeFilter, matchesWorkModelFilter } from "@/lib/jobs/jobFilters";
import { appendPage, createNextPageLoader, FEED_PAGE_SIZE, isStalledCursor, nextContinuation, nextRefillTarget, PREFETCH_PAGES, refillEscapeAllowed, refillTarget, type PageLoadOutcome } from "@/lib/jobs/pagination";
import { mergeRelaxedLabels, passesFilter } from "@/lib/jobs/relaxedRow";
import { locationAdmitsRow, resolvePlaceCountryCode } from "@/lib/jobs/locationFilter";
/** Pages a single reader gesture may pull beyond the lookahead while the feed keeps yielding rows. */
const PAGE_GESTURE_CEILING = 6;
// How long a loader may hold the tail control back before the reader gets a way forward anyway.
const TAIL_WAIT_MS = 8000;
import { datePostedCutoff, savedFeedConstraintsEnforced } from "@/lib/preferences/feedConstraints";
import { COMPANY_CATEGORY_LABELS, normalizeCompanyTypes } from "@/lib/preferences/advancedFilters";
import { INDUSTRY_LABELS, normalizeIndustryIds, type IndustryId } from "@/lib/companies/industryTaxonomy";
import type { CompanyCategoryId } from "@/lib/preferences/advancedFilters";
import { useRequiredYearsCapability } from "@/lib/jobs/useRequiredYearsCapability";
import { INHERIT_YEARS, explicitYearsKey, normalizeExplicitYears, yearsFromUrlParam, yearsToUrlParam, type ExplicitYears } from "@/lib/jobs/requiredYears";
import { showsDegradedFeedState } from "@/lib/jobs/degradedVisibility";
import FeedDegradedNotice from "@/components/jobs/FeedDegradedNotice";
import {
  DEADLINE_EMPTY_SENTENCE,
  feedFailureSentence,
  isBadRequest,
  isJobFunctionFilterConflict,
  isDeadlineEmpty,
  isDeadlineReadTimeout,
  isPoolTimeoutEmpty,
  POOL_TIMEOUT_EMPTY_SENTENCE,
  type FeedFailureReason,
} from "@/lib/jobs/feedFailureReason";
import { useSecondsUntil } from "@/lib/ui/useSecondsUntil";
import { FEED_BOOTSTRAP_GATE_MS, FEED_STALL_DEADLINE_MS, TIER_SETTLE_RACE_MS } from "@/lib/jobs/feedBootstrapGate";
/** How far down the page a reader can be and still have the list replaced under them without losing their place. */
const FEED_RECONCILE_TOP_PX = 120;

/**
 * How long a short fallback page waits before it re-asks once, when the server named no wait of its own.
 *
 * Owner report, 26 Dec: the first load of a cold session served three cards and stayed on them. The ranked pool is
 * warm within seconds of the request that missed it, so this is a short wait rather than the reader's problem; the
 * "Try again" control stays for the case where it is not.
 */
const FEED_SHORT_FALLBACK_REFILL_MS = 4000;
import { activeFilterGroupCount, activeFilterLabels, emptyStateAdvice } from "@/lib/jobs/activeFilterCount";
import { filtersLocked } from "@/lib/jobs/filterLock";
import { arrivalAgeLabel, arrivalFooterLabel } from "@/lib/jobs/cardAge";
import { savedControlDisplay, savedPrioritiesSummary, SAVED_CONTROL_KEYS, type SavedControlKey } from "@/lib/preferences/savedControlDisplay";
import { salaryFloorAfterSave, savedSalaryFloorSeed } from "@/lib/preferences/salaryFloorSeed";
import { visibleFeedKey } from "@/lib/jobs/feedVisibleKey";
import { feedRequestIdentity } from "@/lib/jobs/feedRequestIdentity";
import JobsProductTour from "@/components/jobs/JobsProductTour";
import {
  POST_DEMO_DECISION_CEILING_MS,
  isPostOnboardingDemoDismissed,
  keepDemoPool,
  markPostOnboardingDemoSeen,
  postDemoOwnsFirstTour,
  resolvePostDemoGateFromPage,
  resolvePostDemoOwner,
  shouldRunPostOnboardingDemo,
} from "@/lib/demo/postOnboardingDemo";
import { DemoFunnelProvider } from "@/components/demo/DemoFunnelContext";
import { rateLimitedNotice, useDemoFeed } from "@/components/demo/useDemoFeed";
import {
  DEMO_CATEGORY_COOKIE,
  DEMO_DEFAULT_CATEGORY,
  clearDemoWindowMarker,
  demoCategoryOrDefault,
  demoCategoryPick,
  hasDemoWindowMarker,
  readCookieValue,
  writeDemoCategoryCookie,
} from "@/lib/demo/demoCategoryCookie";
import {
  DEMO_FLAGS_OFF,
  DEMO_MARKER_PARAM,
  DEMO_MARKER_VALUE,
  DEMO_ROUTE,
  DEMO_TOUR_DONE_KEY,
  demoCategoryHref,
  demoExitHref,
  demoGuestSignupHref,
  demoFlagsFor,
  demoReturnHref,
  hasDemoTourBeenSeenThisSession,
  markDemoTourSeenThisSession,
  isDemoRoute,
  markDemoSeen,
  markDemoTourDismissed,
  parseDemoQuery,
  resolveDemoArrival,
  type DemoEntry,
  type DemoFlags,
  type DemoPhase,
} from "@/lib/demo/demoFunnel";
import JobFunctionPicker, { type CategoryTier } from "@/components/jobs/JobFunctionPicker";
import {
  consumeFirstRunMarker,
  isTourDismissed,
  markTourDismissed,
  shouldShowFirstJobsWelcome,
} from "@/lib/onboarding/firstJobsExperience";


// Handed to the All Filters drawer while the capability answer is not known (in flight or failed): every control that
// depends on it is then offered as unavailable, so the drawer never reads a stale yes.
const NO_CAPABILITIES = { industryFilter: false, companyTypeFilter: false, titleExclusions: false, excludedSkillsFilter: false, preferredSkillsRanking: false } as const;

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
      title: trackedTitle(app) || fullJob.title,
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
    title: trackedTitle(app) || "Position Title Unavailable",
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

/**
 * The card's one label, from the taxonomy, or nothing at all.
 *
 * Owner, 24 Dec 2026: "accuracy badhaoo ek dam" - and the card he photographed said "QA Testing" on a regulatory
 * affairs role in a Healthcare feed. The label came from `job.category`, the legacy 23-value column, split on `·` or
 * `,` and title-cased, so every card on the site carried a classifier label that had been replaced.
 *
 * This reads the row's taxonomy SECTION instead, which is what the taxonomy actually files the job under. It never
 * falls back to `category`: a row with no section prints no label, because a missing label reads as "not known" and a
 * wrong one reads as a fact.
 *
 * The chain is section -> taxonomy category -> nothing. Both are taxonomy values, so both are accurate; the category is
 * the coarser one and it lifts the labelled share from 54.4% to 66.8% (SQL lane, 24 Dec). The remaining third is
 * genuinely unclassified and prints no label.
 *
 * The pill is NOT a fallback even though the taxonomy has one: `job_function_pill` is not a column on `jobs` (it is a
 * per-title row in `public.job_function_pill_map`) and a feed read does not join it.
 *
 * The second argument is `job.jobFunctionCategory` - the TAXONOMY column. Never `job.category`, which is the legacy
 * 23-value classifier and is the bug this replaced.
 *
 * 29 Dec 2026 update to the 24 Dec rule above. On /jobs?category=ai, the chip said "AI & Machine Learning"
 * while sectionless cards said "Software/Internet/AI". Keep the section first. Only categorySource === "rules"
 * permits a canonical name for a specific stored category before the taxonomy category. Never print the raw
 * category. "other", unknown slugs and legacy rows keep the original fallback chain on both layouts.
 */
function getCardLabelPills(
  section?: string | null,
  taxonomyCategory?: string | null,
  category?: string | null,
  categorySource?: string | null,
): string[] {
  const pick = (v?: string | null) => (typeof v === "string" ? v.trim() : "");
  const sectionLabel = pick(section);
  if (sectionLabel) return [sectionLabel];
  if (categorySource === "rules" && category && category !== "other") {
    const slug = resolveCategorySlug(category);
    const name = CANONICAL_CATEGORIES.find((c) => c.slug === slug)?.name;
    if (name) return [name];
  }
  const label = pick(taxonomyCategory);
  return label ? [label] : [];
}

// Card score: the same displayMatchScore contract as the detail header and Match Insights.
/**
 * The card's gates live in jobMatchScore (src/lib/matcher/displayScore.ts), shared with the tracker badge so the two
 * surfaces cannot print different numbers for the same job.
 *
 * Owner decision, 12 Dec: the card prints only a server score. It used to fall back to a browser-computed fit estimate
 * when a row carried none, which is a different formula from the one the feed is ordered by, so a card could print a
 * number the sort never used and sit below a lower-scored one. No number is the honest answer there, and it is also the
 * prompt a signed-in user without a resume needs. The detail view keeps its fallback.
 */
function getJobMatchScore(job: LiveJob, candidate: CandidateProfile | null, isPro: boolean, signedIn = true): number | null {
  return cardMatchScore(job, candidate, isPro, signedIn);
}

/** How long the bootstrap waits before re-reading a session the browser is still holding. */
const AUTH_GATE_RETRY_MS = 800;

/**
 * How long the top bar stays unresolved while the browser holds a session the page cannot read yet.
 *
 * The read answers null on a cold load while the cookie restore is still in flight, and the retry above only buys 800ms;
 * after that the page used to declare the session resolved with a null user and paint "Log in / Get started" over a live
 * session until the auth event landed (CM item 3, 20 Dec 2026, seen at 1.6s on 6d14ee70). This bounds the wait so a
 * stale cookie can never leave the bar with no way in: past it the bar settles as a guest.
 */
const AUTH_PENDING_GRACE_MS = 5000;

/**
 * True when the browser still holds a Supabase session, even if the client could not read it this instant.
 *
 * The auth read can answer null for a signed-in reader: the cookie restore on a cold navigation, a token
 * refresh in flight, or the 5s getUser timeout. That answer is not evidence of a guest, and this is the
 * check that keeps the page from treating it as one.
 */
function hasStoredSession(): boolean {
  if (typeof window === "undefined") return false;
  try {
    if (/(^|;\s*)sb-[^=;]*-auth-token(\.\d+)?=/.test(document.cookie)) return true;
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (key && key.startsWith("sb-") && key.includes("-auth-token")) return true;
    }
  } catch {
    return false;
  }
  return false;
}


/** The first laid-out job card still on screen and its viewport offset, or null when none is. */
function readScrollAnchor(): { id: string; top: number } | null {
  for (const el of Array.from(document.querySelectorAll<HTMLElement>("[data-job-id]"))) {
    const rect = el.getBoundingClientRect();
    if (rect.height > 0 && rect.bottom > 0) return { id: el.dataset.jobId as string, top: rect.top };
  }
  return null;
}

// Parent, 10 Dec (#1528): upper bound on the /jobs mount context. Env override is for tests, like the recommended
// route's query budget; prod never sets it.
const CONTEXT_BOOTSTRAP_CAP_MS = Math.max(200, parseInt(process.env.JOBS_CONTEXT_CAP_MS || "6000", 10) || 6000);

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
  const [isPhone, setIsPhone] = useState(false);
  useEffect(() => {
    const mq = window.matchMedia("(max-width: 639px)");
    const update = () => setIsPhone(mq.matches);
    update();
    mq.addEventListener?.("change", update);
    return () => mq.removeEventListener?.("change", update);
  }, []);
  /**
   * A sheet belongs to the width it was opened at.
   *
   * Main, 19 Dec 2026, from the queue note "phone-sheet breakpoint unmount": a sheet left open when the viewport crosses
   * the breakpoint must CLOSE, not hand the same open flag to the other width's instance. Both instances are keyed on
   * that one flag - `PhoneVideoFilters isOpen={mobileFiltersOpen && isPhone}` and `MobileFilterSheet
   * isOpen={mobileFiltersOpen && !isPhone}` - so without this the reader who opened the phone sheet and then widened the
   * window is left inside a sheet they never opened at that width, and its overlay keeps their next tap. Reproduced in
   * sheetBreakpointUnmount.test.tsx: one dialog still open after the crossing, where the reader should be back on the
   * list. The desktop "All Filters" drawer is a different control and a different flag, so it is untouched by this.
   */
  const phoneWidthRef = useRef(isPhone);
  useEffect(() => {
    if (phoneWidthRef.current === isPhone) return;
    phoneWidthRef.current = isPhone;
    setMobileFiltersOpen(false);
  }, [isPhone]);

  // Search & Filter state
  const [search, setSearch] = useState("");
  const [debouncedSearch, setDebouncedSearch] = useState("");
  const [selectedCategory, setSelectedCategory] = useState("");
  // The category the cookie seeded on this visit, if it did (SPEC 20). The drawer names it as coming from setup, and
  // the label stops applying the moment the reader picks something else.
  const [categoryFromSetup, setCategoryFromSetup] = useState("");
  /**
   * Job function for the phone sheet (18 Dec structure: category, section, pill). Empty strings mean unset, so every request built
   * before this existed is unchanged. A pill is always sent with its section, so a pill that no longer exists
   * degrades to its section through the API's relaxation ladder rather than to an empty list.
   */
  const [selectedJobFunction, setSelectedJobFunction] = useState<{ category: string; section: string; pill: string }>({
    category: "",
    section: "",
    pill: "",
  });
  const [selectedLocation, setSelectedLocation] = useState("");
  const [selectedLevel, setSelectedLevel] = useState("");
  const [selectedJobType, setSelectedJobType] = useState("");
  const [selectedDatePosted, setSelectedDatePosted] = useState("");
  const [selectedCountryCode, setSelectedCountryCode] = useState("");
  // The server's country equality rule, so this bundle's own jobs_public pool applies the same one the route
  // does. A ref, not state: it must not re-run the feed effect when the answer lands.
  const countryEqualityRef = useRef<boolean | undefined>(undefined);
  useEffect(() => {
    let alive = true;
    void countryEqualityFromCapabilities().then((v) => { if (alive && typeof v === "boolean") countryEqualityRef.current = v; });
    return () => { alive = false; };
  }, []);
  const [selectedExperience, setSelectedExperience] = useState("");
  const [selectedWorkModel, setSelectedWorkModel] = useState("");
  // One filter, one value, two controls (main, 29 Dec 2026): the remote toggle and the work-model select are the same
  // filter, so they read and write the same state. Before this they were two booleans, and the address bar wrote both
  // spellings - /jobs?remote=true&workModel=remote - which is one filter under two names.
  // The toggle turning off clears the model only when the model IS "remote": it must not wipe a hybrid or on-site
  // choice the select is showing.
  const remoteOnly = isRemoteOnlyWorkModel(selectedWorkModel);
  const setRemoteOnly = (next: boolean) => {
    setSelectedWorkModel((current) => (next ? "remote" : isRemoteOnlyWorkModel(current) ? "" : current));
  };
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
  const { ready: yearsFilterReady, checking: yearsChecking, capabilities: serverCapabilities, refresh: refreshYearsCapability } = useRequiredYearsCapability();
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
      void refreshYearsCapability({ fresh: true }); // a different identity: the previous answer belongs to the old one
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
  const [sessionFiltersReset, setSessionFiltersReset] = useState(false);
  // Set when the reader clears or replaces the category on the bar this visit. The category the demo's step recorded
  // (:1310) is a state-only default, dismissed the same way a saved country is (dismissedSaved): a reload brings it
  // back, exactly as it brings a dismissed saved country back.
  const categoryClearedRef = useRef(false);
  // A saved value the reader removed has to reach the query as an explicit clear. With the parameter absent
  // the route and the pool fall back to the saved row, so the chip came back on the next request: a dismiss
  // control with extra steps. "all" is the value both already read as "no constraint" (savedValueOverride).
  // Declared here because the feed effects below read it; dismissedSaved is their only input.
  const clearedSavedCountry = dismissedSaved.includes("countryCode") && !selectedCountryCode;
  const clearedSavedJobType = dismissedSaved.includes("jobType") && !selectedJobType;
  // Work model is the third key: not a hard filter, but a saved remote preference is a ranking input, so a
  // dismissed one has to stop being used too.
  const clearedSavedWorkModel = dismissedSaved.includes("workModel") && !selectedWorkModel;
  const queryCountryCode = clearedSavedCountry ? "all" : selectedCountryCode;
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

  // The feed reports entitlementUnknown when a signed-in reader's entitlement read failed: the plan is not known,
  // which is the same window as a pending billing read and gets the same silent treatment.
  const [entitlementUnknown, setEntitlementUnknown] = useState<boolean>(false);
  // The answer in hand came from a fallback read (the deadline or a pool timeout) and carries rows. Its rows were not
  // selected with the reader's filters in the query, so the page must not put them through those filters again.
  const [fallbackRows, setFallbackRows] = useState<boolean>(false);
  const [isPro, setIsPro] = useState(false);
  const [isProDefinitive, setIsProDefinitive] = useState(false);
  // One writer for the plan, because two reads answer it and they land in either order (30 Dec 2026: a paying reader
  // was drawn as Free). The feed's answer is handled by the render that SENT the request, which is before billing has
  // answered, so the state that handler holds still says "not known yet" after the reader is confirmed Pro. The ref is
  // the plan as it stands now. The rule: an unconfirmed answer never replaces a confirmed one.
  //   feed    the server's word on this session. "Pro" confirms the plan. "Not Pro" confirms nothing: a request it
  //           answered as a guest says the same thing.
  //   billing the first read of the account. A confirmed answer counts, but its "Free" does not undo the server's Pro.
  //   event   a read made because the plan or the session changed. A confirmed answer replaces whatever was here.
  const planRef = useRef({ confirmed: false, byServer: false });
  const adoptPlan = useCallback((source: "feed" | "billing" | "event", answer: { isPro?: boolean; isDefinitive?: boolean } | null) => {
    const held = planRef.current;
    const saysPro = Boolean(answer?.isPro);
    if (source === "feed" && !saysPro) {
      if (!held.confirmed) setIsPro(false);
      return;
    }
    const confirmed = source === "feed" || Boolean(answer?.isDefinitive);
    if (held.confirmed && !confirmed) return;
    if (source === "billing" && held.byServer && !saysPro) return;
    planRef.current = { confirmed, byServer: source === "feed" };
    setIsPro(saysPro);
    setIsProDefinitive(confirmed);
  }, []);
  // Unknown is not Free. Until the billing answer is definitive, the feed and the detail render the
  // Pro shape (no locks, no upgrade CTA) instead of telling a paying user they are on the Free plan.
  // That shape is safe for company, applyUrl, description and skills: the job routes gate those on the
  // session's own entitlement, so an unknown read can only render what the server already sent. It is
  // NOT a withhold for salary or location: /api/jobs/search sends both to any signed-in user, and
  // LOCK_LOCATION_SALARY_ENABLED defaults off. An unknown read can therefore show a paying user's
  // salary and location to someone whose plan we could not confirm.
  // Unknown is not Pro. While the billing answer is pending - or a signed-in reader's entitlement read failed, which
  // the feed reports as entitlementUnknown - the Pro furniture is not rendered, and neither is a lock: a lock that
  // unlocks is the same wrong claim in the other direction. planUnknown marks that window and the plan-gated slots
  // stay empty until a real answer arrives.
  // Owner, 15 Dec: "koi b job me tap kare to paywall aana chahiye" and "ye wala page kisi bhi keemat me aur dikhna
  // nahi chahiye free walon ko, strictly". The job detail page is Pro's, at every entry point - a card tap, a search
  // result, the similar-jobs rail, a saved row, the post-pricing return card, and a deep link carrying ?id=. One
  // predicate decides it, so no path can quietly keep the old behaviour: the detail renders only for a Pro reader
  // whose plan is known. While the plan is still unknown nothing is decided either way and the page waits.
  /** Marks a guest's demo as taken, so it runs once per browser and a return visit lands in the one-open state. */
  const GUEST_DEMO_DONE_KEY = DEMO_TOUR_DONE_KEY;

  const [accessContextReady, setAccessContextReady] = useState(false);
  // The session answer lands first and is enough to know the request is not a guest call; the rest of the context
  // (the resume profile, the preferences) is what the request carries, and it is bounded by FEED_BOOTSTRAP_GATE_MS.
  const [sessionResolved, setSessionResolved] = useState(false);
  // Whether the grace above has run out. A stored session keeps the bar's auth controls unresolved until either the
  // session arrives or this says the wait is over.
  const [authPendingGraceOver, setAuthPendingGraceOver] = useState(false);
  // The bootstrap below runs inside a promise and cannot read this state safely, so the timer records it twice: once
  // for the render, once for that closure.
  const authGraceOverRef = useRef(false);
  useEffect(() => {
    const timer = setTimeout(() => {
      authGraceOverRef.current = true;
      setAuthPendingGraceOver(true);
    }, AUTH_PENDING_GRACE_MS);
    return () => clearTimeout(timer);
  }, []);
  /**
   * A stored session the page has not read yet is not a guest (Row A, main, 20 Dec 2026).
   *
   * A cold load can answer null while the browser still holds a session, and the retry only buys 800ms; after that the
   * page used to open the feed with no Authorization header - so the route answered as a guest and the first page
   * printed "Not scored yet" - and to let the billing read answer for a guest, which drew every Pro filter locked. The
   * header was the first surface to pay for this (guestPaintWithStoredSession); this is the same state, applied to the
   * tier, the plan claim and the feed gate, so all of them are driven by one answer instead of by `!user`.
   *
   * Bounded by the same grace as the header: past it the page settles as a guest, because a hung auth read must not
   * leave the reader on a skeleton for ever.
   */
  const authUnresolved = sessionResolved && !user && hasStoredSession() && !authPendingGraceOver;
  // The reader's tier for the funnel, resolved here because the page owns both answers: the session and the plan.
  // A guest is a guest whatever the plan read says; a reader whose session or plan read has not answered is "unknown",
  // never "free" - the same rule planUnknown follows, so the funnel cannot count an unanswered read as a Free reader.
  const categoryTier: CategoryTier = authUnresolved ? "unknown" : !user ? "guest" : !isProDefinitive ? "unknown" : isPro ? "paid" : "free";
  // Unknown is not Free, and an unread session is not Free either: the plan claim waits for the session that will
  // carry it, so the Pro furniture and the locks both stay off until it lands or the grace runs out.
  // A feed read that could not name the plan does not take it away from a reader who is confirmed Pro.
  const planUnknown = !isProDefinitive || (entitlementUnknown && !isPro) || authUnresolved;
  const proFieldsVisible = isPro && !planUnknown;
  // Both depend on the plan claim above, so they sit below it rather than above the session state it now needs.
  const canOpenJobDetail = isPro && !planUnknown;
  // The grace ending opens the feed for a session that never arrived: bounded, and the same bound the header uses.
  useEffect(() => {
    if (!authPendingGraceOver || user) return;
    setAccessContextReady(true);
  }, [authPendingGraceOver, user]);
  const [feedGateOpen, setFeedGateOpen] = useState(false);
  const [candidate, setCandidate] = useState<CandidateProfile | null>(null);
  // Where the viewer's resume stands, so the detail shows an honest state instead of a score (candidate stays null unless confirmed).
  const [resumeRead, setResumeState] = useState<ResumeState>("loading");
  // Row 409: only a signed-in reader has a resume to read, so "failed" never changes what a signed-out one is told.
  const resumeState: ResumeState = resumeRead === "failed" && !user ? "none" : resumeRead;
  const [preferences, setPreferences] = useState<UserPreferences | null>(null);

  /* The currency the salary floor is read in: what the request said, then the profile, then the profile's country,
     then USD. One value feeds the slider's range, the chip and every search this page sends, so the number the reader
     picks and the number the server compares cannot disagree. Owner-reported, 18 Dec 2026: an INR profile got a USD
     slider, and the request carried minSalary=250000&country_code=IN with no currency at all - the server read it as
     dollars.

     The country is resolveFeedCountry's answer, not a second rule (main, 20 Dec 2026). With the feed defaulting to
     India, a reader who picked nothing was on an INR feed with a dollar floor - #1477 back in through the new default,
     on the surface where the number decides which jobs pass. "all" passes through as it does in the feed, and the floor
     falls to its own default for it, which is today's behaviour for a worldwide reader. */
  const [requestSearch] = useState(() => (typeof window !== "undefined" ? window.location.search : ""));
  /* The request's own currency comes first (row 196): the route reads the floor in salaryMinCurrency, so the chip has to
     format it in the same one, or a rupee floor shows a dollar sign. */
  const salaryFloorCurrency = floorCurrencyFromRequest(requestSearch, {
    saved: preferences?.salaryCurrency,
    country: preferences?.country,
    countryCode: resolveFeedCountry(queryCountryCode, preferences?.countryCode),
  }) ?? null;

  /* Main, 19 Dec 2026: the control must display the value the request carries. The route applies the SAVED floor when
     the request names none (`minSalary: queryMinSalary ? Number(queryMinSalary) : dbAnswers.minSalary`), so a reader with
     min_salary 800000 had a floor filtering the feed and a Min Salary control reading "All" - they could neither see it
     nor undo it, and the applied-filters row did not list it either. Seeded once from the saved value, only when the
     request did not name one; from then on it is the reader's own filter: shown in the control, listed with the others
     and sent by name. */
  // The request as it arrived. Read once, at first render: by the time the preferences read answers, the URL-sync
  // effect has already rewritten the URL without its parameters, so a guard that read window.location at seed time saw
  // an empty request and seeded the saved floor over the reader's own.
  const salaryFloorSeededRef = useRef(false);
  useEffect(() => {
    if (salaryFloorSeededRef.current || !preferences) return;
    salaryFloorSeededRef.current = true;
    const seed = savedSalaryFloorSeed(requestSearch, preferences.minSalary);
    if (seed) setSelectedSalaryMin(seed);
  }, [preferences, requestSearch]);
  // For the re-read below, which is bound once, at mount: the row the page holds now.
  const preferencesRef = useRef(preferences);
  preferencesRef.current = preferences;

  // Clear all/presets reset the session, not the account. Keep the empty sentinel when
  // there is no preference to restore. A direct chip removal still explicitly overrides it.
  const accountFilterDisplay = savedControlDisplay(preferences);
  const queryJobType = clearedSavedJobType ? "all" : selectedJobType ||
    (sessionFiltersReset && !preferences?.employmentTypes?.length ? "all" : "");
  const queryWorkModel = clearedSavedWorkModel ? "all" : selectedWorkModel ||
    (sessionFiltersReset && !accountFilterDisplay.workModel && !isRemoteOnlyWorkModel(preferences?.remotePreference || "") ? "all" : "");
  // Suggested Searches (owner, 9 Dec): live, per-user suggestions from /api/jobs/suggested-searches.
  // null = not loaded or unavailable: the sidebar section is then simply not rendered (fail-open,
  // never a stale hardcoded list).
  const [suggestedSearches, setSuggestedSearches] = useState<SavedFilterPreset[] | null>(null);
  const [trackedApplications, setTrackedApplications] = useState<TrackedApplication[]>([]);
  // A tracker read that failed is not an empty tracker. Owner criterion 3, 24 Dec: an empty state is reachable only
  // on success. The read has reported this since 18 Dec (`TrackedApplicationsRead.readFailed`, storage.ts:50-53) and the
  // tracker page has acted on it since the same day (TrackerPageInner.tsx:141); this page read `getTrackedApplications`,
  // which returns `apps` alone, so the flag was dropped and a failed read filled the list with [] - and the Saved and
  // Applied tabs then printed "No tracked applications yet", a false claim about the reader's own data.
  const [trackerReadFailed, setTrackerReadFailed] = useState(false);
  const [resolvedJobsMap, setResolvedJobsMap] = useState<Record<string, LiveJob>>({});
  const [savedJobIds, setSavedJobIds] = useState<string[]>([]);
  const [appliedJobIds, setAppliedJobIds] = useState<string[]>([]);
  const [appliedCount, setAppliedCount] = useState<number>(0);
  const [updatingAppliedJobId, setUpdatingAppliedJobId] = useState<string | null>(null);
  const inFlightAppliedRef = useRef<Set<string>>(new Set());
  const inFlightSaveRef = useRef<Set<string>>(new Set());
  const filtersTriggerRef = useRef<HTMLButtonElement | null>(null);
  const filterDialogRef = useRef<HTMLDivElement | null>(null);
  const hasInitializedFromUrl = useRef(false);
  // The URL read writes its state in one pass and marks the ref in the same one. A ref does not re-render, so the sync
  // effect below ran in that very commit with the state the URL read had not applied yet - every param whose state was
  // still empty was deleted from the URL, and only a later pass put it back (#1856: /jobs?category=retail lost its
  // category between 54ms and 1.5s, and on ?category=retail&page=2 it never came back). This state flag is what makes
  // the first sync pass happen after the restored state is committed, not before.
  const [urlRestored, setUrlRestored] = useState(false);
  // The job the reader tapped into the upgrade screen, kept so the payment screen can bring them back to it
  // (owner, 14 Dec: applying to a job leads to the payment screen and back to that job).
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
  // Row 38: the cold load leaves before billing answers and the feed's queryKey deliberately excludes isPro, so the
  // feed never re-runs and the Pro unlock never fires. Unlock the rows already on screen once, in place.
  // A failed unlock is reported once and then left alone; the detail's Retry is withdrawn rather than offered and
  // refused, because the rows deliberately keep their proUnlockError (the rail's lock signal).
  const [proUnlockFailed, setProUnlockFailed] = useState(false);
  useProUnlockOnEntitlement({
    isPro,
    userId: user?.id ?? null,
    rows: liveJobs,
    onUnlocked: (rows) => setLiveJobs(rows),
    onFailure: () => {
      setProUnlockFailed(true);
      console.warn("[jobs] Pro unlock after the entitlement landed failed; the cards stay masked");
    },
  });
  // null = unknown (a degraded answer reported no total). Never a row count in place of it.
  const [totalCount, setTotalCount] = useState<number | null>(0);
  const [totalCountScope, setTotalCountScope] = useState<"matched" | "unfiltered_estimate">("matched");
  const [appliedEligibility, setAppliedEligibility] = useState<{ countries: string[]; filteredOut: number } | null>(null);
  const [loadingJobs, setLoadingJobs] = useState<boolean>(true);
  // When the page-1 request actually left. The slow notice measures from here, not from mount: the request does not
  // leave until the bootstrap gate opens, so a clock started at mount fires before the request has spent any budget
  // (measured 14 Dec: a 6s page 1 showed "Still loading the list. Try again" over skeletons for its last 3s).
  const [feedRequestStartedAt, setFeedRequestStartedAt] = useState<number | null>(null);
  // The start stamp of the last page-1 request whose answer landed.
  const [feedAnsweredFor, setFeedAnsweredFor] = useState<number | null>(null);
  const [bootstrapSlow, setBootstrapSlow] = useState(false);
  const [isDegraded, setIsDegraded] = useState<boolean>(false);
  // Owner, 24 Dec 2026 (the category chip that showed skeletons for eleven seconds and read as "nothing happens"):
  // a filter change keeps the rows already on screen while the answer for the new question is in flight. Two keys
  // say which question those rows answer (`feedKeyOnScreen`) and which one the page is asking now (`feedKeyAsked`).
  // Both are state so the render is a comparison rather than a flag somebody has to remember to clear: they differ
  // while an answer is outstanding, and they stay different if it failed, which is what puts the error card over a
  // list the reader can no longer trust.
  const [feedKeyOnScreen, setFeedKeyOnScreen] = useState<string | null>(null);
  const [feedKeyAsked, setFeedKeyAsked] = useState<string | null>(null);
  // The filter values those rows were fetched with, so the Active strip keeps naming them while the new filter is
  // loading instead of labelling the old rows with the filter the reader just picked.
  const [appliedFilterValues, setAppliedFilterValues] = useState<JobFilterValues | null>(null);
  /** Rows on screen that answer a question the page is no longer asking. They stay visible (a blank column is what
   *  the reader reported as "nothing happens"), they are never clickable, and the strip keeps the old label. */
  const feedListStale =
    feedKeyOnScreen !== null &&
    feedKeyAsked !== null &&
    feedKeyOnScreen !== feedKeyAsked &&
    liveJobs.length > 0 &&
    !isDegraded;
  // Query keys whose page already came back with rows but no computed score: one automatic retry each, so a
  // route that cannot score this reader never turns into a request loop.
  //
  // Never cleared, deliberately (16 Dec). A key that was retried once in this session is not retried again, even
  // hours later, so a route that keeps answering unscored cannot be re-asked by this page. The cost is stated rather
  // than hidden: a key that recovers and then degrades again gets the notice and its Try again button but no second
  // automatic attempt. Clearing on a scored answer would trade that for the loop the guard exists to stop - one extra
  // request per failure, indefinitely, on the account that is failing. The reader's own Retry is the way back, and a
  // filter change is a new key with its own single attempt.
  const scoresRetriedKeysRef = useRef<Set<string>>(new Set());
  // Whether this reader has a resume row of any kind - parsed, confirmed, or an onboarding upload. It decides
  // whether a page of "not computed" rows is a recoverable miss or simply the truth, so it is kept apart from
  // `resumeState`, which reports what the UI should draw and can read "none" for a parsed-but-unconfirmed profile.
  const hasResumeRowRef = useRef(false);
  // The answer carried rows, but they came from the server's degraded fallback pool: a real list, wider than the
  // filters the reader set. Said in one line above the cards rather than passed off as their own feed.
  const [feedWiderSet, setFeedWiderSet] = useState<boolean>(false);
  // The order the server says this answer is in (29 Dec 2026). Read so a recency-ordered answer says so even when
  // nothing was degraded: a healthy answer can still be newest-first, and then the cards' scores are not a ranking.
  const [feedOrder, setFeedOrder] = useState<"ranked" | "recency" | null>(null);
  // The filters this page gave up, named by the server (route.ts:5684 -> service.ts `relaxed`). Carried to the notice so
  // the reader can tell which of their own filters the list stopped applying - the row's "never mix silently" rule.
  const [feedRelaxedLabels, setFeedRelaxedLabels] = useState<string[]>([]);
  // Which fallback served the rows. A degraded page that names the wrong reason is its own defect.
  const [feedDegradedReason, setFeedDegradedReason] = useState<string | null>(null);
  /** The route refused the request the page built (400). Not a temporary fault: the same request cannot succeed. */
  const [feedBadRequest, setFeedBadRequest] = useState(false);
  // The server narrowed this page to the last N days of postings because the full query hit its statement timeout.
  // The route has computed this since #1571/#1573 and the page dropped it, so a list that stops early for a time cut
  // looked like a list that simply ends. Kept as the number the server named, never re-derived here.
  const [feedWindowDays, setFeedWindowDays] = useState<number | null>(null);
  /**
   * The rows the server actually served for this list, counted before the page's own filter pass and before the
   * append-time skip (30 Dec 2026). `displayedJobs.length` is the count AFTER this page removed rows - its own
   * filters, and ids it had already shown - so comparing that against FEED_PAGE_SIZE made a full page that dropped
   * one row conclude the search had come up short. A warning that is sometimes false is worse than none: the next
   * real one is ignored. This is the server's count, and only it may decide that sentence.
   */
  const [feedServedRows, setFeedServedRows] = useState<number>(0);
  // The server's own stamp: every row on this page came back "not-computed", so the page has no numbers to show.
  // It is a FACT from the response, kept in state rather than acted on inside the fetch effect, because whether it
  // is worth a line above the list depends on the reader's resume - and the effect's closure cannot see a
  // resumeState that settles after the response arrives (its dependency array does not carry it, and adding it
  // would re-issue the page-1 request the retry gate exists to prevent). So the fact is stored with the query key it
  // was true for, and both the line and the retry are decided from it where the settled resume state is visible.
  // The key is part of the fact rather than a bare boolean: two consecutive pages can both be stamped, and a
  // boolean that stays true through both would not re-run the retry effect for the second one.
  const [scoresUnavailableKey, setScoresUnavailableKey] = useState<string | null>(null);
  // "loading" is not-yet-known and says nothing, so a reader without a resume never sees this line appear and then
  // vanish while the presence read lands. The card prompt is unchanged and still waits for the settled "none".
  // Row 409: "failed" is not known either. It gets what "loading" gets: no prompt, no retry, and the neutral line.
  const resumeSettled = resumeState !== "loading" && resumeState !== "failed";
  // The readers a retry cannot help, and the ones the card already speaks to. "none" is no resume at all;
  // "unconfirmed" is a resume that exists but has nothing a score can be built from - his own account on 16 Dec was
  // exactly this, an onboarding profile whose parse failed and no candidate profile behind it. A retry asks the
  // route the same question and gets the same answer for both, so both are told by the card instead of by a line
  // offering to try again.
  const resumeNotScorable = resumeState === "none" || resumeState === "unconfirmed";
  const showScoresNotice = Boolean(scoresUnavailableKey) && resumeSettled && !resumeNotScorable && !feedDegradedReason;
  // Row 387: a continuation whose read did not answer is marked by the route (degraded "tail-unavailable" plus a
  // retryRead) and the page showed NOTHING for it - the answer carried rows: 0, so the service never raised widerSet,
  // and the reason is not one of the notice's own. The reader's list simply stopped. The notice it mounts is the one
  // that already exists for a list that stopped short; no new sentence, and the same notice a cut page shows.
  // An answer the server served newest-first while the reader asked for matches says so, whether or not anything
  // degraded: the reader asked for a ranked list and is looking at a chronological one (main, 29 Dec 2026). The
  // newest sort is the reader's own choice and never raises it.
  const noticeRecencyOrder = feedOrder === "recency" && sortBy !== "newest";
  // A page that gave up one of the reader's filters raises the notice too, and that line is a separate fact from the
  // order: it must render whether or not the recency branch fired, and whether or not anything degraded (29 Dec 2026,
  // re-cut on #4147). A relaxed answer served newest-first is the combination that would drop it silently, which is
  // what the cell in relaxedFiltersNamed.test.tsx pins.
  const noticeWiderSet =
    feedWiderSet || showScoresNotice || feedDegradedReason === "tail-unavailable" || feedRelaxedLabels.length > 0;
  const noticeReason = feedDegradedReason ?? (showScoresNotice ? "scores-unavailable" : null);
  // Owner walk, 19 Dec: a deadline-fallback page told a reader with a failed resume parse two stories at once - the
  // line above the list said the ranking timed out, the cards said "Upload your resume to get the score", and a retry
  // cleared the line while the cards kept the other story. Nothing on that page could be ranked, because there is no
  // scorable resume to rank it against, so the line takes the card's story for that reader (the notice still carries
  // the retry). While the presence read is still landing the line keeps its neutral wording rather than claiming
  // either story and being contradicted a moment later.
  const deadlineNeedsResume = resumeSettled && resumeNotScorable;
  // A windowed page is not wider than the filters and is not a failure: it is the same search over a shorter time
  // range. It gets the same line above the list, because the reader needs to know why the list is shorter than the
  // corpus and why it ends where it does.
  const noticeWindowDays = feedWindowDays;

  // Which read the route named when it could not build the list. A failure that says "the jobs directory" for a
  // filter or preference read tells the reader the wrong story; the card names the read instead.
  const [feedFailureReason, setFeedFailureReason] = useState<FeedFailureReason | null>(null);
  // When the route said it will answer again (a rate limit's `Retry-After`), as an absolute instant: the card says the
  // wait and holds its Retry until it passes.
  const [feedRetryAtMs, setFeedRetryAtMs] = useState<number | null>(null);
  // The same name for a continuation that failed under cards already on screen: the rows stay, and the line under
  // them says which read the next page needed.
  const [loadMoreFailureReason, setLoadMoreFailureReason] = useState<FeedFailureReason | null>(null);
  // Entitlement could not be resolved server-side (both reads failed). Not Free: the rows carry no score and the page
  // says so in one line instead of offering a Free "add a resume" prompt to a Pro reader (owner, 12 Dec).
  // A category the server rejected (stale or mistyped link). Not a load failure: the feed clears it, lands on a
  // usable list, and says what happened instead of offering a Retry that can never work.
  const [rejectedCategory, setRejectedCategory] = useState<string>("");
  const [retryNonce, setRetryNonce] = useState<number>(0);
  // The session can land after page one was issued (28 Dec 2026: the first fetch no longer waits for the auth lock).
  // These three refs make the reconcile happen once, and only for a reader the replace will not disturb.
  const firstPageIssuedAsGuestRef = useRef(false);
  const identityReconciledRef = useRef(false);
  // The identity as it stands NOW, for the fetch to read when it is issued rather than as it was when the effect that
  // issues it last ran (28 Dec 2026). The fetch effect is keyed on the feed's question, not on `user`, so its closure
  // holds whatever `user` was at that render: a page whose identity landed while the feed gate was still closed then
  // issued a signed-in request believing it was a guest one, and reconciled a page that needed no reconciling - a second
  // full feed query for rows identical to the ones on screen. That is the shape
  // `feedIdenticalReattemptExemption.test.tsx` > "does not re-ask the question that just succeeded" pins.
  const userRef = useRef(user);
  // One automatic re-ask per filter key for a fallback that served less than a page. See the short-fallback block in
  // the first-page effect: a cold pool is exactly what the next request gets, so the re-ask is worth one timer, and
  // the key guard means a pool that stays cold can never turn it into a loop.
  const fallbackRefillKeysRef = useRef<Set<string>>(new Set());
  // The refill's timer, so it is cleared when the page goes away: a timeout that outlives its component is a leak,
  // and the lifecycle guard is right to call it one.
  const fallbackRefillTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(
    () => () => {
      if (fallbackRefillTimerRef.current !== null) clearTimeout(fallbackRefillTimerRef.current);
    },
    [],
  );
  // The one automatic retry for a page the server stamped unscored, decided where the settled resume state is
  // visible. A reader with nothing to score is skipped: the route cannot score them, so the retry asks the same
  // question again and gets the same answer - the measured cost was a second full page-1 request on every load of
  // an account with no resume, which is every reader before they upload one. "loading" waits rather than guessing,
  // and the per-key guard keeps it to one retry per query key whatever order these facts arrive in.
  useEffect(() => {
    if (!scoresUnavailableKey) return;
    if (!resumeSettled || resumeNotScorable) return;
    if (scoresRetriedKeysRef.current.has(scoresUnavailableKey)) return;
    scoresRetriedKeysRef.current.add(scoresUnavailableKey);
    setRetryNonce((n) => n + 1);
  }, [scoresUnavailableKey, resumeSettled, resumeNotScorable]);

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
  /**
   * Who owns the reader's first tour: the post-onboarding demo, or the legacy first-run tour.
   *
   * "pending" until the demo has been decided, and the legacy welcome does not open while it is pending. Two tours that
   * can both fire at one reader is not a choice, it is a bug: measured on live (15 Dec) the legacy welcome opened and
   * its desktop-only tour ran, while the post-onboarding demo was still deciding. One reader, one demo (owner, 15 Dec).
   */
  const [postDemoDecision, setPostDemoDecision] = useState<"pending" | "demo" | "none">("pending");
  /**
   * The decision is one-way. Whichever tour resolves first owns this reader's first tour, so a late demo cannot start
   * behind an open welcome and a late "none" cannot close a demo that already started.
   */
  const postDemoDecisionRef = useRef<"pending" | "demo" | "none">("pending");
  const resolvePostDemoDecision = useCallback((next: "demo" | "none") => {
    const settled = resolvePostDemoOwner(postDemoDecisionRef.current, next);
    if (settled === postDemoDecisionRef.current) return;
    postDemoDecisionRef.current = settled;
    setPostDemoDecision(settled);
  }, []);

  useEffect(() => {
    // Once per mount; only after the verified user's recommended feed has loaded (not degraded).
    if (welcomeTriggeredRef.current || !isDesktop || loadingJobs || isDegraded || !user?.id) return;
    // The post-onboarding demo has not decided yet, or it owns this reader's tour: the legacy welcome stays shut, so a
    // reader can never be handed the old tour and then the new one.
    if (postDemoDecision !== "none") return;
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
  }, [isDesktop, loadingJobs, isDegraded, user, activeTab, postDemoDecision]);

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

  // --- The guest demo funnel (owner, 14 Dec) ------------------------------------------------------------------
  // The phase lives in the URL, so a reload, a sign-up round trip and a return from pricing all land in the same
  // place without client storage. `demoResolved` keeps the category step from painting for a frame on
  // /demo?category=..., which is the tour's URL.
  // The demo is this same page at a different address (/demo), so the page reads its own mode from the path rather
  // than taking a prop: a Next page's default export cannot declare props (that is what failed the build on #2342).
  // Read in an effect, never during render, so the prerendered HTML and the first client paint agree.
  const [demo, setDemo] = useState(false);
  // The URL the page was opened at, captured during the first render. The filter-sync effect rewrites the query string
  // on its first pass - it deletes a category the page has not restored yet - so an effect that read location.search
  // afterwards saw a URL the demo's own params had already been stripped from. That is why the pricing return put the
  // guest back on step 1 (owner report, 14 Dec).
  const demoEntryRef = useRef<DemoEntry | null>(null);
  if (demoEntryRef.current === null && typeof window !== "undefined") {
    demoEntryRef.current = {
      active: isDemoRoute(window.location.pathname),
      ...parseDemoQuery(window.location.search),
    };
  }
  // Demo mode is owned by the PATHNAME, not by the one-shot capture above (resolveDemoArrival says why). A full load at
  // /demo and a client-side arrival from /signup, /start or any in-app link have to enter demo mode the same way; the
  // capture above only ever protects the arrival's own params from the filter-sync rewrite.
  const demoPathname = usePathname();
  /**
   * Is this page the demo's, as far as the empty state is concerned?
   *
   * Owner walk, 19 Dec 2026 on cac71e89: /demo painted "No positions currently found" before any card. `demo` is set in
   * an effect, so the first paint is not in demo mode yet and the feed's own (empty) list reached the empty state; the
   * demo's rows replaced it a moment later. The address is known during the first render, so the address is what
   * suppresses the sentence: on the demo the demo owns this slot - its own line when its read refuses or comes back
   * empty, and nothing at all while it is still in flight. Every other page keeps the empty state exactly as it was.
   */
  const onDemoAddress = demo || isDemoRoute(demoPathname ?? (typeof window !== "undefined" ? window.location.pathname : null));
  // Owner, 18 Dec: search_performed. The debounced value and the count are the two facts a search has, and they only
  // exist together once a response has landed - which is why this keys on both instead of firing from the debounce (no
  // count yet) or from the three setTotalCount paths (three copies of one event). Once per query+sort+surface: the ref
  // holds the last one fired so a re-render cannot repeat it, and $insert_id makes a replay harmless even across a
  // remount. Nothing here reads or changes what the page shows.
  const lastSearchEventRef = useRef<string | null>(null);
  useEffect(() => {
    const query = debouncedSearch.trim();
    // Wait for the answer: `totalCount` used to be the gate, but it starts at 0 and stays 0 when the server's total is
    // an estimate, so every event fired before (or without) a response and reported zero results for searches that
    // plainly had rows (measured in PostHog, 18-20 Dec: 15 events, all result_count 0).
    if (!query || loadingJobs) return;
    const surface = (demoPathname ?? "").startsWith("/demo") ? "demo" : "jobs";
    const fired = `${query}\u0000${sortBy}\u0000${surface}`;
    if (lastSearchEventRef.current === fired) return;
    lastSearchEventRef.current = fired;
    // The rows this search actually got. A degraded answer with no rows is a failed read, not an empty result: the
    // count is unknown there, and an unknown count is left out rather than sent as zero, which a funnel would average.
    const rowsReturned = liveJobs.length;
    const countKnown = !(isDegraded && rowsReturned === 0);
    phCapture("search_performed", {
      query,
      query_length: query.length,
      ...(countKnown ? { result_count: rowsReturned, has_results: rowsReturned > 0 } : {}),
      surface,
      sort: sortBy,
      $insert_id: `search:${user?.id ?? "anon"}:${query}:${countKnown ? rowsReturned : "unknown"}`,
    });
  }, [debouncedSearch, loadingJobs, liveJobs, sortBy, demoPathname, user?.id]);
  // The reader asked for the setup page and got this one (onboardingReplaced.ts).
  const [onboardingReplaced, setOnboardingReplaced] = useState(false);
  useEffect(() => { if (consumeOnboardingReplaced()) setOnboardingReplaced(true); }, []);
  const demoFirstCommitRef = useRef(true);
  useEffect(() => {
    const { demo: onDemoRoute, entry } = resolveDemoArrival({
      pathname: demoPathname ?? (typeof window !== "undefined" ? window.location.pathname : null),
      search: typeof window !== "undefined" ? window.location.search : "",
      firstCommit: demoFirstCommitRef.current,
      captured: demoEntryRef.current,
    });
    demoFirstCommitRef.current = false;
    if (entry) demoEntryRef.current = entry;
    // Owner, 19 Dec 2026: a signed-in reader who has paid nothing and has not finished onboarding asked for /jobs, and
    // the gate used to send them to /start, which sent them straight back - a circle with no screen in it. The gate now
    // serves this page and marks the arrival with a short-lived cookie. This is the one place that turns the mark into
    // the demo's own window: the same mode, the same read route (/api/jobs/demo), five cards open from the top and the
    // rest masked. Nothing here is a second implementation of the demo, and the feed routes are not involved at all.
    const windowArrival = !onDemoRoute && hasDemoWindowMarker(typeof document !== "undefined" ? document.cookie : "");
    if (windowArrival) {
      const picked = readCookieValue(typeof document !== "undefined" ? document.cookie : "", DEMO_CATEGORY_COOKIE);
      demoEntryRef.current = { active: true, category: demoCategoryOrDefault(picked), phase: "tour" };
      // One arrival, not a mode: a reader who pays or finishes onboarding stops being marked, so the mark goes now.
      clearDemoWindowMarker();
    }
    setDemo(onDemoRoute || windowArrival);
  }, [demoPathname]);

  const [demoPhase, setDemoPhase] = useState<DemoPhase | null>(null);
  /**
   * Does the demo own the feed's slot on this screen? (#4369, 31 Dec 2026)
   *
   * Read from the address captured during the first render and from the phase, never from `demo` or `demoPhase` alone:
   * both are set in effects, so page 1 could already be out before they were true. `/demo?phase=category` issued three
   * unfiltered 500-row pool reads for a chooser that renders none of them, and when those reads failed the page painted
   * the feed's "Couldn't load jobs" card on the demo itself. `post_pricing` is not the demo owning the slot: that step
   * renders its own top row over the list, so it keeps the feed.
   */
  const demoPhaseOrEntry = demoPhase ?? demoEntryRef.current?.phase ?? null;
  const demoOwnsFeed = onDemoAddress && (demoPhaseOrEntry === "category" || demoPhaseOrEntry === "tour");
  /**
   * True when this arrival was moved to the one-open state by the "demo already taken" marker rather than by the
   * reader finishing the tour now (25 Dec 2026).
   *
   * The one-open state pins the demo's card above the feed, and it is the state the funnel ends in - on the visit that
   * ran the tour. On a LATER visit the marker puts a returning reader straight into that state, so the same card was
   * pinned above the feed again, on every visit, from a session minted fresh for a tour that was already over. This
   * flag is what tells the two apart, and only the pinned card reads it: the state itself, its masking and its sign-in
   * line are unchanged.
   */
  const [demoReturnVisit, setDemoReturnVisit] = useState(false);
  const [demoCategory, setDemoCategory] = useState("");
  const [demoResolved, setDemoResolved] = useState(false);
  const [demoNotice, setDemoNotice] = useState("");

  useEffect(() => {
    if (!demo || !demoEntryRef.current) return;
    const { category, phase } = demoEntryRef.current;
    setDemoCategory(category);
    // Owner, 19 Dec: the reader's own category wins. A reader who asks for sales must not be shown engineering because
    // a cookie from an earlier visit names it - the cookie is the fallback for an arrival that names nothing.
    //
    // A pick from the job-function sheet is the reader naming a category just as plainly (25 Dec 2026), and this guard
    // asked only the legacy parameter. So a shared link like ?jobFunctionCategory=Healthcare had the demo's default
    // category (demoCategoryCookie.ts: DEMO_DEFAULT_CATEGORY = "engineering") written in beside it as a HARD filter,
    // and the reader got Healthcare AND Engineering: measured on careermonke.com 25 Dec 2026, that link served 12 rows
    // including a semiconductor role, with "Engineering & Software" sitting in the bar as a chip nobody set. The pick
    // could not exclude what the default added.
    //
    // The default itself does not change - it is the owner's 19 Dec call for a reader who has named nothing, and the
    // demo window below still opens on it. What changes is only that it may not override a pick the reader made.
    const urlParams = new URLSearchParams(typeof window !== "undefined" ? window.location.search : "");
    const urlCategory = urlParams.get("category") || "";
    const urlFieldPick =
      urlParams.get("jobFunctionCategory") || urlParams.get("jobFunctionSection") || urlParams.get("jobFunctionPill") || "";
    if (category && !urlCategory && !urlFieldPick) setSelectedCategory(category);
    // Owner, 15 Dec: "wo ek hi baar hoga". A guest has no account to record it against, so the marker is this
    // browser's own: once the tour has been taken, a return to /demo opens the one-open state instead of touring
    // again. An explicit phase in the URL still wins, because that is the pricing return and it must not be
    // second-guessed.
    // Owner, 19 Dec 2026: a guest is capped at three cards at every point, not only while the tour is open. The
    // post-pricing state is the SIGNED-IN shape - the one open row on top of the whole masked feed - so sending a
    // returning guest there handed them 74 masked cards and no way on (main, live on a467bcb5). A guest stays in the
    // tour phase, which is the demo's own three rows; the tour overlay is suppressed below by the same marker, so the
    // return visit is three cards and the sign-in line rather than the tour a second time.
    //
    // The "taken once" downgrade is not applied here any more. This effect runs on [demo] alone, and on a cold load the
    // session resolves after it, so `user` was still null when it read the marker and the rule never fired - measured
    // 19 Dec: Browser Back from the pricing screen reopened the five-open tour list while the pricing page's own
    // Back-to-jobs link landed on the one-open return state. The rule is its own effect below, keyed on the session.
    setDemoPhase(phase);
    setDemoResolved(true);
  }, [demo]);

  /**
   * The one-open state is the state after pricing, whichever way the reader comes back (owner, 19 Dec 2026, via main).
   *
   * The marker is written by the funnel's completion path (finishDemoTour) before it closes the tour, so
   * a browser that has finished the tour carries it. The entry effect above cannot apply the rule - it runs before the
   * session is known - so this one does, and it is the only place that moves a "tour" arrival to "post_pricing".
   *
   * It only ever downgrades, never puts a phase back, so an in-session category pick cannot be undone by it: a reader
   * who has already finished the tour gets the return state whether they arrive by Browser Back, by /jobs, or by the
   * pricing page's own link. Without the marker nothing here runs, which is what keeps the five-open tour for a reader
   * who has not finished it.
   */
  useEffect(() => {
    if (!demo || demoPhase !== "tour" || !user) return;
    if (typeof window === "undefined") return;
    try {
      if (window.localStorage.getItem(GUEST_DEMO_DONE_KEY) !== "1") return;
    } catch {
      return;
    }
    setDemoPhase("post_pricing");
    setDemoReturnVisit(true);
  }, [demo, demoPhase, user, GUEST_DEMO_DONE_KEY]);

  /**
   * The same rule, re-applied when the document is shown again rather than mounted.
   *
   * Owner walk, 19 Dec 2026 on cac71e89: Browser Back from the payment screen came back to the demo with five cards
   * open. The marker IS written before that exit (finishDemoTour writes it, then leaves the reader on the feed) and the effect
   * above is keyed on the session, so the only way it can miss is that nothing re-ran: Back restored the document from
   * the back/forward cache or from Next's client cache, and a restored document does not mount, so no effect fires.
   * A restored page is announced by `pageshow`; `popstate` is the same moment by the other route, and one of the two
   * fires whichever way the browser restores it.
   *
   * The phase is moved through the setter's own previous value, so this listener can never put a phase back and needs
   * no render-time state of its own.
   */
  useEffect(() => {
    if (!demo || typeof window === "undefined") return;
    const recheck = () => {
      if (!user) return;
      let done = "";
      try {
        done = window.localStorage.getItem(GUEST_DEMO_DONE_KEY) || "";
      } catch {
        return;
      }
      if (done !== "1") return;
      setDemoReturnVisit(true);
      setDemoPhase((current) => (current === "tour" ? "post_pricing" : current));
    };
    window.addEventListener("pageshow", recheck);
    window.addEventListener("popstate", recheck);
    return () => {
      window.removeEventListener("pageshow", recheck);
      window.removeEventListener("popstate", recheck);
    };
  }, [demo, user, GUEST_DEMO_DONE_KEY]);

  // The reader has made the demo's choice, so /start stops offering them the demo again (owner, 16 Dec 2026). One
  // place, keyed on the phase, so every way into the tour records it - the category click and a URL that names one.
  useEffect(() => {
    if (demo && demoPhase === "tour") markDemoSeen();
  }, [demo, demoPhase]);

  // Owner, 16 Dec 2026: the demo opens on the category chooser again, and nothing is minted until one is picked, so
  // the session route is not called from a screen that has nothing to show yet.
  const demoFeed = useDemoFeed({
    category: demoCategory,
    phase: demoPhase,
    // Only the two phases that have rows mint anything. The phase is null for the first render, before the URL is
    // read, and treating that as "not the chooser" minted a session for a screen that was about to be the chooser.
    enabled: demo && (demoPhase === "tour" || demoPhase === "post_pricing"),
  });

  /**
   * A category the reader picks on the page is the demo's category too (main, 20 Dec 2026, from the live walk).
   *
   * Measured on 31fc71b3: a guest on /demo?category=engineering, one Load more to 33 cards, then the category control -
   * the chip and the URL moved to finance and the rows did not move at all. Nothing was fetched, because
   * `demoCategory` was only ever set from the arrival (parseDemoQuery) and from the category step's picker, so the
   * read hook's own `category` dependency never changed and the whole engineering sample stayed on screen under
   * "MORE JOBS OUTSIDE FINANCE & ACCOUNTING". Reloading that same address gave finance rows: the address said finance
   * and the page did not, which is the whole defect in one line.
   *
   * So the rows follow the reader's pick. Clearing the category is a pick too - "All" means the route chooses its own
   * sample - so an empty value is mirrored rather than ignored. The read hook keys its session on the category and
   * replaces rows, cursor and refusal when it changes, so switching back and forth cannot stack two categories' cards
   * or hand out more open ones than the window allows.
   *
   * The tour phase only, on purpose. After the pricing return the demo is one open row and the normal feed, and that
   * row is the top of the set the session named rather than a category list - re-minting there would walk a fresh
   * sample after the tour has ended, which is the one thing the return state exists to stop.
   */
  const demoCategorySeenRef = useRef<string | null>(null);
  useEffect(() => {
    if (!demo || !demoResolved) return;
    if (demoPhase !== "tour") return;
    const seen = demoCategorySeenRef.current;
    demoCategorySeenRef.current = selectedCategory;
    // The first pass records where the arrival put the reader; it is not a change.
    if (seen === null || seen === selectedCategory) return;
    setDemoCategory(selectedCategory);
  }, [demo, demoResolved, demoPhase, selectedCategory]);

  // --- The post-onboarding demo (owner, 15 Dec) ----------------------------------------------------------------
  // The funnel he described: view jobs, sign up, onboarding and resume, then the demo, then pricing, and if they come
  // back, one job open and the rest masked. So this demo runs for a signed-in reader who has just finished onboarding,
  // over their own scored rows - it is not the guest demo, and it never runs before sign-up.
  // "tour" while it is showing, null otherwise. The return state after pricing is not a client state at all: the
  // server records that the demo finished and the feed opens row 0 from that record.
  const [postDemo, setPostDemo] = useState<"tour" | null>(null);
  /**
   * The post-onboarding demo's ten, read through the demo route with this reader's own best rows.
   *
   * Owner, 15 Dec: the demo runs after sign-up, onboarding and the resume upload, and its ten cards are fully open -
   * company, location, salary, and a real logo on every card, because a letter tile on a recognisable employer is
   * what he called scammy. The route picks the ten (logo first, then details, then this order) and serves them
   * unmasked for the fifteen-minute token; the paywall resumes when it expires.
   */
  const [postDemoIds, setPostDemoIds] = useState<string[]>([]);
  /**
   * The pool is a snapshot taken when the tour starts, not a live query.
   *
   * Measured on live (15 Dec, build 8bc9ea38d64e): the session was minted twice, the second time 3ms after the feed's
   * third page arrived, because this list is recomputed from `liveJobs` and the demo hook keys its session on it - so
   * every later page that changed the top forty bought another mint and another ten rows for a tour already showing.
   * keepDemoPool holds the first non-empty pool for the whole tour and drops it when the tour ends.
   */
  useEffect(() => {
    if (postDemo !== "tour") {
      if (postDemoIds.length) setPostDemoIds([]);
      return;
    }
    const ids = [...liveJobs]
      .sort((a, b) => ((b as any).matchScore ?? -1) - ((a as any).matchScore ?? -1))
      .slice(0, 40)
      .map((job) => job.id);
    const kept = keepDemoPool(postDemoIds, ids) as string[];
    if (kept !== postDemoIds) setPostDemoIds(kept);
  }, [postDemo, liveJobs, postDemoIds]);
  const postDemoFeed = useDemoFeed({
    category: "",
    phase: postDemo === "tour" ? "tour" : null,
    enabled: postDemo === "tour" && postDemoIds.length > 0,
    ids: postDemoIds,
    userId: user?.id,
  });

  // If the demo's own read cannot answer - the account already had it, the flag is off, the token expired - the reader
  // gets their feed back rather than a tour that never starts. "none" also lets the legacy welcome through, which is
  // the only other first-visit surface there is.
  useEffect(() => {
    if (postDemo !== "tour") return;
    if (postDemoFeed.status === "unavailable" || postDemoFeed.status === "error") {
      setPostDemo(null);
      resolvePostDemoDecision("none");
      return;
    }
  }, [postDemo, postDemoFeed.status, resolvePostDemoDecision]);
  const postDemoCheckedRef = useRef(false);



  // Owner, 15 Dec: "View jobs ke baad catagory mat dikhaoo". There is no step 1 any more - the demo opens on the tour
  // over the ten rows the session mints - so nothing here picks a category. The phase arrives as "tour" from the URL.

  // Dismissing the tour ends the demo: the guest lands in the one-open state rather than keeping a full free feed.
  const endDemoTour = useCallback(() => {
    setDemoPhase("post_pricing");
    markDemoTourSeenThisSession();
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(GUEST_DEMO_DONE_KEY, "1");
      } catch {}
      window.history.replaceState({}, "", demoReturnHref(demoCategory));
    }
  }, [demoCategory, GUEST_DEMO_DONE_KEY]);

  // Step five: an account first if they have none, then the pricing tab. A reader who already signed up goes straight
  // to pricing - the demo is the only thing that needed the account step.
  // Owner, 16 Dec 2026: the tour appears once, after the reader's choice. Main, 19 Dec 2026: Exit writes the funnel's
  // marker as well as the dismissal, so the two ways out of the tour leave one state rather than two. Without it, the
  // downgrade effect above never runs for a reader who pressed Exit - it keys on this marker - and a signed-in reader
  // came back to a page still in the tour phase with the overlay suppressed: a demo with no way forward. A guest's
  // return is unchanged, because that effect needs a session; the guest keeps the three cards and the sign-in line.
  const exitDemoTour = useCallback(() => {
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(GUEST_DEMO_DONE_KEY, "1");
      } catch {}
    }
    markDemoTourDismissed();
    setDemoTourClosed(true);
  }, [GUEST_DEMO_DONE_KEY]);

  // Owner, 21 Dec 2026 (via main): "after step 5, it is skipping directly to payment page. we need to let people
  // scroll and play around instead of jumping to payment." A signed-in reader now ends the tour where they are - the
  // feed, the tour gone, the same locked cards and filters it had - and payment happens when they reach for something
  // locked, which is the 17 Dec rule every other paywall follows. A guest has no account to browse a feed with, so
  // their exit is unchanged: the sign-up that hands them back to the marked chooser.
  const finishDemoTour = useCallback(() => {
    if (user) {
      endDemoTour();
      return;
    }
    markDemoTourSeenThisSession();
    // The demo has run: mark it before the reader leaves for sign-up, so coming back opens the one-open state even if
    // the sign-up never returns them here.
    if (typeof window !== "undefined") {
      try {
        window.localStorage.setItem(GUEST_DEMO_DONE_KEY, "1");
      } catch {}
    }
    router.push(demoGuestSignupHref());
  }, [endDemoTour, router, user, GUEST_DEMO_DONE_KEY]);

  // Owner, 16 Dec 2026: the demo comes before payment, so a signed-in reader who has not paid is exactly who the tour is
  // for - /start offers them View demo, and /demo has to serve it. Only a paying reader is sent to the real feed: a guest
  // tour of a product they already own is a downgrade. The decision waits for a definitive plan, so a slow entitlement
  // read can neither bounce an unpaid reader out of the demo nor leave a paying one sitting in it.
  useEffect(() => {
    if (!demo || !user) return;
    if (!isProDefinitive || !isPro) return;
    router.replace("/jobs");
  }, [demo, user, isPro, isProDefinitive, router]);

  // NEXT_PUBLIC_GUEST_DEMO_ENABLED is off in production until the owner turns it on, and both demo routes answer 404 while it
  // is. That is the ship-dark state: the category step still renders, and picking a category falls back to the
  // sign-up path the landing CTA used before the demo existed, rather than dead-ending on an empty feed.
  useEffect(() => {
    if (!demo || !demoResolved) return;
    // Only the funnel being dark sends a guest to the sign-up path. Every other failure stays on the demo with a line,
    // so a mismatch between what the demo asked for and what the server has can never quietly become "sign up".
    if (demoFeed.status === "unavailable") {
      // Owner, 15 Dec: a signed-in reader must never be asked to sign up. The demo routes answer 401 signed_in for
      // them, which lands here - and this branch used to send them to /signup, which is the "Join Career Monke free"
      // sheet the verifier saw over a blank feed before onboarding took them. The signed-in redirect below is the
      // only thing a session should get from this page.
      router.push(`/signup?next=${encodeURIComponent("/jobs")}`);
      return;
    }
    // The server said there is a session: the redirect below is the only thing a signed-in reader gets from /demo,
    // and the sign-up sheet is never one of them.
    if (demoFeed.status === "signed_in") return;
    if (demoFeed.status === "ready") {
      setDemoNotice("");
      return;
    }
    if (demoFeed.status === "empty" || demoFeed.status === "error" || demoFeed.status === "rate_limited") {
      // There is no category step to go back to, so the line sits over the demo and offers the retry itself.
      setDemoNotice(
        demoFeed.status === "empty"
          ? "No demo jobs to show just now. Try again in a moment."
          : demoFeed.status === "rate_limited"
            ? rateLimitedNotice(demoFeed.retryAfterSeconds, ".")
            : "The demo could not load just now. Try again in a moment."
      );
    }
  }, [demo, demoResolved, demoFeed.status, demoFeed.retryAfterSeconds, router]);
  const [apiSimilarJobs, setApiSimilarJobs] = useState<LiveJob[]>([]);
  const [detailLoading, setDetailLoading] = useState<boolean>(false);
  /** The tapped job whose full record is still being read: the list row is on the page, with no description. */
  const [readingJobId, setReadingJobId] = useState<string | null>(null);
  const [detailStatus, setDetailStatus] = useState<"not-found" | "expired" | null>(null);
  const lastQueryKeyRef = useRef<string>("");
  // The exact question the last successful page-1 request asked: the fields that go on the wire, without the two
  // version markers that only say "preferences/profile finished loading". A re-attempt that would ask the identical
  // question right after a successful answer is the same answer, so it is not sent again (measured live 15 Dec: a
  // signed-in load asked page 1 twice, 1.76s and 1.86s, for the same rows - one full feed query and one round trip
  // spent on nothing). Time-bounded, so coming back to the tab later still refetches.
  const lastWireRef = useRef<{ key: string; at: number } | null>(null);
  // Set when preferences or the profile were refreshed because the reader changed them (a save event), so a re-key
  // caused by that always goes to the server even if the request it produces is identical to the last one.
  const prefsTouchedRef = useRef(false);
  // The filter values the rows on screen were fetched with, read by the response handler to fill the Active strip
  // while a newer filter is loading. A ref because the feed effect is declared above the memo that builds it.
  const filterValuesRef = useRef<JobFilterValues | null>(null);
  // Who the rows on screen were fetched for. A kept list must never outlive the reader it was fetched for: a
  // sign-out re-runs the feed, and Pro-unlocked rows held for a reader are not a guest's to see.
  const rowsOwnerRef = useRef<string | null>(null);

  // The id a cold load was asked for, held across the URL-init effect's re-runs on [isPro]. The URL-sync
  // effect drops id= while the first detail read is still in flight (selectedJob is null and the read clears
  // pendingJobIdRef), and the re-run must not read that as "there is no job to restore".
  const urlJobIdRef = useRef<string | null>(null);
  // The same id, as state, because the render has to know it: the address-requested job opens locked for a reader
  // without Pro instead of bouncing, and a ref read during render would not re-render on its own.
  const [addressJobId, setAddressJobId] = useState<string | null>(null);
  // A detail read that has been superseded by a later one must not write state: the locked read and the Pro
  // read answer the same question and only the newest may decide.
  const detailReadAttemptRef = useRef(0);

  // Static export safe: Read URL query parameters client-side via window.location.search
  useEffect(() => {
    if (typeof window === "undefined") return;
    const params = new URLSearchParams(window.location.search);
    const qSearch = params.get("search") || params.get("q") || "";
    // "cat" is the radar filter panel's own URL name; accepted so an older radar link still filters.
    const qCategory = params.get("category") || params.get("categories") || params.get("cat") || "";
    const qRemote = params.get("remote") === "true";
    // "city" is the parameter the radar's city links shipped with before the list read location.
    const qLocation = params.get("location") || params.get("city") || "";
    const qLevel = params.get("level") || "";
    const qType = params.get("type") || params.get("jobType") || (params.get("internship") === "true" ? "internship" : "");
    const qDate = params.get("datePosted") || params.get("date") || "";
    const qExp = params.get("experience") || params.get("exp") || "";
    const qWorkModel = params.get("workModel") || "";
    const qCountry = params.get("country") || params.get("countryCode") || params.get("country_code") || "";
    const qSalaryMin = params.get("salaryMin") || params.get("salary") || "";
    const qSourceType = params.get("sourceType") || params.get("source") || "";
    const qCompany = params.get("company") || "";
    const qYears = yearsFromUrlParam(params.get("years"));
    const qTab = params.get("tab");
    const qSort = params.get("sort") || params.get("sortBy");
    const qId = params.get("id") || params.get("jobId");
    // The job-function tree's own three params (24 Dec 2026). They have been written to the URL since 18 Dec and were
    // never read back: a direct load or a shared link restored every other filter and left these empty, and the sync
    // effect then DELETED them from the address bar - so the link looked like it had worked while the feed ran
    // unfiltered. Same strip class as #1856 for `search` and `category`: a key added to the writer without a reader.
    const qJobFunctionCategory = params.get("jobFunctionCategory") || "";
    const qJobFunctionSection = params.get("jobFunctionSection") || "";
    const qJobFunctionPill = params.get("jobFunctionPill") || "";

    if (qYears.mode !== "inherit") setSelectedYears(qYears);
    if (qSearch) setSearch(qSearch);
    if (qCategory) setSelectedCategory(qCategory);
    // Owner, 19 Dec 2026: the category a reader picks in the demo's category step is their answer, and the feed they
    // land on has to open on it. The pick lives in `cm_demo_category` (demoCategoryCookie.ts - the cookie the
    // middleware gate already reads), and this page read it back only on a demo arrival (:965, inside the `demo`
    // effect), so a reader who picked Engineering & Software and then reached the real feed had no category at all:
    // the demo served engineering rows, /api/jobs/recommended went out with no category parameter, and the feed
    // answered General Manager, Airline Account Manager and HR titles under a Category control that read "All" while
    // the badge said 1. A URL category is an explicit pick and wins (above). A taxonomy pick is the other vocabulary
    // and is never combined with this one - the bar treats them as alternatives (JobFilterBar.tsx:588) - so nothing is
    // seeded when one is set. A reader who cleared the category on the bar keeps it cleared for this visit.
    else if (!qJobFunctionCategory && !qJobFunctionSection && !qJobFunctionPill && !categoryClearedRef.current) {
      // demoCategoryPick, not the raw value: the step stores a no-pick sentinel when the reader continued without
      // choosing (SPEC 20), and a sentinel must never be seeded as a filter - that is the badge-says-one defect again.
      const pickedCategory = demoCategoryPick(readCookieValue(typeof document !== "undefined" ? document.cookie : "", DEMO_CATEGORY_COOKIE));
      if (pickedCategory) {
        setSelectedCategory(pickedCategory);
        setCategoryFromSetup(pickedCategory);
      }
    }
    // A shared link's job-function pick is a filter, not decoration: it goes back into state here so the request
    // carries it and the sync effect keeps it in the address bar.
    //
    // Not on the demo, though, and this is the one place that has to know it (27 Dec 2026). A guest is deliberately
    // outside the job-function taxonomy: the anon path reads public.jobs_public, which does not carry the
    // job_function columns, so the guest feed keeps the category filter it has and nothing else
    // (src/lib/jobs/jobFunctionFilterV3.ts:10). The demo's own list is a fixed sample minted per legacy category
    // (useDemoFeed.ts:300 posts `{ category }`), so a job-function pick on /demo cannot narrow anything. Restoring it
    // here painted a "Healthcare" chip over the default engineering sample: live, 27 Dec 2026,
    // /demo?jobFunctionCategory=Healthcare returned the same 30 ids as the unfiltered demo while the bar said
    // Healthcare - the page stating something untrue about the list in front of it, which is worse than a link that
    // does nothing. The pick is left unread on the demo, so the sync effect below strips the three params from the
    // address instead of publishing a filter that was never applied.
    // Asked of the address, not of the component's state: the demo flag settles a commit later, and a dependency on it
    // would re-run this read (and re-apply the URL) every time the demo resolved. The address is known here.
    if (!isDemoRoute(window.location.pathname) && (qJobFunctionCategory || qJobFunctionSection || qJobFunctionPill)) {
      setSelectedJobFunction({ category: qJobFunctionCategory, section: qJobFunctionSection, pill: qJobFunctionPill });
    }
    // A stale remote=true next to Remote + Hybrid/Onsite (written by the old handlers) is not a Remote-only link.
    // One value (main, 29 Dec 2026): a link that carries only the legacy remote=true restores the work model itself,
    // so the filter the reader comes back to is the same one value the toggle and the select both read.
    if (!qWorkModel && qRemote) setSelectedWorkModel("remote");
    if (qLocation) setSelectedLocation(qLocation);
    // The globe's city link (?city=..., written by /radar) is an explicit act, not a saved default: the reader
    // picked that city on the map. A saved Country=IN narrowing it is a contradiction - San Francisco plus IN
    // matches nothing, so the drawer's "Explore all 32,409 jobs" landed on an empty feed. The saved row itself is
    // not changed and every other route still applies it; this navigation stops applying it, exactly as if the
    // reader had removed the chip. "all" is the value the bar and the route already read as "no constraint".
    if (params.get("city")) setDismissedSaved((prev) => (prev.includes("countryCode") ? prev : [...prev, "countryCode"]));
    if (qLevel) setSelectedLevel(qLevel);
    if (qType) setSelectedJobType(qType);
    if (qDate) setSelectedDatePosted(qDate);
    if (qExp) setSelectedExperience(qExp);
    if (qWorkModel) setSelectedWorkModel(qWorkModel);
    if (qSalaryMin) setSelectedSalaryMin(qSalaryMin);
    if (qCountry) setSelectedCountryCode(qCountry);
    if (qSourceType) setSelectedSourceType(qSourceType);
    if (qCompany) setSelectedCompany(qCompany);
    if (qSort === "match" || qSort === "newest") setSortBy(qSort);

    if (qTab === "liked" || qTab === "saved") {
      setActiveTab("saved");
    } else if (qTab === "applied") {
      setActiveTab("applied");
    } else if (qTab === "recommended" || qTab === "foryou" || qTab === "all") {
      setActiveTab("recommended");
    }

    if (qId) { urlJobIdRef.current = qId; setAddressJobId(qId); }
    // Prefer the URL, then the id this load started with: the sync may already have deleted it.
    const restoreId = qId || urlJobIdRef.current;
    if (restoreId) {
      const attempt = ++detailReadAttemptRef.current;
      pendingJobIdRef.current = restoreId;
      setDetailLoading(true);
      setDetailStatus(null);
      readLiveJobById(restoreId, isPro)
        .then((result) => {
          if (attempt !== detailReadAttemptRef.current) return;
          setDetailLoading(false);
          if (result.status === "found") {
            pendingJobIdRef.current = null;
            if (result.job.isExpired || result.job.status === "expired" || result.job.status === "closed") {
              setDetailStatus("expired");
            }
            setSelectedJob(result.job);
          } else if (result.status === "missing") {
            // The server said there is no such job: this is the only answer that may clear the id.
            pendingJobIdRef.current = null;
            setDetailStatus("not-found");
          } else {
            // Withheld, not absent. Keep the id so the reader does not lose their place, and do not claim the
            // job is missing; whatever this state renders today, it is not a 404.
            setDetailStatus(null);
          }
        })
        .catch(() => {
          if (attempt !== detailReadAttemptRef.current) return;
          setDetailLoading(false);
          // A failed read is not an absent job either.
          setDetailStatus(null);
        });
    }

    hasInitializedFromUrl.current = true;
    setUrlRestored(true);
  }, [isPro]);

  // Synchronize state changes back to URL query parameters
  useEffect(() => {
    if (!hasInitializedFromUrl.current || !urlRestored) return;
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
    // The debounced value is what the feed uses, but during the debounce window it is still empty while the URL
    // already names a search (a cold load of ?q=engineer restores it into `search`). Writing the debounced value alone
    // deleted the param the load had just read, which is the same strip as the category one (#1856).
    syncParam("search", debouncedSearch || search);
    syncParam("category", selectedCategory);
    syncParam("jobFunctionCategory", selectedJobFunction.category);
    syncParam("jobFunctionSection", selectedJobFunction.section);
    syncParam("jobFunctionPill", selectedJobFunction.pill);
    syncParam("location", selectedLocation);
    syncParam("level", selectedLevel);
    syncParam("type", selectedJobType);
    syncParam("datePosted", selectedDatePosted);
    syncParam("experience", selectedExperience);
    // One spelling (main, 29 Dec 2026). This wrote `remote` as well as `workModel`, so the phone sheet's address bar
    // carried the same filter twice. `remote` is still READ on load, for links that already have it, and it is
    // stripped here once the model has absorbed it - otherwise an old link keeps both spellings in the address bar
    // after arrival, which is the same defect one step later.
    syncParam("workModel", selectedWorkModel);
    syncParam("remote", null);
    syncParam("salaryMin", selectedSalaryMin);
    syncParam("sourceType", selectedSourceType);
    syncParam("company", selectedCompany);
    // While readiness is unknown the URL years param is left as is; once known-unavailable it is dropped.
    if (yearsFilterReady !== null) syncParam("years", yearsToUrlParam(effectiveYears));
    syncParam("country", selectedCountryCode);
    syncParam("sort", sortBy === "newest" ? "newest" : null);
    syncParam("id", selectedJob?.id || pendingJobIdRef.current || null);

    // Clean up legacy aliases. "hidden" is one of them: the Hidden Jobs view is gone from the product (owner,
    // 26 Dec), so an old shared link or bookmark carrying ?hidden=true is stripped on load instead of sitting in the
    // address bar naming a view that no longer exists.
    current.delete("liked");
    current.delete("jobId");
    current.delete("sortBy");
    current.delete("q");
    current.delete("hidden");

    const qs = current.toString();
    const newUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
    syncAddressBar(newUrl);
  }, [
    activeTab,
    debouncedSearch,
    selectedCategory,
    // The effect WRITES the three jobFunction params (:1398-1400) but never listed them, so a pick only reached the URL
    // when it also changed something else in this array. A jobFunction pick clears the coarse category - and if no
    // coarse category was set, clearing it changes nothing, nothing here changes, and the effect never re-runs. That is
    // why a reader with "Category: All" picks Healthcare, presses Confirm, and watches the URL stay bare: the state was
    // right and nothing published it. Verified live 24 Dec on the Pro account: row click (246x37) then Confirm left the
    // URL at /jobs and the list unchanged, while the same pick with a coarse category set would have re-run the effect
    // because clearing that category changes the array.
    selectedJobFunction.category,
    selectedJobFunction.section,
    selectedJobFunction.pill,
    selectedLocation,
    selectedLevel,
    selectedJobType,
    selectedDatePosted,
    selectedExperience,
    remoteOnly,
    sortBy,
    selectedWorkModel,
    selectedSalaryMin,
    selectedSourceType,
    selectedCompany,
    effectiveYearsKey,
    yearsFilterReady,
    selectedCountryCode,
    selectedJob,
    router,
    urlRestored,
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
      // "cat" is the radar filter panel's own URL name; accepted so an older radar link still filters.
    const qCategory = params.get("category") || params.get("categories") || params.get("cat") || "";
      const qRemote = params.get("remote") === "true";
      // "city" is the parameter the radar's city links shipped with before the list read location.
    const qLocation = params.get("location") || params.get("city") || "";
      const qLevel = params.get("level") || "";
      const qType = params.get("type") || params.get("jobType") || (params.get("internship") === "true" ? "internship" : "");
      const qDate = params.get("datePosted") || params.get("date") || "";
      const qExp = params.get("experience") || params.get("exp") || "";
      const qCountry = params.get("country") || params.get("countryCode") || params.get("country_code") || "";
      const qWorkModel = params.get("workModel") || "";
        const qSalaryMin = params.get("salaryMin") || params.get("salary") || "";
      const qSourceType = params.get("sourceType") || params.get("source") || "";
      const qCompany = params.get("company") || "";
      const qTab = params.get("tab");
      const qSort = params.get("sort") || params.get("sortBy");
      const qId = params.get("id") || params.get("jobId");

      // Every history step starts a new selection: a detail still loading for an earlier step must not land on this one.
      const popToken = jobSelectionGateRef.current!.begin();
      const popStillCurrent = () => jobSelectionGateRef.current!.isCurrent(popToken)
        && (new URLSearchParams(window.location.search).get("id") || new URLSearchParams(window.location.search).get("jobId")) === qId;

      yearsEpoch.current++;
      setSelectedYears(yearsFromUrlParam(params.get("years")));
      setSessionFiltersReset(false);
      setSearch(qSearch);
      setSelectedCategory(qCategory);
      // The URL-to-state direction, which the job-function params never had. The pick-to-URL direction works (fixed
      // 24 Dec), but nothing read these three back out of the address bar, so a link, a reload or a shared URL arrived
      // with the filter, the first request was built without it, and the sync effect then rewrote the address bar from
      // the empty state - erasing the param. Measured live on the Pro session: /jobs?jobFunctionCategory=Healthcare
      // loaded, the page requested /api/jobs/recommended?page=1&pageSize=25&... with no jobFunctionCategory at all, and
      // location.href had lost the param by the time the request fired. Restored here, before the first fetch, so the
      // first request carries it rather than the second - a restore after the fetch would flicker unfiltered to
      // filtered, which is the #1856 shape this file already documents.
      // The same rule as the cold load, for the same reason: a Back step onto a demo address must not repaint a
      // job-function chip the demo cannot apply.
      if (isDemoRoute(window.location.pathname)) {
        setSelectedJobFunction({ category: "", section: "", pill: "" });
      } else {
        setSelectedJobFunction({
          category: params.get("jobFunctionCategory") || "",
          section: params.get("jobFunctionSection") || "",
          pill: params.get("jobFunctionPill") || "",
        });
      }
      // The same one-value restore on Back/Forward: the model is the state, and a legacy remote=true with no model
      // beside it restores "remote" rather than a boolean pointing at an empty model.
      setSelectedWorkModel(qWorkModel || (qRemote ? "remote" : ""));
      setSelectedLocation(qLocation);
      setSelectedLevel(qLevel);
      setSelectedJobType(qType);
      setSelectedDatePosted(qDate);
      setSelectedExperience(qExp);
      setSelectedCountryCode(qCountry);
      // The work model was written here a second time, after the one-value restore above, and an empty value undid it.
      setSelectedSalaryMin(qSalaryMin);
      setSelectedSourceType(qSourceType);
      setSelectedCompany(qCompany);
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
          readLiveJobById(qId, isPro)
            .then((result) => {
              if (!popStillCurrent()) return;
              setDetailLoading(false);
              if (result.status === "found") {
                pendingJobIdRef.current = null;
                if (result.job.isExpired || result.job.status === "expired" || result.job.status === "closed") {
                  setDetailStatus("expired");
                }
                setSelectedJob(result.job);
              } else if (result.status === "missing") {
                pendingJobIdRef.current = null;
                setDetailStatus("not-found");
              } else {
                // Same rule on Back/Forward: a withheld read keeps the id and is never called missing.
                setDetailStatus(null);
              }
            })
            .catch(() => {
              if (!popStillCurrent()) return;
              setDetailLoading(false);
              setDetailStatus(null);
            });
        }
      } else {
        pendingJobIdRef.current = null;
        urlJobIdRef.current = null;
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
      // Parent, 10 Dec (#1528): the feed cannot fire until this context settles, so it settles on a timer whatever
      // the reads do. A feed that fires with defaults is recoverable; a feed that never fires is not.
      const contextCapTimer = setTimeout(() => {
        if (!cancelled) setAccessContextReady(true);
      }, CONTEXT_BOOTSTRAP_CAP_MS);
      try {
        // allSettled: a slow or failing Pro/profile read must never strand the signed-in state.
        // On a cold hard navigation the cookie session restore is the slowest read here, and one
        // rejection used to drop every setState below it (permanent guest render until remount).
        // Started together, but only the session gates a guest's first page: a guest has no resume profile and no
        // saved preferences, so those reads can only return null and the feed must not wait for them. Measured
        // 12 Dec on a phone-sized guest load: the profile read held the first page request to 1.2s warm and 4.8s
        // cold, and it could not have changed the request either way.
        const candidatePromise = getCandidateProfile();
        const [authResult] = await Promise.allSettled([getAuthUser()]);
        if (cancelled) return;
        let u = authResult.status === "fulfilled" ? authResult.value : null;
        // A null here is not always a guest. Opened as one, this page sends the feed without an Authorization
        // header, so the route answers as a guest and every card prints "Not scored yet" - and resumeState
        // "none" puts "Upload your resume" on a reader who has one. This bootstrap has no second chance, so a
        // session still on disk buys one retry before the gate opens (owner report, 15 Dec).
        if (!u && hasStoredSession()) {
          await new Promise((resolve) => setTimeout(resolve, AUTH_GATE_RETRY_MS));
          if (cancelled) return;
          const retried = await Promise.allSettled([getAuthUser()]);
          u = retried[0].status === "fulfilled" ? retried[0].value : null;
        }
        hasUser = Boolean(u);
        if (!cancelled) setSessionResolved(true);
        // The identity lands here, not after the preferences read (28 Dec 2026). `setUser` used to sit below the
        // preferences await, which made the reader's identity hostage to a read that has nothing to do with it: page one
        // went out with no identity whenever preferences were slow, and the landing then looked like a re-key of the
        // same question. The two are different events and the page now holds them apart - the identity as soon as the
        // auth read answers, the preferences when they answer. `accessContextReady` still waits for both: it is the
        // signal that the context is settled, and the feed no longer depends on it.
        if (!cancelled) setUser(u);
        if (!u) {
          // Nothing the request carries is still in flight. Open the gate now and let the profile read settle on
          // its own (it is drained so a rejection cannot surface as unhandled).
          candidatePromise.catch(() => null);
          setUser(null);
          // A reader whose session is still on disk is not a reader without a resume: leaving the state at
          // "loading" keeps the card from claiming they never uploaded one.
          if (!hasStoredSession()) setResumeState("none");
          // A stored session keeps the feed waiting: a request sent now would carry no bearer, and the route would
          // answer it as a guest. The grace effect above opens the gate if the session never arrives.
          if (!hasStoredSession() || authGraceOverRef.current) setAccessContextReady(true);
          // The billing answer still decorates the page for a guest - the Pro badge and the paid filter boxes -
          // it just must not gate the feed. Awaited by nothing, so a slow read costs the card nothing.
          void getProAccessStatus(undefined)
            .then((proRes) => {
              // A session that arrived while this read was out has its own plan read. This one asked for nobody, so its
              // "Free" is about nobody and must not land on the reader who is here now.
              if (cancelled || !proRes || hasUser) return;
              // For the same reason it is drawn but not held: the reader who signs in next starts from "not known".
              setIsPro(Boolean(proRes.isPro));
              setIsProDefinitive(Boolean(proRes.isDefinitive));
            })
            .catch(() => null);
          return;
        }
        // Preferences need only the session, and so does the profile read above. Issued together so the first page
        // waits for one round trip rather than two: measured on live (84801731, 390) the profile finished and the
        // preferences read started 4-9ms later, taking another 633-959ms before the feed could leave - the largest
        // single piece of the pre-feed offset that is not the document itself.
        const prefsPromise: Promise<UserPreferences | null> = getUserPreferences(u.id).catch(() => null);
        const candidateResult = await Promise.allSettled([candidatePromise]);
        if (cancelled) return;
        const cp = candidateResult[0].status === "fulfilled" ? candidateResult[0].value : null;
        let resumeReadFailed = candidateResult[0].status === "rejected" || candidateProfileReadFailed();

        // Billing and the tracker are what the page DRAWS (the Pro badge, the saved/applied counts), not what it asks
        // the server for: both job routes resolve entitlement from the session themselves and gate the Pro fields on
        // that answer. They run beside the reads above instead of in front of them, which is what put two serial reads
        // (billing, then tracker+prefs) on the first page's path. The tier is awaited below only because it is already
        // in flight by then - see the note there.
        const proRead = getProAccessStatus(u?.id).catch(() => null);
        const trackerRead: Promise<{ apps: TrackedApplication[]; readFailed: boolean }> = u
          ? readTrackedApplications(u.id)
              .then((read) => ({ apps: read.apps, readFailed: read.readFailed }))
              .catch(() => ({ apps: [] as TrackedApplication[], readFailed: true }))
          : Promise.resolve({ apps: [] as TrackedApplication[], readFailed: false });
        // Preferences are part of the request itself (salary currency, saved filters), so they do gate it - they were
        // just already in flight while the profile read was awaited.
        const prefs: UserPreferences | null = u ? await prefsPromise : null;
        if (cancelled) return;
        // The tier is raced, not awaited: #1528 keeps billing off the first page's critical path, so a stalled read
        // costs the first page TIER_SETTLE_RACE_MS and no more. Within that bound it is normally already resolved
        // (live: 240-669ms against the preferences' 633-959ms), which is what makes the first request deterministic -
        // it goes out once, carrying the reader's preferences AND their tier, instead of depending on whether React
        // coalesced two updates into one render. Past the bound the gate opens with the tier unknown and the answer is
        // applied when it lands; the query key deliberately excludes the tier, so a late one only unlocks the rows on
        // screen (Row 38) and never refetches.
        const tierSettled = await new Promise<{ done: boolean; answer: { isPro?: boolean; isDefinitive?: boolean } | null }>(
          (resolve) => {
            const timer = setTimeout(() => resolve({ done: false, answer: null }), TIER_SETTLE_RACE_MS);
            proRead
              .then((answer) => {
                clearTimeout(timer);
                resolve({ done: true, answer });
              })
              .catch(() => {
                clearTimeout(timer);
                resolve({ done: true, answer: null });
              });
          },
        );
        if (cancelled) return;
        const applyTier = (answer: { isPro?: boolean; isDefinitive?: boolean } | null) => adoptPlan("billing", answer);

        setAccessContextReady(true);
        setCandidate(cp && cp.confirmedAt ? cp : null);
        hasResumeRowRef.current = Boolean(cp);
        // With no profile the other door decides, and it is read below: until it answers, "none" would be a guess.
        setResumeState(cp?.confirmedAt ? "confirmed" : cp ? "unconfirmed" : "loading");
        if (tierSettled.done) applyTier(tierSettled.answer);
        else
          proRead
            .then((answer) => {
              if (!cancelled) applyTier(answer);
            })
            .catch(() => null);
        if (u) {
          setPreferences(prefs);
          // The other door: a resume uploaded at onboarding Step 2 ranks the feed but leaves no
          // candidate_profiles row, so the detail used to tell that user they had no resume. Read beside the
          // rest of the context, never in front of the feed gate: the state above is already drawn.
          fetchOnboardingResumePresence(u.id, undefined, () => { resumeReadFailed = true; })
            .then((presence) => {
              if (presence?.hasUpload) hasResumeRowRef.current = true;
              if (!cancelled) setResumeState(resumeStateFrom(Boolean(cp?.confirmedAt), presence, resumeReadFailed));
            })
            .catch(() => {
              if (!cancelled) setResumeState(resumeStateFrom(Boolean(cp?.confirmedAt), null, true));
            });
        }

        const trackerResult = await trackerRead;
        if (cancelled) return;
        const apps = trackerResult.apps;
        // Empty AND unreadable is the one case the page must not describe as "nothing yet": rows in hand are shown
        // either way, so the flag only decides which sentence the empty list gets.
        setTrackerReadFailed(trackerResult.readFailed && apps.length === 0);
        setTrackedApplications(apps);
        const savedApps = apps.filter((a) => a.stage === "saved");
        setSavedJobIds(savedApps.map((a) => a.jobId || "").filter(Boolean));
        const appliedApps = apps.filter((a) => a.stage === "applied");
        const appliedIds = appliedApps.map((a) => a.jobId || "").filter(Boolean);
        setAppliedJobIds(appliedIds);
        setAppliedCount(appliedApps.length);
      } catch (err) {
        console.warn("Failed to load initial context on jobs page:", err);
        if (!cancelled) setResumeState("failed");
        // The feed gate waits on accessContextReady: a partial context failure must never
        // strand the feed on skeletons, so the context counts as settled even here.
        if (!cancelled) setAccessContextReady(true);
      } finally {
        clearTimeout(contextCapTimer);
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
      // Asked for the reader who is here: without the id the read finds the session first, and a session read that times
      // out answers "nobody", which is a confirmed Free.
      getProAccessStatus(userRef.current?.id).then((res) => adoptPlan("event", res));
    };

    const handlePreferencesUpdate = () => {
      prefsTouchedRef.current = true;
      getAuthUser().then(async (currentUser) => {
        if (!currentUser) return;
        const nextPreferences = await getUserPreferences(currentUser.id);
        if (cancelled) return;
        // Row 120: the seed ran on the first read only, so a floor saved in this visit filtered the feed unseen.
        const before = preferencesRef.current?.minSalary;
        setSelectedSalaryMin((current) => salaryFloorAfterSave(current, before, nextPreferences?.minSalary));
        setPreferences(nextPreferences);
      }).catch((error) => console.warn("Failed to refresh job preferences:", error));
    };

    const handleProfileUpdate = () => {
      handlePreferencesUpdate();
      getCandidateProfile().then(async (cp) => {
        if (cp && cp.confirmedAt) {
          setCandidate(cp);
        } else {
          setCandidate(null);
        }
        let resumeReadFailed = candidateProfileReadFailed();
        const markFailed = () => { resumeReadFailed = true; };
        const presence = await fetchOnboardingResumePresence(undefined, undefined, markFailed).catch(() => { markFailed(); return null; });
        if (cancelled) return;
        setResumeState(resumeStateFrom(Boolean(cp && cp.confirmedAt), presence, resumeReadFailed));
      });
    };

    const handleTrackerUpdate = () => {
      readTrackedApplications(user?.id).then((read) => {
        const apps = read.apps;
        if (!cancelled) {
          setTrackedApplications(apps);
          setTrackerReadFailed(read.readFailed && apps.length === 0);
          const savedApps = apps.filter((a) => a.stage === "saved");
          setSavedJobIds(savedApps.map((a) => a.jobId || "").filter(Boolean));
          const appliedApps = apps.filter((a) => a.stage === "applied");
          setAppliedJobIds(appliedApps.map((a) => a.jobId || "").filter(Boolean));
          setAppliedCount(appliedApps.length);
        }
      })
        // A failed re-read leaves the rows that are already there and says the read failed; it never empties them.
        .catch(() => {
          if (!cancelled) setTrackerReadFailed(true);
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

  // The feed's key deliberately ignores the billing answer, so the first page is one request whatever order the
  // context lands in. That makes a real downgrade the one transition that must still refetch: the rows on screen
  // are the server's Pro rows, and a Free account must not keep reading them. Only a definitive true -> false
  // does it, so the ordinary unknown -> answer path (either way) never fires a second request.
  const prevDefinitiveProRef = useRef<boolean | null>(null);
  useEffect(() => {
    if (!isProDefinitive) return;
    const previous = prevDefinitiveProRef.current;
    prevDefinitiveProRef.current = isPro;
    if (previous === true && isPro === false) setRetryNonce((n) => n + 1);
  }, [isPro, isProDefinitive]);

  const hasConfirmedResume = Boolean(candidate && candidate.confirmedAt);

  // The feed's own answer about whether the demo can be judged yet, in one tested place.
  // A page that has not asked the feed yet is not a page that answered "no": a transient zero-row paint during
  // bootstrap used to resolve the decision to "none" for good, which is why the tour never started for a reader who had
  // just finished onboarding (main, 19 Dec, from the live walk).
  const postDemoGate = resolvePostDemoGateFromPage({
    loading: loadingJobs,
    rows: liveJobs.length,
    requestStartedAt: feedRequestStartedAt,
  });

  // The ceiling on the bounded wait. It starts only once the feed has settled with a scored row - the moment the demo's
  // answer is one status read away - so it never cuts short a slow feed, and a reader whose demo cannot be decided still
  // gets the legacy welcome a few seconds later instead of nothing at all.
  useEffect(() => {
    if (!user?.id || postDemoGate !== "ready" || postDemoDecisionRef.current !== "pending") return;
    const timer = setTimeout(() => resolvePostDemoDecision("none"), POST_DEMO_DECISION_CEILING_MS);
    return () => clearTimeout(timer);
  }, [user?.id, postDemoGate, resolvePostDemoDecision]);

  useEffect(() => {
    // Not decided yet, not "none": the legacy welcome needs a user too, so a pending decision blocks nothing else.
    if (!user?.id) return;
    if (isPro || postDemo) { resolvePostDemoDecision(isPro ? "none" : "demo"); return; }
    // WAIT for the rows before deciding, and judge on the rows themselves: the demo's precondition is that the feed
    // can score this reader, not that a candidate profile is confirmed. Onboarding's step-2 upload writes the resume
    // profile the FEED scores with and does not write candidate_profiles.confirmed_at, so the old check excluded
    // exactly the readers this funnel creates (measured on live, 15 Dec: an account that finished onboarding with a
    // parsed resume, whose feed showed 99%, never saw the demo).
    // The wait/decide choice lives in one tested place. A settled feed with no numeric score on row 0 is a NO, not a
    // wait: leaving it pending meant the reader got neither the demo nor the legacy welcome, which is worse than either.
    if (postDemoGate === "wait") return;
    if (postDemoGate === "none") { resolvePostDemoDecision("none"); return; }
    if (postDemoCheckedRef.current) return;
    postDemoCheckedRef.current = true;
    (async () => {
      try {
        const { data: { session } } = await createClient().auth.getSession();
        // Every path that cannot answer resolves the decision to "none", so the legacy welcome is never left waiting
        // on a demo that will not come.
        if (!session) { resolvePostDemoDecision("none"); return; }
        const res = await fetch("/api/account/status", { headers: { Authorization: `Bearer ${session.access_token}` } });
        if (!res.ok) { resolvePostDemoDecision("none"); return; }
        const status = await res.json();
        const alreadySeen = isPostOnboardingDemoDismissed(user.id);
        const run = shouldRunPostOnboardingDemo({
          onboardingCompletedAt: status?.onboardingCompletedAt ?? null,
          dismissed: alreadySeen,
          enabled: true,
        });
        // A reader who has already had the demo still has the demo as their first tour: the legacy welcome stays shut.
        resolvePostDemoDecision(postDemoOwnsFirstTour({ run, alreadySeen }) ? "demo" : "none");
        // The ceiling may have handed this reader to the welcome while the status read was in flight. One reader, one
        // tour: the demo does not start behind an open welcome.
        if (run && postDemoDecisionRef.current === "demo") setPostDemo("tour");
      } catch {
        resolvePostDemoDecision("none");
      }
    })();
  }, [user?.id, isPro, liveJobs, postDemo, postDemoGate, resolvePostDemoDecision]);
  // Completion ends the tour on the feed (owner, 21 Dec, via main): no navigation, so the reader scrolls and opens what
  // they can and meets payment only at something locked.
  const endPostDemoTour = useCallback(() => {
    // Two records, on purpose. The local one keeps this browser from offering the tour again; the SERVER one is what
    // the feed's one-open-card state is keyed to, so a browser cannot ask for an unmasked row by adding a parameter.
    if (user?.id) markPostOnboardingDemoSeen(user.id);
    setPostDemo(null);
    (async () => {
      try {
        const { data: { session } } = await createClient().auth.getSession();
        if (!session) return;
        await fetch("/api/demo/post-onboarding", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${session.access_token}` },
        });
      } catch {}
    })();
  }, [user?.id]);
  const endPostDemo = useCallback(() => {
    if (user?.id) markPostOnboardingDemoSeen(user.id);
    setPostDemo(null);
  }, [user?.id]);
  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreError, setLoadMoreError] = useState(false);
  // The salary floor is the one filter the feed never loosens by itself (owner, 13 Dec). The reader lifts it, here, and
  // only this control ever sends belowFloor=1.
  const [belowFloor, setBelowFloor] = useState(false);
  const [belowFloorAvailable, setBelowFloorAvailable] = useState(false);
  // A new floor is a new question: the old answer ("show me below it") no longer applies to it.
  useEffect(() => { setBelowFloor(false); }, [selectedSalaryMin]);
  const [autoLoadPaused, setAutoLoadPaused] = useState(false);
  // The way forward must not be taken away by a single answer (owner, 15 Dec, via main). A chain that stops growing
  // in silence is the failure he named, so the tail control is driven by "we still hold a cursor that produced rows"
  // rather than by the last response's hasNextPage alone. The end is PROVEN only when the same cursor has come back
  // empty twice; one empty or truncated answer leaves a control up.
  const [tailEndProven, setTailEndProven] = useState(false);
  const [tailWaitExpired, setTailWaitExpired] = useState(false);
  const lastGoodCursorRef = useRef<string | null>(null);
  const emptyEndStreakRef = useRef<{ cursor: string | null; count: number }>({ cursor: null, count: 0 });
  // One next-page request at a time; reset (abort + stale) when the list query (filters/tab/search/sort) changes.
  const pageLoaderRef = useRef(createNextPageLoader<GetJobsResult>());
  const loadedPageRef = useRef(1);
  const cursorRef = useRef<string | null>(null);
  // Keyset anchor for the feed tail (the cards served past the matched pool): page N+1 continues where N
  // stopped instead of re-reading the newest rows. Cleared with the cursor whenever the query changes.
  const tailCursorRef = useRef<string | null>(null);
  const hasNextPageRef = useRef(false);
  // The lookahead bound counts pages fetched against pages the reader has actually RENDERED. On a degraded answer most
  // fetched rows never survive the filter, so the loader can be three pages ahead of what rendered while the reader is
  // still asking for more - and at that point refillTarget returns null and both automatic paths die, which is the feed
  // that would not scroll (owner, 13 Dec, measured: 36 cards rendered, five pages fetched, six End presses, zero
  // requests). These two allow extra pages per reader gesture, bounded by YIELD rather than by a magic number: the
  // allowance resets whenever a page adds rows, and two consecutive pages that add nothing end the run.
  const gesturePagesRef = useRef(0);
  // YIELD, not gestures: how many decisions in a row have been made without a single new card being RENDERED, and the
  // rendered-card count at the last decision. A reader who is stuck looks like this; a reader who is merely scrolling
  // does not, because their pages render cards. Nothing about event types enters this decision.
  const cardlessDecisionsRef = useRef(0);
  const seenAtDecisionRef = useRef(0);
  const loadMoreSentinelRef = useRef<HTMLDivElement | null>(null);
  /** Whether the tail sentinel is on screen: the reader is at the end of what is rendered (row 48). */
  const sentinelVisibleRef = useRef(false);
  /** The demo's own tail sentinel: the tour's list asks for its next corpus page from here (owner, 19 Dec). */
  const demoCorpusSentinelRef = useRef<HTMLDivElement | null>(null);
  const autoLoadArmedRef = useRef(true);
  // Bounded look-ahead (see refillTarget): the rendered page the reader has read into, the
  // last page the current request chain aims for, and ONE coalesced refill asked for while that
  // chain runs. chainGenRef ends a chain between requests on query reset or unmount.
  const reachedPageRef = useRef(1);
  const refillTargetRef = useRef(1);
  const pendingRefillRef = useRef(false);
  const chainGenRef = useRef(0);
  // Every first-page attempt gets a number, and only the newest may write feed state. A superseded attempt's
  // late failure used to paint the degraded block over rows a newer attempt had already rendered, which reads
  // to the user as "the site is broken" after a successful response.
  const feedAttemptRef = useRef(0);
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

  // The feed gate itself: open when the context settles, or on the deadline once the session is known. A read that
  // never settles must not keep the page-1 request from being issued at all (cold deploy, 11 Dec).
  useEffect(() => {
    if (feedGateOpen) return;
    if (accessContextReady) {
      setFeedGateOpen(true);
      return;
    }
    // The bootstrap timer starts on mount, not once the session is known (28 Dec 2026). The session read takes the
    // cross-tab refresh lock, and gating this timer on `sessionResolved` let a slow lock keep page one from being issued
    // at all: 4 of 61 real /jobs sessions hit supabase_lock_timeout and one died inside 0.9s with the lock firing after
    // the timeout. A page that fetches and reconciles when the session lands is a page; a page that waits for a lock is
    // not. The fetch itself already carries whatever identity the context has when it runs.
    const timer = setTimeout(() => setFeedGateOpen(true), FEED_BOOTSTRAP_GATE_MS);
    return () => clearTimeout(timer);
  }, [accessContextReady, feedGateOpen]);

  // Keep `userRef` ahead of every read of it: declared before the fetch effect, so on the commit where the identity
  // lands this runs first and the fetch that follows in the same commit already sees it.
  useEffect(() => {
    userRef.current = user;
  }, [user]);

  // The reconcile (28 Dec 2026). The first fetch no longer waits for the session, so a signed-in reader can be holding a
  // guest page - masked companies, no personalisation - the moment the identity lands. Re-issue the feed once, and only
  // while the reader has not started reading: a replace under a scrolled reader jumps the list and loses their place,
  // which is the worse of the two failures. A scrolled reader keeps the page they are reading, and the identity lands on
  // their next fetch.
  useEffect(() => {
    if (!user) return;
    if (!firstPageIssuedAsGuestRef.current) return;
    if (identityReconciledRef.current) return;
    identityReconciledRef.current = true;
    const scrolled = typeof window !== "undefined" ? window.scrollY : 0;
    if (scrolled > FEED_RECONCILE_TOP_PX) return;
    setRetryNonce((n) => n + 1);
  }, [user]);

  // Owner, 20 Dec 2026: "back to jobs me tap hoga to /jobs me jahan tap kiya tha wahan aana chahiye". The feed saves
  // itself on the way out - one cleanup rather than a call at every exit - and the back control's link carries
  // resume=1, which is what says the next arrival is a return (a Link is a push, so the tagged entry is gone).
  // Declared above the feed effect on purpose: cleanups run in declaration order, and the feed's own cleanup clears
  // the refs this one reads.

  // Fetch live active jobs from Supabase whenever search, category, filters, sorting, or profile updates
  useEffect(() => {
    // The demo owns this screen, so the feed issues nothing (#4369). This sits above the gate on purpose: with the gate
    // closed the effect sets `loadingJobs`, and a demo in its category phase should show neither a request nor the
    // skeleton. Whatever was in flight is aborted by this effect's own cleanup as the phase changes.
    if (demoOwnsFeed) {
      setLoadingJobs(false);
      return;
    }
    // Wait for the initial auth/account context before the first page-1 request. Firing as a
    // guest while the cookie session is still restoring dooms that request (owner report 6 Dec:
    // it aborts at ~1.6s and a second, personalized request does the real work, doubling feed
    // load). The skeleton stays up until the context settles; the stall guard bounds slow loads.
    if (!feedGateOpen) {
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
    // The saved window is a default, never an override (main, 28 Dec 2026). Once the reader has asked for no window it
    // is dropped from the preferences this request carries, which is where the service folds it in
    // (`service.ts:847`: stricterDatePosted(browsing, preferences.datePosted)). Every other saved preference is
    // untouched.
    const requestPreferences = effectivePreferences && dateWindowClearedByReader(selectedDatePosted)
      ? { ...effectivePreferences, datePosted: null }
      : effectivePreferences;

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

    // The saved preferences the feed service folds into the request: the saved level, the saved date window,
    // the saved company/skill/industry/exclusion predicates. They are not page state, so they are not among the
    // filter fields below, but they narrow or widen the result set exactly like a filter does - a preference
    // sheet save has to clear the rows. Gated the way the service gates them, so a deployment with the owner
    // flag off does not clear rows for preferences the server ignores.
    const savedFeedScope = savedFeedConstraintsEnforced() && effectiveSortBy === "match"
      ? {
          level: preferences?.experienceLevel ?? null,
          // The saved window is a default, not an override: once the reader has said "Any time" it does not travel
          // with the request (main, 28 Dec 2026). `stricterDatePosted` could not express this - it returns "3d" for
          // ("all", "3d"), so the reader's most explicit statement was the one the feed never received.
          datePosted: savedDateWindowFor(selectedDatePosted, preferences?.datePosted),
          excludedTitles: preferences?.excludedTitles ?? null,
          includedCompanies: preferences?.includedCompanies ?? null,
          excludedCompanies: preferences?.excludedCompanies ?? null,
          excludedSkills: preferences?.excludedSkills ?? null,
          industriesInclude: preferences?.preferredIndustries ?? null,
          industriesExclude: preferences?.excludedIndustries ?? null,
          exclusions: preferences?.preferenceExclusions ?? null,
        }
      : null;

    const requestIdentity = feedRequestIdentity(
      { countryCode: queryCountryCode, jobType: queryJobType, workModel: queryWorkModel },
      effectivePreferences
    );
    const queryFields = {
      retryNonce,
      tab: activeTab,
      category: selectedCategory,
      jobFunctionCategory: selectedJobFunction.category,
      jobFunctionSection: selectedJobFunction.section,
      jobFunctionPill: selectedJobFunction.pill,
      search: debouncedSearch.trim(),
      remoteOnly,
      location: selectedLocation,
      level: selectedLevel,
      jobType: queryJobType || requestIdentity.jobTypes,
      countryCode: resolveFeedCountry(queryCountryCode, requestIdentity.country),
      countryChosen: Boolean(queryCountryCode && queryCountryCode !== "all"),
      workModel: queryWorkModel,
      datePosted: selectedDatePosted,
      experience: selectedExperience,
      salaryMin: selectedSalaryMin,
      belowFloor,
      // The number carries the currency it was entered in, so the server does not read an INR target as USD.
      salaryCurrency: salaryFloorCurrency,
      sourceType: selectedSourceType,
      company: selectedCompany,
      excludedTitles: selectedExcludedTitles,
      includedCompanies: selectedIncludedCompanies,
      excludedCompanies: selectedExcludedCompanies,
      requiredYears: effectiveYears,
      savedFeedScope,
      // Not the billing answer: both routes resolve entitlement on the server and answer with the isPro they
      // used, and the page adopts that answer below. Keying on it refired the feed the moment billing landed,
      // which is the second request (and the race) this key exists to avoid.
      sortBy: effectiveSortBy,
      candidateUpdated: effectiveCandidate?.updatedAt || null,
      preferencesUpdated: effectivePreferences?.updatedAt || null,
      // What the request will actually ask for once the explicit choice and the saved row are resolved, from
      // the same helper the pool uses. A saved row without an updatedAt used to leave this key unchanged, so
      // the feed kept the global answer while the bar displayed the saved country.
      requestCountry: requestIdentity.country,
      requestJobTypes: requestIdentity.jobTypes,
      requestWorkModel: requestIdentity.workModel,
    };
    const queryKey = JSON.stringify(queryFields);
    // The same question without the two version markers: they say a read landed, not that the request changed.
    const wireKey = JSON.stringify({ ...queryFields, candidateUpdated: null, preferencesUpdated: null });

    // One object, two views. The query key above carries everything, including the retry counter and the two
    // version markers, so a preferences or candidate version landing late refires the feed. The visible key
    // carries only the fields that decide which rows come back (see visibleFeedKey), because that is the one
    // allowed to take the rows off screen: a field that cannot change the rows must not be able to clear them.
    // Membership, not decoration: the resolved country, job types and work model decide which rows can come
    // back, so a change in them must be allowed to take the old rows off screen. Everything else stays out.
    const visibleKey = visibleFeedKey({
      ...queryFields,
      countryCode: requestIdentity.country,
      jobType: requestIdentity.jobTypes,
      workModel: requestIdentity.workModel,
    });
    // The question this run asks, in state: the render compares it with the question the rows on screen answer.
    setFeedKeyAsked(visibleKey);

    if (queryKey === lastQueryKeyRef.current) {
      return;
    }
    lastQueryKeyRef.current = queryKey;

    // A preferences or profile read landing late re-keys the feed. When it lands with the values the page is already
    // showing, the request it would issue is byte-for-byte the one that just succeeded: keep the rows, skip the call.
    const priorWire = lastWireRef.current;
    const fromReaderChange = prefsTouchedRef.current;
    prefsTouchedRef.current = false;
    if (
      !fromReaderChange &&
      priorWire &&
      priorWire.key === wireKey &&
      Date.now() - priorWire.at < 10_000 &&
      liveJobsRef.current.length > 0
    ) {
      return;
    }

    // Row 69: Back from a card tap returns to the saved list and scroll offset instead of reloading page 1.
    // The Back to jobs control links here with ?resume=1: this arrival is the reader coming back to this list. One
    // arrival, one restore - the marker is dropped from the address, so a reload is a reload.
    const returning = new URLSearchParams(location.search).has("resume");
    const restored = readFeedSnapshot(queryKey, returning);
    // Only once a restore has actually happened: the first run of this effect can compute a different query key from the
    // one the departure saved (identity and preferences have not resolved yet), and a marker spent there leaves the
    // later run that would have matched with nothing to match on.
    if (restored && returning)
      history.replaceState(history.state, "", location.pathname + location.search.replace(/[?&]resume=1/, ""));
    if (restored) {
      chainGenRef.current++;
      feedAttemptRef.current += 1; // a restored snapshot supersedes any attempt still in flight
      pendingRefillRef.current = false;
      autoLoadArmedRef.current = false;
      reachedPageRef.current = restored.p;
      loadedPageRef.current = restored.p;
      refillTargetRef.current = restored.p;
      hasNextPageRef.current = restored.n;
      // The cursor travels with the restored rows: resuming by page number is an OFFSET on the server, and past
      // offset 250 that read costs 23-27 seconds (measured 21 Dec). A snapshot from before this field has none, and
      // null is the old behaviour for a list that had reached its end.
      cursorRef.current = restored.c ?? null;
      lastGoodCursorRef.current = restored.c ?? null;
      emptyEndStreakRef.current = { cursor: null, count: 0 };
      tailCursorRef.current = null;
      seenCursorsRef.current = new Set();
      seenJobIdsRef.current = new Set();
      scrollAnchorRef.current = null;
      liveJobsRef.current = restored.r;
      restoreScrollYRef.current = restored.s;
      setLoadMoreError(false);
      setAutoLoadPaused(false);
      setLoadingMore(false);
      setPage(restored.p);
      setLiveJobs(restored.r);
      rowsOwnerRef.current = user?.id ?? null;
      setFeedKeyOnScreen(visibleKey);
      setAppliedFilterValues(filterValuesRef.current);


      setHasNextPage(restored.n);
      setLoadingJobs(false);
      return;
    }

    pageLoaderRef.current.reset();
    firstPageAbortRef.current?.abort();
    const firstPage = new AbortController();
    firstPageAbortRef.current = firstPage;
    chainGenRef.current++;
    const attempt = ++feedAttemptRef.current;
    // The one test every response and failure goes through before it may touch the feed's state.
    const isCurrentAttempt = () =>
      attempt === feedAttemptRef.current && queryKey === lastQueryKeyRef.current && !firstPage.signal.aborted;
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
    setLoadMoreFailureReason(null);
    setAutoLoadPaused(false);
    // Rows already on screen are the answer until a better one arrives. A re-attempt for the query the reader
    // is looking at (a preferences or candidate version landing late) used to blank the list to skeletons and
    // then repaint it, which is a flicker the reader reads as the site breaking. Skeletons are for a query with
    // nothing to show; a re-attempt for the same query keeps what is there. A failed re-attempt keeps the rows
    // too, and stops: the block is for when there is nothing to show.
    //
    // Owner, 24 Dec 2026: a FILTER change keeps them too. It used to blank the column to 30 skeletons for the
    // length of the request - 4 s on the category chip he tapped, 11 s to a full list - which is the "nothing
    // happens at all" he reported. The rows stay, dimmed and inert (see feedListStale), and the answer replaces
    // them when it lands. `sameVisibleQuery` is what separates "the same list, re-read" (keep it, say nothing)
    // from "a different list, asked for" (keep it, say the strip is updating, and never let a card open).
    const sameVisibleQuery = visibleKey === feedKeyOnScreen;
    const keepRowsOnScreen = liveJobsRef.current.length > 0 && rowsOwnerRef.current === (user?.id ?? null);
    // Rows kept for the SAME question are still this question's answer, so a failure leaves them and paints no
    // block over them (the 11 Dec rule). Rows kept for a DIFFERENT question are not, so a failure takes the error
    // card: that state did not exist while a filter change blanked the list first and therefore never had a
    // stale-but-plausible list to be wrong about.
    const keptRowsAnswerThisQuestion = keepRowsOnScreen && sameVisibleQuery;
    setIsDegraded(false); // a new attempt starts from "nothing has failed yet"
    // A reason and a wait belong to the answer that carried them: a new attempt starts unnamed, so a failure that
    // arrives without a name cannot inherit the last one's sentence.
    setFeedFailureReason(null);
    setFeedRetryAtMs(null);
    setLoadingJobs(!keepRowsOnScreen);
    // Where the list on screen can go on from. If this attempt fails, its rows stay and so does the way past them.
    const held = {
      page: loadedPageRef.current, cursor: cursorRef.current, lastGood: lastGoodCursorRef.current,
      tail: tailCursorRef.current, hasNext: hasNextPageRef.current,
    };
    const settleFailedAttempt = () => {
      setIsDegraded(!keptRowsAnswerThisQuestion);
      setLoadingJobs(false);
      if (!keptRowsAnswerThisQuestion) return;
      setPage(held.page);
      loadedPageRef.current = held.page;
      cursorRef.current = held.cursor;
      lastGoodCursorRef.current = held.lastGood;
      tailCursorRef.current = held.tail;
      hasNextPageRef.current = held.hasNext;
    };
    setPage(1);
    loadedPageRef.current = 1;
    cursorRef.current = null;
    lastGoodCursorRef.current = null;
    emptyEndStreakRef.current = { cursor: null, count: 0 };
    tailCursorRef.current = null;
    hasNextPageRef.current = false;

    const startedAt = Date.now();
    // Whether THIS page is a guest page, read from the identity as it stands when the request goes out. Not `!user`:
    // this closure's `user` is from the render that last ran this effect, and the identity can land between that render
    // and this line - which made a signed-in request look like a guest one and bought a second full query for the same
    // rows (see `userRef`).
    firstPageIssuedAsGuestRef.current = !userRef.current;
    setFeedRequestStartedAt(startedAt);
    getLiveJobs({
      page: 1,
      pageSize: FEED_PAGE_SIZE,
      category: selectedCategory,
      jobFunctionCategory: selectedJobFunction.category,
      jobFunctionSection: selectedJobFunction.section,
      jobFunctionPill: selectedJobFunction.pill,
      search: debouncedSearch,
      remoteOnly,
      location: selectedLocation,
      level: selectedLevel,
      jobType: queryJobType || requestIdentity.jobTypes,
      countryCode: resolveFeedCountry(queryCountryCode, requestIdentity.country),
      countryChosen: Boolean(queryCountryCode && queryCountryCode !== "all"),
      workModel: queryWorkModel,
      datePosted: selectedDatePosted,
      experience: selectedExperience,
      salaryMin: selectedSalaryMin,
      belowFloor,
      // The number carries the currency it was entered in, so the server does not read an INR target as USD.
      salaryCurrency: salaryFloorCurrency,
      sourceType: selectedSourceType,
      company: selectedCompany,
      excludedTitles: selectedExcludedTitles,
      includedCompanies: selectedIncludedCompanies,
      excludedCompanies: selectedExcludedCompanies,
      requiredYears: effectiveYears,
      isPro,
      sortBy: effectiveSortBy,
      candidate: effectiveCandidate,
      preferences: requestPreferences,
      countryEqualityOnly: countryEqualityRef.current,
      signal: firstPage.signal,
    })
      .then((res) => {
        // A request the page itself abandoned is not an answer (28 Dec 2026). The abort came from here - a filter change
        // or a re-render replaced this request - so the previous page stays, nothing is recorded, and no failure is
        // painted over rows that were fine. The newer request owns the screen from here.
        // The early return leaves `loadingJobs` alone on purpose, and this is the assumption it rests on (28 Dec 2026):
        // an abort always comes from the effect that immediately re-issues - a filter change, a re-render, or unmount -
        // so the replacement attempt owns the flag and clears it when it answers. Anything that ever aborts WITHOUT
        // issuing a replacement must clear `loadingJobs` itself, or the page sits on a spinner for ever, which gets
        // reported as "the site is broken" and takes a day to find.
        if (res.aborted) return;
        // Row 250: a press on Try again that fails must not take the list away. "No positions" is not its answer.
        const failed = res.jobs.length === 0 && Boolean(res.isDegraded || (res.error && res.error !== "unknown-category" && res.error !== "forbidden"));
        if (isCurrentAttempt() && failed && keptRowsAnswerThisQuestion) {
          settleFailedAttempt();
        } else if (isCurrentAttempt()) {
          setFeedAnsweredFor(startedAt);
          lastWireRef.current = { key: wireKey, at: Date.now() };
          liveJobsRef.current = res.jobs;
          setLiveJobs(res.jobs);
          setFeedServedRows(res.jobs.length);
          rowsOwnerRef.current = user?.id ?? null;
          // These rows answer the question this run asked: the strip may label them with it, and the next filter
          // change is the only thing that can make them stale again.
          setFeedKeyOnScreen(visibleKey);
          setAppliedFilterValues(filterValuesRef.current);
          const servedFallbackRows = Boolean(res.isDegraded && res.jobs.length > 0);
          reportNonDeadlineDegradedAnswer(res);
          setFallbackRows(servedFallbackRows);
          // Owner report, 26 Dec (his own screenshot): the first load of a cold session painted a handful of cards
          // under a notice claiming the list was wider than his filters, and it stayed on that answer for the life of
          // the page - a reload of the same URL painted 71 cards where the first paint had three, and the request the
          // page had just made answered 25 rows with `hasNextPage: true`. A fallback that served less than a page is
          // therefore re-asked once, after the wait the server itself named (or a short default), because the ranked
          // pool that was still warming is exactly what the next request gets. Once per filter key, so a pool that
          // stays cold cannot become a request loop.
          if (servedFallbackRows && res.jobs.length > 0 && res.jobs.length < FEED_PAGE_SIZE && !fallbackRefillKeysRef.current.has(wireKey)) {
            fallbackRefillKeysRef.current.add(wireKey);
            const waitMs = typeof res.retryAfterMs === "number" && res.retryAfterMs > 0 ? res.retryAfterMs : FEED_SHORT_FALLBACK_REFILL_MS;
            if (fallbackRefillTimerRef.current !== null) clearTimeout(fallbackRefillTimerRef.current);
            fallbackRefillTimerRef.current = setTimeout(() => setRetryNonce((n) => n + 1), waitMs);
          }
          setTotalCount(res.totalCount);
          setTotalCountScope(res.totalCountScope ?? "matched");
          setHasNextPage(Boolean(res.hasNextPage));
          setBelowFloorAvailable(Boolean(res.belowFloorAvailable));
          // Owner, 14 Dec: a fallback page never becomes the reader's anchor. Its rows were not part of the ranked
          // walk, so the cursor it carries is the position the walk was already at; keeping the previous anchor means
          // the next request asks the same place again instead of resuming past rows nobody served.
          if (!servedFallbackRows) cursorRef.current = res.nextCursor ?? null;
          if (!servedFallbackRows && res.nextCursor) lastGoodCursorRef.current = res.nextCursor;
          tailCursorRef.current = res.tailCursor ?? null;
          if (res.nextCursor) seenCursorsRef.current.add(res.nextCursor);
          // Any cursor the server issued is a way forward we hold, whatever a later answer says.
          if (res.nextCursor) lastGoodCursorRef.current = res.nextCursor;
          hasNextPageRef.current = Boolean(res.hasNextPage);
          // The server's own isPro is authoritative for what it sent us. While the client's billing answer
          // is still unknown, adopt it for rendering so a Pro user is not drawn as Free (and a Free user is
          // never drawn as Pro, since the server masks their rows anyway).
          // A server answer of true is the one thing a definitive client answer does not override: the server masks
          // what it sends, so a reader it calls paid is paid, and a client-side read that resolved Free (a
          // subscriptions read that came back with no row) must not mask a payload the server already opened
          // (owner, 15 Dec, on his own Pro feed). The reverse never happens: a server false leaves a definitive
          // client answer in place.
          if (typeof res.isPro === "boolean") adoptPlan("feed", { isPro: res.isPro });
          setEntitlementUnknown(Boolean((res as { entitlementUnknown?: boolean }).entitlementUnknown));
          // Owner bar, 13 Dec: no error page anywhere in the path, and no plausible claim made from no evidence.
          // A failed first load used to fall through to "No positions currently found" unless the error string
          // happened to be exactly "degraded", so a real failure was reported to the reader as an empty market.
          // Empty is a fact about the corpus; an error is a fact about the request. Any failure that leaves nothing
          // to render now takes the error state with its Retry. The two rejections keep their own surfaces below
          // (a forbidden answer has a surface, an unknown category has its own message), so they are excluded here.
          const isRequestFailure = Boolean(res.error) && res.error !== "unknown-category" && res.error !== "forbidden";
          // A signed-in reader's page that carries rows the server itself stamped "not-computed" is not that
          // reader's answer: it is the route's per-user answers read missing, which the route names as an upstream
          // bug ("if most of a page's zeros are not-computed, the bug is upstream in the answers read"). The
          // answers are cached for a minute after a successful read, so one automatic retry usually scores the
          // page; past that the list says so above the cards instead of printing 25 "Not scored yet" tiles that
          // read as "you match nothing". Per-card honesty is untouched: a row nobody scored still prints its own
          // placeholder.
          //
          // The trigger is the server's own stamp on EVERY row, not the absence of a number. A page whose rows
          // simply carry no score field is a page with no scores, which is not a failure and gets no retry and no
          // notice: reading absence as failure is what put a retry and a "scores unavailable" line on pages that
          // had nothing wrong with them.
          const scoresUnavailablePage =
            Boolean(user) &&
            res.jobs.length > 0 &&
            res.jobs.every((job) => job.scoreBasis === "not-computed");
          // Owner, 16 Dec: the card already says "Upload your resume to get the score", and that is the whole
          // message a resumeless reader needs. A line above the list offering a retry is wrong for them - a retry
          // cannot score a reader with no resume - and it was costing a second full page-1 request on every load
          // (measured 15 Dec on the no-resume QA account). So the retry and the line are both kept for a reader who
          // can be scored and dropped when we know there is nothing to score.
          //
          // Neither is decided here. This effect's closure holds the resume state from the moment it was created,
          // which in production is still "loading" when the first response lands, so any test made here is a test of
          // load ordering, not of the reader. The fact is stored with its query key below; the retry effect and the
          // render derivation decide once the presence read has settled.
          // Owner, 14 Dec: the server sets isDegraded whenever it answered degraded, rows or not. What this flag
          // decides is whether the page shows its failure block instead of the list, so the answer only counts as a
          // failure here when it left nothing to show. A fallback that carried rows renders them, and those rows
          // carry their own marking. Rows kept on screen for the SAME question are still that question's answer;
          // rows kept for a different one are not, and a failure over them takes the error card. That is what
          // !keptRowsAnswerThisQuestion says.
          setIsDegraded(Boolean((res.isDegraded && res.jobs.length === 0) || isRequestFailure) && !keptRowsAnswerThisQuestion);
          // Facts only here, never the decision: the notice is derived at render (see showScoresNotice) so it can
          // follow a resume state that settles after this response. A reason the server already gave still wins,
          // because noticeReason prefers it.
          setScoresUnavailableKey(scoresUnavailablePage ? visibleKey : null);
          setFeedWiderSet(Boolean(res.widerSet));
          setFeedOrder(res.order ?? null);
          setFeedRelaxedLabels(res.relaxed?.labels ?? []);
          setFeedDegradedReason(res.degradedReason ?? null);
          // Per response, so a new search clears a window the previous one was served under.
          setFeedWindowDays(typeof res.windowedDays === "number" && res.windowedDays > 0 ? res.windowedDays : null);
          setFeedFailureReason(res.failureReason ?? null);
          setFeedBadRequest(isBadRequest(res.error));
          setFeedRetryAtMs(typeof res.retryAfterMs === "number" ? Date.now() + res.retryAfterMs : null);
          // A rejected request is not a load failure and not an empty result: it goes to the surface
          // that already answers it. Suspended accounts get the app's blocked-account notice (the same
          // stored flag the auth layer sets), everything else gets the page's own paywall.
          if (res.error === "unknown-category") {
            // The server named the category it rejected. Clear it here rather than leaving it pinned in the URL and
            // the chip - clearing the state re-runs this effect without it, so the reader lands on a usable feed.
            setRejectedCategory(res.invalidCategory || selectedCategory);
            setSelectedCategory("");
          }
          if (res.error === "forbidden") {
            if (res.forbiddenSurface === "suspended") {
              try {
                localStorage.setItem("careermonke_blocked_notice", "true");
                window.dispatchEvent(new Event("careermonke_auth_updated"));
              } catch {
                /* storage blocked: the paywall is the recoverable answer */
              }
            } else {
              // Owner, 17 Dec 2026: the entitlement gate sends the reader to the pricing page instead of opening
              // an upgrade screen over the feed. The feed they were reading is the way back after payment.
              const here =
                typeof window !== "undefined" ? window.location.pathname + window.location.search : "/jobs";
              router.push(`/pricing?next=${encodeURIComponent(here)}`);
            }
          }
          setAppliedEligibility(res.appliedEligibility || null);
          setLoadingJobs(false);
          // Page 1 is on screen; warm pages 2-3 in the background, one request after another.
          // Owner, 13 Dec: the list must never end. A degraded answer is exactly when the reader needs the next pages
          // ready - a degraded page 2 is no worse than a degraded page 1, and the wider-set line already tells them the
          // set is wider. Gating the warm-up on !isDegraded left a degraded feed with no lookahead at all.
          if (isRecommended && res.hasNextPage && !res.error) {
            refillTargetRef.current = PREFETCH_PAGES;
            void loadAhead();
          }
        }
      })
      .catch((err) => {
        console.warn("Failed to fetch live jobs:", err);
        if (!isCurrentAttempt()) return;
        // Owner P0 (6 Dec): a failed personalized call must not blank the feed behind the error state
        // when the plain list is fine - retry once without the personalization inputs and keep that
        // list on screen. Only the error state remains if the plain call fails too.
        if (isRecommended && (effectivePreferences || effectiveCandidate)) {
          // The retry is the same request with the personalisation inputs dropped: it must still ask for the
          // reader's saved country and job type, or a retry would quietly widen the feed.
          const retryIdentity = feedRequestIdentity(
            { countryCode: queryCountryCode, jobType: queryJobType, workModel: queryWorkModel },
            effectivePreferences
          );
          getLiveJobs({
            page: 1,
            pageSize: FEED_PAGE_SIZE,
            category: selectedCategory,
            jobFunctionCategory: selectedJobFunction.category,
            jobFunctionSection: selectedJobFunction.section,
            jobFunctionPill: selectedJobFunction.pill,
            search: debouncedSearch,
            remoteOnly,
            location: selectedLocation,
            level: selectedLevel,
            jobType: queryJobType || retryIdentity.jobTypes,
            countryCode: resolveFeedCountry(queryCountryCode, retryIdentity.country),
            countryChosen: Boolean(queryCountryCode && queryCountryCode !== "all"),
            workModel: queryWorkModel,
            datePosted: selectedDatePosted,
            experience: selectedExperience,
            salaryMin: selectedSalaryMin,
      belowFloor,
            // The number carries the currency it was entered in, so the server does not read an INR target as USD.
            salaryCurrency: salaryFloorCurrency,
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
              if (isCurrentAttempt() && !res.error && !(res.isDegraded && res.jobs.length === 0)) {
                setFeedAnsweredFor(startedAt);
                liveJobsRef.current = res.jobs;
                setLiveJobs(res.jobs);
                rowsOwnerRef.current = user?.id ?? null;
                setFeedKeyOnScreen(visibleKey);
                setAppliedFilterValues(filterValuesRef.current);
                const servedFallbackRows = Boolean(res.isDegraded && res.jobs.length > 0);
                reportNonDeadlineDegradedAnswer(res);
                setFallbackRows(servedFallbackRows);
                // This answer's own labels, never the ones a previous filter set left behind (row 356).
                setFeedRelaxedLabels(res.relaxed?.labels ?? []);
                setTotalCount(res.totalCount);
                setTotalCountScope(res.totalCountScope ?? "matched");
                setHasNextPage(Boolean(res.hasNextPage));
                if (!servedFallbackRows) cursorRef.current = res.nextCursor ?? null;
                if (!servedFallbackRows && res.nextCursor) lastGoodCursorRef.current = res.nextCursor;
                tailCursorRef.current = res.tailCursor ?? null;
                if (res.nextCursor) seenCursorsRef.current.add(res.nextCursor);
                // Any cursor the server issued is a way forward we hold, whatever a later answer says.
                if (res.nextCursor) lastGoodCursorRef.current = res.nextCursor;
                hasNextPageRef.current = Boolean(res.hasNextPage);
                setAppliedEligibility(res.appliedEligibility || null);
                setIsDegraded(false);
                setLoadingJobs(false);
              } else if (isCurrentAttempt()) {
                settleFailedAttempt();
              }
            })
            .catch(() => {
              if (isCurrentAttempt()) settleFailedAttempt();
            });
          return;
        }
        if (!isCurrentAttempt()) return;
        settleFailedAttempt();
      });
    // loadAhead is this render's closure over the same query; queryKey above owns re-running.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [
    retryNonce,
    selectedCategory,
    // The job function is a filter this effect passes to getLiveJobs, and it was not in this list: a pick changed
    // state, the effect did not re-run, and no request was made at all (live, 24 Dec - the taxonomy control's pick
    // left "Active:" empty and fired nothing). Same class as #3445's dependency array.
    selectedJobFunction.category,
    selectedJobFunction.section,
    selectedJobFunction.pill,
    debouncedSearch,
    remoteOnly,
    selectedLocation,
    selectedLevel,
    selectedJobType,
    selectedCountryCode,
    dismissedSaved,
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
    feedGateOpen,
    accessContextReady,
    user,
    sortBy,
    activeTab,
    candidate,
    preferences,
    demoOwnsFeed,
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
    // The continuation asks the same question as the first page, so it drops the declined window the same way
    // (`service.ts:847`); a page 2 that re-applied it would undo the reader's choice halfway down the list.
    const requestPreferences = effectivePreferences && dateWindowClearedByReader(selectedDatePosted)
      ? { ...effectivePreferences, datePosted: null }
      : effectivePreferences;
    // The same identity the first page uses. Without this the load-ahead asks for a second page with no country
    // and no job type while the first page is filtered to the reader's saved ones: page 1 of their jobs, page 2 of
    // everyone's, and nothing on screen would say so.
    const continuationIdentity = feedRequestIdentity(
      { countryCode: queryCountryCode, jobType: queryJobType, workModel: queryWorkModel },
      effectivePreferences
    );
    setLoadingMore(true);
    setLoadMoreError(false);
    setLoadMoreFailureReason(null);
    let outcome: PageLoadOutcome = "applied";
    let requested = 0;
    let grew = false;
    let stalled = false;
    // The server said there is more and handed no continuation: the held cursor is kept and the reader gets Retry.
    let missingContinuation = false;

    try {
    while (!stalled && !missingContinuation && gen === chainGenRef.current && hasNextPageRef.current && loadedPageRef.current < refillTargetRef.current) {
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
            jobFunctionCategory: selectedJobFunction.category,
            jobFunctionSection: selectedJobFunction.section,
            jobFunctionPill: selectedJobFunction.pill,
            search: debouncedSearch,
            remoteOnly,
            location: selectedLocation,
            level: selectedLevel,
            jobType: queryJobType || continuationIdentity.jobTypes,
            countryCode: resolveFeedCountry(queryCountryCode, continuationIdentity.country),
            countryChosen: Boolean(queryCountryCode && queryCountryCode !== "all"),
            workModel: queryWorkModel,
            datePosted: selectedDatePosted,
            experience: selectedExperience,
            salaryMin: selectedSalaryMin,
      belowFloor,
            // The number carries the currency it was entered in, so the server does not read an INR target as USD.
            salaryCurrency: salaryFloorCurrency,
            sourceType: selectedSourceType,
            company: selectedCompany,
            excludedTitles: selectedExcludedTitles,
            includedCompanies: selectedIncludedCompanies,
            excludedCompanies: selectedExcludedCompanies,
            requiredYears: effectiveYears,
            isPro,
            sortBy: effectiveSortBy,
            candidate: effectiveCandidate,
            preferences: requestPreferences,
            countryEqualityOnly: countryEqualityRef.current,
            signal,
          }),
        (res) => {
          // Forbidden pages are failures: nothing is applied and the cursor stays put. A DEGRADED page is not a
          // failure any more (owner, 13 Dec: the list must never end). Treating it as one threw away every continuation
          // of a degraded feed, which is the state his account was in, and the loader showed Retry instead of the next
          // rows. Its rows are real rows; the wider-set line is what tells the reader what they are.
          // The reason the continuation failed travels with the throw: the tail names the read that failed, and the
          // rows above it are untouched.
          // A degraded continuation is the degraded state, not a failure (owner, 15 Dec, from a live Sentry event:
          // six of these reached the error reporter as exceptions from three readers in two hours). The answer says
          // the read did not finish in time, and the page already has the surface for that - the wider-set notice
          // above the list. So it renders that, keeps the rows it has, keeps Retry, and stops asking. Throwing here
          // reported a handled state as a bug and gave the reader the generic failure copy instead of the state the
          // answer named.
          // A slow pool is a state, not an outage and not the end of the list (keeper, 15 Dec: 398 cards, then a 200
          // with no rows and a degraded reason, and the page said "couldn't load more"). Nothing is claimed that was
          // not observed: no "no more jobs", and no widened-set notice, because no wider rows were shown.
          if (!res.error && res.isDegraded && res.jobs.length === 0) {
            setFeedDegradedReason(res.degradedReason ?? "pool-timeout");
          }
          // A continuation can be the page that hits the timeout and comes back windowed. The head of the list is then
          // narrower than the list above it, so the line has to say so - but a later healthy page must not erase a
          // window an earlier page was served under, which is why this only ever sets.
          if (typeof res.windowedDays === "number" && res.windowedDays > 0) setFeedWindowDays(res.windowedDays);
          // Row 356: the ladder gives way one filter per page, so the pages after the first are where the second and the
          // third filter go. Only page 1's labels reached the notice, so the list named one and had dropped three. Same
          // rule as the window above: a page adds what it gave up, and only a new first page clears the set.
          if (res.relaxed?.labels?.length) {
            const gaveUp = res.relaxed.labels;
            setFeedRelaxedLabels((named) => mergeRelaxedLabels(named, gaveUp));
          }
          if (res.error) {
            // A degraded answer is a state the page knows how to name, not an anonymous failure (owner, 15 Dec, from
            // a live Sentry event: six of these reached the error reporter as exceptions from three readers in two
            // hours). The notice above the list says which fallback it was, so the reader is told what happened
            // rather than "couldn't load more". The throw stays because it is the loader's only way to say "pause
            // here and offer Retry at this cursor" - it is control flow, and the error reporter no longer sees it.
            setLoadMoreFailureReason(res.failureReason ?? null);
            if (res.error === "degraded" && res.failureReason === "search-deadline") {
              // No new page was served. Keep the current rows and cursor, and show the named Retry state below them.
              throw new Error("degraded");
            }
            if (res.error === "degraded" && !res.failureReason) {
              // No named read: the answer is the read running out of budget. The notice above the list says which
              // fallback it was, and this is not a client error, so the throw carries the bare name and the reporter
              // skips it. A degraded answer that DOES name a read keeps the named sentence and is reported as before.
              // Only when the reason is one the notice can speak to. This used to be `res.widerSet !== false`, which
              // was true for every degraded answer that did not carry the flag - so an unrecognised reason opened the
              // notice with the default sentence, "wider than your filters", about a list that had stopped short.
              setFeedWiderSet(res.widerSet === true || raisesDegradedNotice(res.degradedReason));
              setFeedDegradedReason(res.degradedReason ?? null);
              throw new Error("degraded");
            }
            throw new Error(res.failureReason ? `${res.error}:${res.failureReason}` : res.error);
          }
          // Server order kept; ids already shown or repeated within this page are skipped.
          const prevRows = liveJobsRef.current;
          const nextRows = appendPage(prevRows, res.jobs);
          setFeedServedRows((n) => n + res.jobs.length);
          const added = nextRows.slice(prevRows.length);
          if (added.length) {
            grew = true;
            // The page yielded: the per-gesture allowance starts again.
            gesturePagesRef.current = 0;
          }
          if (added.length) {
            // Re-ranking may place new cards above the reader; remember their card to hold it in place.
            scrollAnchorRef.current ??= readScrollAnchor();
          }
          const continuation = nextContinuation(sentCursor, res);
          missingContinuation = continuation.missing;
          stalled = !continuation.missing && isStalledCursor(sentCursor, res, seenCursorsRef.current);
          if (res.nextCursor) seenCursorsRef.current.add(res.nextCursor);
          // Any cursor the server issued is a way forward we hold, whatever a later answer says.
          if (res.nextCursor) lastGoodCursorRef.current = res.nextCursor;
          liveJobsRef.current = nextRows;
          setLiveJobs(nextRows);
          setHasNextPage(Boolean(res.hasNextPage));
          // A page whose continuation went missing does not advance the counter: Retry re-asks this same request, so the
          // page number and the cursor it holds stay in step.
          if (!continuation.missing) {
            setPage(nextPage);
            loadedPageRef.current = nextPage;
          }
          cursorRef.current = continuation.cursor;
          if (added.length > 0 && !res.nextCursor && !res.hasNextPage) {
            // Owner, 17 Dec, via main, from the live walk on build 32a3acfe: the feed ended honestly at 417 cards -
            // hasNextPage false, no cursor - and the tail still offered "Load More Positions". A control that
            // offers a way forward that does not exist is the same lie as a page promising more with no cursor.
            //
            // A page that SERVED rows and answered "no next page, no cursor" is the end: nothing was swallowed, so the
            // twice-empty protection below does not apply. The held cursor stops being a way forward, and the tail
            // stops offering one.
            if (sentCursor) lastGoodCursorRef.current = null;
            setTailEndProven(true);
          } else if (added.length > 0) {
            // This cursor produced rows: it stays a way back in even if a later answer about it says otherwise.
            if (sentCursor) lastGoodCursorRef.current = sentCursor;
            emptyEndStreakRef.current = { cursor: null, count: 0 };
            if (tailEndProven) setTailEndProven(false);
          } else if (!res.nextCursor && !res.hasNextPage) {
            const streak = emptyEndStreakRef.current;
            const count = streak.cursor === sentCursor ? streak.count + 1 : 1;
            emptyEndStreakRef.current = { cursor: sentCursor ?? null, count };
            // Twice empty at the same cursor is an answer; once is a truncated read, and a truncated read is not an end.
            if (count >= 2) setTailEndProven(true);
          }
          tailCursorRef.current = res.tailCursor ?? null;
          hasNextPageRef.current = Boolean(res.hasNextPage);
          if (res.totalCount) setTotalCount(res.totalCount);
          if (res.totalCountScope) setTotalCountScope(res.totalCountScope);
        },
        // The tail shows Retry in place of Load More, which reads as the end of the list; without this the
        // failure is invisible in the dashboards and a broken feed looks like a short one.
        (error) => {
          // A degraded continuation is the read running out of budget, and the tail already shows it with Retry.
          // Reporting it as a client error turns a handled state into a bug in the error tracker (15 Dec: 6 events,
          // 3 readers, in two hours). Every other failure is still reported.
          if (error instanceof Error && error.message === "degraded") return;
          reportClientError(error instanceof Error ? error : new Error(`jobs continuation failed: ${String(error)}`));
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
    if (missingContinuation) {
      // Retry at this same continuation (the sent cursor is still held), never a queued refill and never a restart.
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
  const reachPage = (page: number, opts?: { gesture?: boolean }) => {
    reachedPageRef.current = Math.max(reachedPageRef.current, page);
    // Did anything actually RENDER since the last decision? If not, the feed is swallowing rows, which is the only
    // state that earns the escape.
    const seenNow = seenJobIdsRef.current.size;
    if (seenNow > seenAtDecisionRef.current) cardlessDecisionsRef.current = 0;
    else cardlessDecisionsRef.current += 1;
    seenAtDecisionRef.current = seenNow;
    if (pageLoaderRef.current.busy) {
      pendingRefillRef.current = true;
      return;
    }
    const normal = nextRefillTarget({
      loaded: loadedPageRef.current,
      reached: reachedPageRef.current,
      hasNextPage: hasNextPageRef.current,
      gesturePages: gesturePagesRef.current,
      cardlessPages: cardlessDecisionsRef.current,
      ceiling: PAGE_GESTURE_CEILING,
      // True only for a decision a real gesture produced (wheel, key, touch). Owner, 16 Dec, via main: this used to be
      // the literal `true`, so the gesture check inside nextRefillTarget was a no-op and the reader's own scroll was
      // refused by the cardless gate. The automatic paths pass nothing and keep the yield rule.
      // Row 48: a real gesture still buys the escape, and so does a reader who has scrolled to a sentinel they can see.
      // `readerScrolledRef` is the page's own "the reader moved this, not us" signal, so a stationary reader and our
      // own anchor correction still cannot take it.
      gestureEscapeAllowed: refillEscapeAllowed({
        gesture: opts?.gesture === true,
        sentinelVisible: sentinelVisibleRef.current,
        readerScrolled: readerScrolledRef.current,
      }),
    });
    if (normal === null) return;
    // Count a page taken on the yield escape, so one gesture cannot pull the whole feed.
    if (normal !== refillTarget(loadedPageRef.current, reachedPageRef.current)) gesturePagesRef.current += 1;
    const target = normal;
    refillTargetRef.current = target;
    void loadAhead();
  };

  // Load More / Retry: the user's own intent. Retry resumes the unfinished chain at the failed
  // continuation; otherwise one more bounded refill.
  const handleLoadMore = () => {
    // Re-probe the last cursor that produced rows when the page no longer holds one: asking is the reader's right, and
    // a response that cleared the cursor does not get to take it away.
    if (!cursorRef.current && lastGoodCursorRef.current) {
      cursorRef.current = lastGoodCursorRef.current;
      // The refill gate reads this ref, not the state, so the way forward has to be visible to it too.
      hasNextPageRef.current = true;
    }
    // The control is OFFERED off the state (tailCanAsk reads hasNextPage) while the chain GATES off this ref, and the two
    // can disagree: every page-1 fetch clears the ref at its start (line ~1879) and only sets the state when its answer
    // lands. A press inside that window is accepted by a control that is on screen, produces no request, and leaves the
    // reader looking at a button that did nothing - the shape measured at the 267-card stop, where the press issued no
    // request at all. If the page is offering the reader a way forward, the gate has to honour it.
    if (tailCanAsk) hasNextPageRef.current = true;
    autoLoadArmedRef.current = false;
    if (refillTargetRef.current <= loadedPageRef.current) refillTargetRef.current = loadedPageRef.current + PREFETCH_PAGES;
    void loadAhead();
  };

  // A loader that never settles is the second way to the same silence (owner, 15 Dec, via main): while "Loading
  // Positions..." is on screen the tail control is suppressed, so a stuck loader hides the only way forward. After
  // TAIL_WAIT_MS with nothing settling, the control comes back regardless of what the loader thinks it is doing.
  useEffect(() => {
    if (!loadingMore && !loadingJobs) {
      setTailWaitExpired(false);
      return;
    }
    const t = setTimeout(() => setTailWaitExpired(true), TAIL_WAIT_MS);
    return () => clearTimeout(t);
  }, [loadingMore, loadingJobs]);

  // getLiveJobs always reports hasNextPage; a totalCount fallback would show a phantom button once
  // duplicates are dropped (shown < total while the server has no next page).
  // The server's flag, OR a cursor we still hold that has produced rows and whose end is not proven. The second half
  // is the rule: no single response can leave the reader with a list that has stopped growing and nothing to press.
  const tailCanAsk = Boolean(hasNextPage) || (!tailEndProven && Boolean(lastGoodCursorRef.current));
  const canLoadMore = activeTab === "recommended" && tailCanAsk;

  /**
   * The demo's list asks for its next page from its own tail.
   *
   * Owner, 19 Dec: "List khatam nhi honi chyiye". The tour's rows come from the demo read, not from the feed, so the
   * feed's sentinel never fires for them - this is that sentinel for the demo's list. It asks while the server says
   * there is more, appends, and leaves what is already on screen where it is: no spinner replaces rows and nothing
   * scrolls the reader anywhere. The margin is the same one the feed's sentinel uses, so the next page is in flight
   * before the reader reaches the end of what is drawn.
   */
  // The loader is taken out of the feed object because it is stable (a useCallback with no dependencies) while the
  // object around it is not: depending on `demoFeed` itself would re-register the observer on every render, which is
  // the failure the exhaustive-deps warning exists to point at rather than to cause.
  const loadMoreDemoPage = demoFeed.loadMore;
  useEffect(() => {
    if (!demo || demoPhase !== "tour") return;
    if (!demoFeed.hasMore || demoFeed.loadingMore) return;
    const el = demoCorpusSentinelRef.current;
    if (!el || typeof IntersectionObserver === "undefined") return;
    const observer = new IntersectionObserver(
      (entries) => {
        if (entries.some((entry) => entry.isIntersecting)) loadMoreDemoPage();
      },
      { rootMargin: "600px 0px" }
    );
    observer.observe(el);
    /* A first page that does not fill the viewport has nothing to scroll. Measured live, 19 Dec 2026: three cards on a
       900px viewport put the sentinel at top 951 with the document barely taller than the screen, so the reader could
       not move it into view, the observer had no change to report, and the list never advanced on scroll - the button
       was the only way on. Once the list was long the same sentinel at the same height worked on every scroll. So when
       the tail is already at or above the fold there is nothing to wait for: ask once, here. loadMore is guarded against
       a second call in flight, and an appended page re-runs this effect, so a list that still does not fill the viewport
       chains until it does - and stops the moment the server says there is no more. */
    if (el.getBoundingClientRect().top <= (typeof window !== "undefined" ? window.innerHeight || 0 : 0)) {
      loadMoreDemoPage();
    }
    return () => observer.disconnect();
  }, [demo, demoPhase, demoFeed.hasMore, demoFeed.loadingMore, demoFeed.rows.length, loadMoreDemoPage]);

  // Keep the feed supplied while scrolling on every screen size. Cards the reader has seen drive the
  // bounded refill; the tail sentinel is the fallback when the reader outruns the network, and it still
  // needs a fresh downward gesture (anchoring after an append is not input).
  useEffect(() => {
    const el = loadMoreSentinelRef.current;
    // Owner, 17 Dec, via main: only the PAUSE stops the reader being heard. The error state keeps its own control (Retry)
    // and page-1 loading has no tail to ask from, so both keep the early return they always had - widening this to every
    // non-automatic state let a gesture fire from an error page and ask without the cursor the Retry control would have
    // carried, which broke "a retry after a 503 must be able to succeed" (retryAfterErrorGrows.test.tsx:70).
    if (!el || !canLoadMore || loadMoreError || loadingJobs || typeof IntersectionObserver === "undefined") return;
    // The automatic path may pause, the reader's own ask may not. This effect registers the wheel, key, touch and
    // pointer listeners as well as the observers, and it used to return early on autoLoadPaused - so the anti-spin
    // pause that stops the AUTOMATIC refill also stopped the reader's keys from being heard at all. Measured on build
    // 32a3acfe at the bottom of the document: 417 cards, the sentinel 559px inside a 720px viewport, zero requests in
    // flight, five real PageDown presses producing nothing, and then one press of the button - which calls
    // handleLoadMore directly and never goes through this effect - producing two requests immediately.
    //
    // So only the observers are gated on the pause. A gesture still reaches reachPage with gestureEscapeAllowed, which
    // nextRefillTarget bounds to one bounded refill, so a paused feed cannot be driven past what the reader asked for.
    const automaticPaused = Boolean(autoLoadPaused);
    // Declared, constructed and disconnected in plain statements: scripts/test-lifecycle-cleanup.ts pairs an
    // acquisition to its cleanup by binding text, and an observer built inside a conditional expression reads to it as
    // an acquisition with no binding at all - which is how the first cut of this change was refused.
    let observer: IntersectionObserver | null = null;
    if (!automaticPaused) {
      observer = new IntersectionObserver(
        (entries) => {
          sentinelVisibleRef.current = entries.some((e) => e.isIntersecting);
          if (autoLoadArmedRef.current && entries.some((e) => e.isIntersecting)) {
            autoLoadArmedRef.current = false;
            reachPage(loadedPageRef.current);
          }
        },
        { rootMargin: "400px 0px" }
      );
      observer.observe(el);
    }
    // Only cards that are actually on screen count. Initial callbacks of a recreated observer report the
    // same visible cards again, and appended/re-ranked cards land off screen (see the scroll anchor), so
    // neither adds progress; reading past a page's worth of cards does.
    let cardObserver: IntersectionObserver | null = null;
    if (!automaticPaused) cardObserver = new IntersectionObserver((entries) => {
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
    document.querySelectorAll("[data-job-id]").forEach((card) => cardObserver?.observe(card));
    let frame = 0;
    let touchY: number | null = null;
    // A gesture near the tail during a running chain is not lost: reachPage keeps ONE pending refill.
    const armFromInput = (opts?: { keepAllowance?: boolean }) => {
      autoLoadArmedRef.current = true;
      // A fresh gesture gets a fresh allowance: the reader is asking for more, and the last gesture's budget says
      // nothing about this one. A scroll-derived arm keeps the allowance it has (row 48): a drag emits a scroll event
      // per frame, and a fresh allowance on each of them would make PAGE_GESTURE_CEILING unreachable for exactly the
      // reader the ceiling exists to bound.
      if (opts?.keepAllowance !== true) gesturePagesRef.current = 0;
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(() => {
        const rect = el.getBoundingClientRect();
        if (autoLoadArmedRef.current && rect.top <= window.innerHeight + 400 && rect.bottom >= -400) {
          autoLoadArmedRef.current = false;
          reachPage(loadedPageRef.current, { gesture: true });
        }
      });
    };
    const onWheel = (event: WheelEvent) => { if (event.deltaY > 0) armFromInput(); };
    const onKey = (event: KeyboardEvent) => {
      // event.target is not always an Element: a keydown dispatched on the document arrives with target = document,
      // which has no closest, and reading it threw an unhandled TypeError for real readers (Sentry CAREERMONKE-7).
      if (event.repeat || isTextFieldEventTarget(event.target)) return;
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
    // Row 48: a reader who DRAGS the scrollbar produces scroll events and no wheel, key or touch, so the jump credit
    // was never armed for them and the list could stop at the tail while the server still had rows - the one reader
    // path the wheel-only arming left uncovered (measured shape: five cards, ten gestures, Load More still offered).
    // The button being held is what tells a drag from a scroll nobody asked for: Chrome's own scroll anchoring and a
    // programmatic jump both move the page with no pointer down, and arming on those is how a feed pulls itself.
    let pointerHeld = false;
    const onPointerHeld = () => { pointerHeld = true; };
    const onPointerFree = () => { pointerHeld = false; };
    const onScroll = () => {
      if (programmaticScrollRef.current) return;
      onReaderInput();
      if (pointerHeld) armFromInput({ keepAllowance: true });
    };
    window.addEventListener("scroll", onScroll, { passive: true });
    const pointerHeldEvents = ["pointerdown", "mousedown"] as const;
    const pointerFreeEvents = ["pointerup", "mouseup", "pointercancel"] as const;
    pointerHeldEvents.forEach((n) => window.addEventListener(n, onPointerHeld, { passive: true, capture: true }));
    pointerFreeEvents.forEach((n) => window.addEventListener(n, onPointerFree, { passive: true, capture: true }));
    window.addEventListener("blur", onPointerFree);
    const inputEvents = ["wheel", "touchmove", "pointerdown", "mousedown", "keydown"] as const;
    inputEvents.forEach((n) => window.addEventListener(n, onReaderInput, { passive: true, capture: true }));
    window.addEventListener("wheel", onWheel, { passive: true });
    window.addEventListener("keydown", onKey);
    window.addEventListener("touchstart", onTouchStart, { passive: true });
    window.addEventListener("touchmove", onTouchMove, { passive: true });
    return () => {
      // Paired plainly: the lifecycle scanner matches an acquisition to a cleanup by the same binding text, and
      // `observer?.disconnect()` reads to it as no cleanup at all (scripts/test-lifecycle-cleanup.ts).
      if (observer) observer.disconnect();
      if (cardObserver) cardObserver.disconnect();
      cancelAnimationFrame(frame);
      inputEvents.forEach((n) => window.removeEventListener(n, onReaderInput, { capture: true }));
      window.removeEventListener("scroll", onScroll);
      pointerHeldEvents.forEach((n) => window.removeEventListener(n, onPointerHeld, { capture: true }));
      pointerFreeEvents.forEach((n) => window.removeEventListener(n, onPointerFree, { capture: true }));
      window.removeEventListener("blur", onPointerFree);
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


  /**
   * Whether the reader has narrowed the list themselves - any filter, or the field they picked (25 Dec 2026).
   *
   * Declared above the feed memo because the memo runs before the filter badge's own count, which is computed further
   * down the component.
   *
   * `selectedCategory` is deliberately NOT part of it. That field is one the page writes for itself: the demo's own
   * category seed and the filter sync both set it (the pricing return writes the tour's category into it and rewrites
   * the query string), so counting it would read the page's own write as the reader narrowing the feed and drop the
   * tour's open row - the exact state `guestDemoFunnel`, `demoFunnelA11y` and `demoCategorySwitch` pin as one that must
   * survive. The reader's own category pick does count, because since 24 Dec the bar writes it as the job-function
   * pick below (and sets `category` alongside it, which is why the pick is the signal and the legacy field is not).
   */
  const readerNarrowedFeed = Boolean(
    search.trim() ||
      selectedJobFunction.category ||
      selectedJobFunction.section ||
      selectedJobFunction.pill ||
      selectedCountryCode ||
      selectedLocation ||
      selectedLevel ||
      selectedJobType ||
      selectedWorkModel ||
      remoteOnly ||
      (selectedDatePosted && selectedDatePosted !== "all" && selectedDatePosted !== "Any time") ||
      (selectedExperience && selectedExperience !== "all" && selectedExperience !== "All Experience") ||
      selectedSalaryMin ||
      selectedSourceType ||
      selectedCompany ||
      selectedExcludedTitles.length ||
      selectedIncludedCompanies.length ||
      selectedExcludedCompanies.length
  );

  // Filtered Jobs based on activeTab and the client-side secondary filters
  const filteredJobs = useMemo(() => {
    // Demo (owner, 14 Dec): the rows the demo session minted are already scoped to the chosen category and already
    // unmasked, so the page's own filter pipeline never runs on them - a saved filter would
    // silently empty the tour. After the pricing return the guest feed's masked rows stay, with the one open row on
    // top, which is the state the funnel exists to end in.
    // Before the demo's own state is known, render nothing rather than the guest feed: the masked rows of a guest feed
    // arriving first and being replaced by the demo's unmasked ones is a flash that reads as "masked on one pass,
    // unmasked on another" (keeper, 14 Dec). Same rule during the tour: the demo's rows or skeletons, never the feed's.
    if (demo && !demoResolved) return [];
    // The category step is a full-screen overlay over the page, and nothing behind it is read: the chooser is the whole
    // screen, so a list built under it is work nobody sees. Measured on build a308d0ca, signed out, /demo: 75 masked
    // cards rendered under the overlay on the demo's first screen - wasted work on a phone and a list visible at the
    // edges. Nothing leaks (they are masked) and nothing changes when the chooser is answered, because the tour's own
    // rows replace whatever is here.
    if (demo && demoPhase === "category") return [];
    if (demo && demoPhase === "tour") return demoFeed.rows;
    // The post-onboarding demo: its own unmasked ten while the tour runs, and the masked feed again if the read
    // cannot answer (already demoed, flag off, expired token) - the reader is never left on an empty page.
    if (postDemo === "tour" && postDemoFeed.rows.length) return postDemoFeed.rows;
    // The tour's open row is a promotion, and it does not outrank the reader's own pick (25 Dec 2026). It was pinned
    // to the top of EVERY category page: signed in as a Free reader on build 503651c1, the same semiconductor card -
    // "Senior Serdes Characterization & Post-Silicon Validation Engineer", K2 Space - was the first card on both
    // ?jobFunctionCategory=Product and ?jobFunctionCategory=Healthcare, while the route's own first row on each page
    // was a Product job (Paytm, Product Manager) and a Healthcare job (CureBay, Pool Pharmacist) and that card was in
    // NEITHER response. So the row is not mis-tagged and nothing was mis-classified: it is the demo's open card, and
    // it simply does not belong in the list the reader asked for. Owner, 14 Dec: the category the reader picked
    // decides what the list is. On the unfiltered feed the promotion stands - that is the state the funnel exists to
    // end in - and a filtered page still carries the route's own open row, so nothing is lost by dropping it here.
    if (demo && demoPhase === "post_pricing" && demoFeed.topRow && !readerNarrowedFeed && !demoReturnVisit) {
      const openJob = demoFeed.topRow;
      return [openJob, ...liveJobs.filter((job) => job.id !== openJob.id)];
    }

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

    // Owner, 14 Dec: a row the server served in a fallback answer is never re-filtered here. A deadline-fallback row
    // carries no provenance at all, so `passesFilter` below cannot prove it matches and used to drop it with nothing on
    // screen - rows the reader was sent disappeared silently, which is the same class of lie as a quiet widening. The
    // server already applied what it could, and every row it served in a fallback says so.
    const applyReaderFilters = !fallbackRows;
    let result = sourceJobs;


    // Each of these filters is one the server's ladder can step down. A row the server relaxed to bring in is shown
    // here too - otherwise the page drops exactly the rows that carry the "Broader match" pill, and a filter the
    // server deliberately opened looks on screen like it was never relaxed at all (owner, 14 Dec: engineering +
    // part-time answered 25 rows, 20 of them relaxed, and the page rendered 5).
    if (applyReaderFilters && selectedCountryCode && selectedCountryCode.toLowerCase() !== "all") {
      // The server's own rule, not a second one. isJobEligible is what the route used to decide a row could be served;
      // matchCountryWithStrictFallback is not, and it needs the country's code or name in the row. A remote row with no
      // country is served for every country (rule of 9 Dec) and carries neither, so the page refused 4 of the 6 rows
      // the server sent for Poland and drew 2 cards (local, main). No row becomes eligible here that the server did
      // not already send: this filter can only keep what it was given.
      result = result.filter((job) =>
        passesFilter(job, "other_countries", (j) =>
          isJobEligible(
            {
              country: j.country,
              location: j.location,
              remote: j.remote,
              remote_scope: j.remoteScope ?? null,
              remote_eligibility: j.remoteEligibility ?? null,
            },
            [selectedCountryCode]
          )
        )
      );
    }

    if (applyReaderFilters && selectedLocation) {
      // The same decider the server uses, imported rather than re-typed. A plain substring test here agreed with the
      // pool clause's bug: "mansfield, ma".includes("sf") is true, so a reader filtering SF kept the Mansfield row the
      // server should never have sent. One function, so the two sides cannot disagree about what "matches" means.
      result = result.filter((job) =>
        passesFilter(job, "place", (j) => locationAdmitsRow(j, selectedLocation, resolvePlaceCountryCode(selectedCountryCode)))
      );
    }

    if (applyReaderFilters && selectedWorkModel) {
      result = result.filter((job) => passesFilter(job, "work_model", (j) => matchesWorkModelFilter(j, selectedWorkModel)));
    }

    if (applyReaderFilters && selectedLevel) {
      result = result.filter((job) =>
        passesFilter(job, "seniority", (j) => matchesExperienceLevelFilter(j, selectedLevel))
      );
    }

    if (applyReaderFilters && selectedJobType) {
      result = result.filter((job) => passesFilter(job, "job_type", (j) => matchesJobTypeFilter(j.type, selectedJobType)));
    }

    // Same window as the server (datePostedCutoff); an unknown posting date never counts as recent.
    const postedCutoff = datePostedCutoff(selectedDatePosted);
    if (applyReaderFilters && postedCutoff) {
      const cutoffMs = new Date(postedCutoff).getTime();
      result = result.filter((job) => passesFilter(job, "date", (j) => {
        const jobTime = j.postedAt ? new Date(j.postedAt).getTime() : NaN;
        return !isNaN(jobTime) && jobTime >= cutoffMs;
      }));
    }

    if (applyReaderFilters && selectedExperience) {
      result = result.filter((job) => {
        // Same rules as before; a lean Pro row carries the server-derived buckets instead of the description. The
        // level and the experience box are one seniority filter on the server, so both read the same relaxation.
        return passesFilter(job, "seniority", (j) => jobMatchesExperience(j, selectedExperience));
      });
    }

    // Top matched uses the shared ranking. Most recent orders by date - explicitly, not by "not sorting".
    //
    // It used to do nothing on this path: the ranking was skipped for `newest` on the assumption that the rows arrived
    // in server chronological order. On the browser-pool path they do not - the pool read has no ORDER BY that survives
    // into this array, so "Most recent" showed whatever order the pool happened to return, which is why the control
    // looked like it changed nothing (live, 24 Dec: Recommended and Most recent returned the same 25 rows in the same
    // descending-score order). A sort that means "most recent" has to compare dates.
    if (!shouldApplyRecommendedRanking(activeTab, sortBy)) {
      result = [...result].sort(compareByPostedAtDesc as any);
    }
    // The feed is ordered by the match score it prints, highest first, top to bottom (owner, 26 Dec 2026).
    //
    // The order used to be compareByRecommendedRanking: tier-first, then a blend of preferred country, remote preference
    // and recency. That is how a 35% card opened the feed while better matches sat below it.
    //
    // The rule now, from the owner's own words: with no filter applied the feed is pure score order on the reader's
    // resume; with a filter applied the exact matches come first and the relaxed rows after, each block score-descending.
    // Tier is compared ONLY where the tiers differ, which is the same thing on an unfiltered feed - its pool is one
    // tier - and is his 13 Dec rule on a filtered one. That rule exists because an 82% relaxed engineering row was once
    // sitting above five exact design rows at 50.
    if (shouldApplyRecommendedRanking(activeTab, sortBy)) {
      result = [...result].sort((a, b) => {
        const tierA = recommendedRowTier(a as any);
        const tierB = recommendedRowTier(b as any);
        if (tierA !== tierB) return tierA - tierB;
        const sa = typeof (a as any).matchScore === "number" ? (a as any).matchScore : -1;
        const sb = typeof (b as any).matchScore === "number" ? (b as any).matchScore : -1;
        if (sb !== sa) return sb - sa;
        // Stable tiebreak: newest first, then id, so identical scores cannot shuffle between two requests.
        const ta = Date.parse(String((a as any).postedAt || "")) || 0;
        const tb = Date.parse(String((b as any).postedAt || "")) || 0;
        if (tb !== ta) return tb - ta;
        return String((a as any).id ?? "").localeCompare(String((b as any).id ?? ""));
      });
    }

    if (activeTab === "recommended") {
      result = capJobsPerCompany(result, 3, 30);
    }

    // Owner, 14 Dec: the category the reader picked decides what the list is; the score decides the order inside it.
    // A 58% row from another category never outranks a 32% row from the one they asked for.
    result = orderByExactCategory(result, selectedCategory);

    // Owner, 19 Dec 2026: the open five are the first five the reader SEES. Every ordering above runs after the route
    // decided which rows to open, and a restored snapshot carries the masks it was saved with, so either can put a
    // masked row above an open one. This is the last step for that reason: it moves open rows up, never unmasks.
    result = openRowsFirst(result);

    return result;
  }, [
    liveJobs,
    activeTab,
    savedApps,
    appliedApps,
    postDemo,
    postDemoFeed.rows,
    resolvedJobsMap,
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
    demo,
    demoPhase,
    demoFeed.rows,
    demoFeed.topRow,
    // Read inside the memo and left out of this list until now: a stale closure over any of them filters the list with
    // the previous answer. All three are state or state-derived (a boolean, a boolean, a string), so listing them
    // cannot make the memo recompute on every render.
    demoResolved,
    fallbackRows,
    selectedCategory,
    readerNarrowedFeed,
    demoReturnVisit,
  ]);

  const displayedJobs = filteredJobs;
  /**
   * Whether the deadline answer on this page arrived scored. Owner walk, 19 Dec: it did - 68/68/68/56/56/56/50 with
   * nothing "Not scored yet" - and the line above the list still said the ranking had failed. The route's deadline
   * row builder maps every row through sharedDisplayScore, so the ranking happened; what did not happen is the
   * reader's own ranked order. The notice says that instead of claiming a failure that did not occur, and keeps the
   * retry, which is the one thing that can still produce the reader's order.
   */
  /* Owner walk, 20 Dec: the sentence above the list must not claim the page could not be ranked while the page is
     showing numbers. A deadline answer scores the rows it can and leaves the rest unscored when its answers arrive
     part-way, so `every` printed "could not be ranked in time" over a page with 48 of 73 cards scored. One scored row
     is enough to make the ranking-failure sentence false; what is true for the whole page is that the order is not the
     reader's ranked order, which is what the notice says instead. */
  const deadlineAnswerScored =
    noticeReason === "deadline-fallback" &&
    displayedJobs.length > 0 &&
    displayedJobs.some((job) => typeof job.matchScore === "number");
  /* A salary floor is a comparison, and a row with no salary has nothing to compare: the card prints "Unlisted" in
     the salary slot (src/lib/jobs/jobFacts.ts) and the floor keeps it rather than hiding it (owner decision recorded
     in src/lib/salary/minFilter.ts: unknown is not too low, and 82.5% of active rows carry no salary at all).
     That makes one sentence unsafe. "There are no more jobs at or above your salary floor" sits directly under the
     cards, so it reads as a claim about them, and a page of Unlisted rows makes it false - measured on a Pro feed,
     19 Dec: Country IN, full-time, "AECOM", past 24 hours, Min Salary $250k+, fifteen cards all reading Unlisted
     with that line under the last one. The claim is only printed when every row above it carries a salary that could
     be compared; when any row has none, the line says what is actually true of those rows instead. */
  const floorClaimOverUnlistedRows = proFieldsVisible && displayedJobs.some(
    // Read the row's own salary field, not jobFacts(job): that runs the card's six-fact derivation over every row
    // outside FeedRowBoundary, and one malformed row (a numeric title is enough) then takes the whole page down
    // instead of its own card (src/app/jobs/__tests__/jobsMalformedRowNoErrorPage.test.tsx). The card prints
    // UNKNOWN_SALARY ("Unlisted") exactly when this field is empty, so this is the same test without the throw.
    (job) => job.comp_masked !== true && !String(job.salary ?? "").trim()
  );
  // One card per role, not one per requisition (owner, 13 Dec). The grouping is a view over the same list:
  // ordering, paging and every count that reads displayedJobs are unchanged, and each row of a group keeps its
  // own id, location and apply link inside the card's opened list.
  // The fold also carries the open row through: a group whose first row is masked and whose second row the server
  // opened renders one card, and that card is open (owner, 19 Dec, via main). Position and newest date stay the
  // group's; only the identity, place and pay come from the open row.
  const { jobs: listedJobs, openings } = useMemo(() => listedCardRows(displayedJobs), [displayedJobs]);
  // Where the picked category stops and everything else begins. The boundary the reader sees is drawn from this, and
  // the rows after it print no score at all.
  const categorySplit = useMemo(() => splitByExactCategory(listedJobs, selectedCategory), [listedJobs, selectedCategory]);
  // The boundary names the category the reader picked, in the words the filter chip uses.
  const categoryBoundaryLabel = useMemo(
    // The label names the same category the split used: a URL carrying a display slug ("marketing-and-growth") would
    // otherwise label the boundary with that slug instead of the chip's words.
    // categoryPickLabel goes through jobFunctionLabel, which guards against a non-string or a prototype key coming
    // back as a React child, and then falls back to the taxonomy's name before the raw value.
    () => categoryPickLabel(selectedCategory),
    [selectedCategory],
  );
  // The continuation tail (sentinel, "Loading Positions...", Retry / Load More) belongs under cards. With nothing
  // on screen it is an empty column carrying one line of status, so it renders only when it has cards above it, or
  // when it is the recovery the empty state is suppressed for (see the empty-state gate below).
  // The demo has its own tail (demo-corpus-tail) and its own endpoint. The feed's tail is hidden for the whole demo
  // funnel: measured live on 81668d3a, signed out, /demo?category=sales, "Load More Positions" was the only
  // control on the page, called /api/jobs/recommended, got 25 rows back and appended none of them - a dead button with a
  // "Loading more jobs..." line under it. Two controls that do different things at the bottom of one list is a bug
  // waiting to be reported again, so the demo shows only the tail that works.
  const showLoadMoreTail =
    !demo && canLoadMore && (displayedJobs.length > 0 || loadMoreError || autoLoadPaused);
  // Seconds left of the wait a rate limit asked for; 0 for every other failure, and for a wait that has passed.
  const feedRetryWaitSeconds = useSecondsUntil(feedRetryAtMs);
  // A continuation that can still produce content is in flight while the column is still empty: a client-side
  // filter hid every row. The first-page skeleton stays up until that attempt settles, so an empty column never
  // reads as "nothing here" while rows may still arrive.
  // A first page that is taking longer than the bootstrap gate says so, in words that describe loading, measured
  // from the moment page 1 actually left rather than from mount. This window is inside the normal load (gate 3 s,
  // first card measured 6.2-7.3 s on a phone), so it must not offer Retry: nothing has failed yet. Retry belongs to
  // the stall ceiling, where the card is a real error.
  useEffect(() => {
    if (!loadingJobs || displayedJobs.length > 0 || isDegraded || feedRequestStartedAt === null) {
      setBootstrapSlow(false);
      return;
    }
    const dueIn = Math.max(0, feedRequestStartedAt + FEED_BOOTSTRAP_GATE_MS - Date.now());
    const timer = setTimeout(() => setBootstrapSlow(true), dueIn);
    return () => clearTimeout(timer);
  }, [loadingJobs, displayedJobs.length, isDegraded, feedRequestStartedAt]);
  // PostHog, 15 Dec: the two numbers every later question about this feed needs, and the only place they exist
  // together. card_count and first_card_ms are measured to the commit that painted the first card, not to the response
  // arriving, so the number is what the reader waited for; the request start is the same stamp the slow notice uses.
  // Once per page-1 request, keyed by that stamp, so re-renders and extra pages do not multiply it. Keyed by the request
  // that was ANSWERED (row 250): rows kept on screen while a new request is out are not that request's impression.
  const feedImpressionForRef = useRef<number | null>(null);
  useEffect(() => {
    // The demo's numbers are not the feed's (#4369): a demo load counts impressions and errors on the same events, so the
    // two surfaces could not be told apart in PostHog. Guarded on the same condition as the request itself.
    if (demoOwnsFeed) return;
    if (displayedJobs.length === 0 || feedAnsweredFor === null) return;
    if (feedImpressionForRef.current === feedAnsweredFor) return;
    feedImpressionForRef.current = feedAnsweredFor;
    phCapture("feed_impression", {
      card_count: displayedJobs.length,
      first_card_ms: Math.max(0, Date.now() - feedAnsweredFor),
    });
  }, [displayedJobs.length, feedAnsweredFor, demoOwnsFeed]);
  // The failure surface, captured when it is actually shown: without this, "the feed broke" is only ever a screenshot.
  const feedErrorForRef = useRef<number | null>(null);
  useEffect(() => {
    if (demoOwnsFeed) return;
    if (!isDegraded || feedRequestStartedAt === null) return;
    if (feedErrorForRef.current === feedRequestStartedAt) return;
    feedErrorForRef.current = feedRequestStartedAt;
    phCapture("feed_error", {
      reason: noticeReason ?? feedFailureReason ?? "degraded",
      waited_ms: Math.max(0, Date.now() - feedRequestStartedAt),
    });
  }, [isDegraded, noticeReason, feedFailureReason, feedRequestStartedAt, demoOwnsFeed]);
  // The skeleton stands in for a page that has not arrived, not for a continuation: with zero rows and a continuation
  // in flight the empty state renders with its sentence and Reset, because "we are fetching more" is not an answer to
  // a column that is empty (17 Dec). Loading the first page still shows the skeleton.
  const awaitingFirstRows =
    displayedJobs.length === 0 && !isDegraded && canLoadMore && loadingJobs;
  // A stall the gate deadlines cannot see: the page-1 call can hang, and a hung fetch leaves no resource-timing
  // entry, so the page looks exactly like one that is still loading. Measured on a signed-in profile 11 Dec, the
  // first card landed at 10.4s and at 22.0s, so the ceiling sits above that band and a slow page still paints.
  // Past it, show the honest error card (it carries Retry) instead of skeletons that never resolve. No length
  // check disarms it: rows kept on screen are not this question's answer (a filter change keeps the old rows while
  // its own request is outstanding), and in that state a request that never returns must end in the error card
  // rather than in a dimmed list that never updates.
  useEffect(() => {
    if (isDegraded) return;
    if (!loadingJobs && !awaitingFirstRows && !feedListStale) return;
    const stallTimer = setTimeout(() => {
      setIsDegraded(true);
      setLoadingJobs(false);
    }, FEED_STALL_DEADLINE_MS);
    return () => clearTimeout(stallTimer);
  }, [isDegraded, loadingJobs, awaitingFirstRows, feedListStale]);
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
  // Row 287: five cards that read identically are one card. The whole decision lives in similarJobsFor - same category
  // first, country only as a fallback, then dedupe by the title and employer the READER can see, and no rail at all when
  // fewer than two distinct postings survive. It moved out of this file because the selection and the dedupe have to be
  // tested together; a bare slice here is the defect.
  const similarJobs = useMemo(() => {
    const pool = liveJobs.length > 1 ? liveJobs : (apiSimilarJobs.length > 0 ? apiSimilarJobs : liveJobs);
    return similarJobsFor(pool, selectedJob, 5);
  }, [selectedJob, liveJobs, apiSimilarJobs]);

  // When opened by direct link (liveJobs is empty/minimal), fetch similar jobs from API
  useEffect(() => {
    if (!selectedJob || !selectedJob.id) return;
    if (liveJobs.length <= 1) {
      getLiveJobs({
        category: selectedJob.category || undefined,
        // Twelve, not six: the rail dedupes before it slices, so a dominated category must be asked for more than the
        // five it shows or the dedupe would run out of material and hide a rail that had two distinct postings below.
        pageSize: 12,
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

  const selectedJobTrackedApp = useMemo(() => {
    if (!selectedJob) return null;
    return (
      trackedApplications.find((a) => isMatchingTrackerJob(a, selectedJob)) || null
    );
  }, [selectedJob, trackedApplications]);

  // The controls on this screen only. Saved (onboarding) preferences are a separate thing the reader has to
  // dismiss deliberately: pressing "Reset active filters" to widen a search must not also throw away the saved
  // country and job type that were narrowing it, and doing so silently was invisible in a single session because
  // the dismissal is state only - a reload brought the saved values straight back.
  const resetSessionFilters = () => {
    setDismissedSaved([]);
    categoryClearedRef.current = false;
    setSessionFiltersReset(true);
    setSearch("");
    setSelectedCategory("");
    setSelectedCountryCode("");
    setRemoteOnly(false);
    setSelectedLocation("");
    setSelectedLevel("");
    setSelectedJobType("");
    setSelectedWorkModel("");
    setSelectedDatePosted("");
    setSelectedExperience("");
    setSelectedSalaryMin("");
    setSelectedSourceType("");
    setSelectedCompany("");
    // The job-function tree is a filter like any other this button clears, and it was the one piece of session state
    // this handler did not touch (27 Dec 2026): a reader pressed Clear all with a pill picked, the chip stayed, the
    // feed stayed narrowed, and the address kept the three params - the button said it had cleared the filters and had
    // not. Cleared here with the rest; the saved preferences are still left alone, as the comment below promises.
    setSelectedJobFunction({ category: "", section: "", pill: "" });
    setSelectedExcludedTitles([]);
    setSelectedIncludedCompanies([]);
    setSelectedExcludedCompanies([]);
    yearsEpoch.current++;
    setSelectedYears(INHERIT_YEARS);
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
      p.delete("jobFunctionCategory");
      p.delete("jobFunctionSection");
      p.delete("jobFunctionPill");
      p.delete("sort");
      p.delete("sortBy");
      const qs = p.toString();
      const newUrl = qs ? `${window.location.pathname}?${qs}` : window.location.pathname;
      syncAddressBar(newUrl);
    }
  };

  // Clear all resets the filters the reader set on this screen. It does NOT dismiss their saved priorities: the
  // drawer's own copy promises "clearing one does not change your saved priorities", and the panel lists them as
  // applied rows - so a Clear all that also dropped them made the panel contradict its copy until a reload put them
  // back (audit, 13 Dec). Only the button that says "Clear saved preferences" dismisses them.
  const handleResetFilters = () => {
    resetSessionFilters();
    // Row 290: "Clear all" is the control that tells the reader the floor is gone, so the SAVED floor goes with the
    // live one - otherwise the next load re-applies it and the button lied. It sits here rather than inside
    // resetSessionFilters on purpose: a suggested search also resets the session, and a preset must not wipe a saved
    // value (see handleApplySavedFilter below).
    persistSalaryFloor("");
  };
  const handleClearSavedPriorities = () => {
    resetSessionFilters();
    dismissSaved(SAVED_CONTROL_KEYS);
    // Row 290, same lie in the other button: this one dismisses the saved chips, so it must dismiss the saved salary
    // floor too. Clearing the chips and leaving the floor means the next load re-applies a value the button said was
    // gone. The floor lives in preferences rather than in the dismissed-chips list, so it needs its own write.
    persistSalaryFloor("");
  };

  const handleToggleApplied = async (job: LiveJob) => {
    if (!user) {
      handleLockedAction(undefined, job.id);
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
        // /tracker is Pro-gated, so a Free reader is told what actually happened to the job, not where it went.
        toast.success(isPro
          ? `Marked "${job.title}" as applied! Added to Tracker.`
          : `Marked "${job.title}" as applied.`);
      } else if (existing.stage === "saved") {
        // Existing saved record: move to applied, preserving notes, dates, and other fields
        await updateApplicationStage(existing.id, "applied");
        trackFunnelEvent("apply_completed", { path: "/jobs" });
        toast.success(isPro
          ? `Marked "${job.title}" as applied! Moved to Tracker Applied tab.`
          : `Marked "${job.title}" as applied.`);
      } else if (existing.stage === "applied") {
        // The inverse of the mark, on the same record it was set on: a mis-click must not be permanent from the
        // reader's side. deleteApplicationFromTracker is the tracker's own delete, so the row leaves the Applied tab
        // and the count with it - no second copy of the write.
        await deleteApplicationFromTracker(existing.id, user.id);
        toast.success(isPro
          ? `Cleared the applied mark for "${job.title}". It is no longer in Tracker.`
          : `Cleared the applied mark for "${job.title}".`);
      } else {
        // Any other stage (interview, offer, rejected): preserve it, notes, dates and other fields
        const stageLabel = existing.stage.charAt(0).toUpperCase() + existing.stage.slice(1);
        toast.info(isPro
          ? `"${job.title}" is currently in ${stageLabel} stage in Tracker.`
          : `"${job.title}" is currently marked ${stageLabel.toLowerCase()}.`);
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

  // Which page the save happened on: /demo is the same component, so the pathname is the only honest source.
  const saveSurface: "jobs" | "demo" = (demoPathname ?? "").startsWith("/demo") ? "demo" : "jobs";
  const handleSaveJob = async (job: LiveJob) => {
    if (!user) {
      toast.info("Please create a free account or sign in to like and track jobs.");
      // Owner, 28 Dec 2026: after the five steps, any part of the card goes to the payment page, and Save is part of
      // the card. During the tour a guest keeps the sign-up door the funnel gives them (row 157: the destination
      // carries the demo's entry, so a guest who signs up is not dropped on /jobs with no demo behind them).
      if (demo && typeof window !== "undefined" && window.localStorage.getItem(GUEST_DEMO_DONE_KEY) === "1") {
        router.push(`/pricing?next=${encodeURIComponent("/jobs")}&${DEMO_MARKER_PARAM}=${DEMO_MARKER_VALUE}`);
        return;
      }
      router.push(demo ? demoGuestSignupHref() : `/signup?next=${encodeURIComponent("/jobs")}`);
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
          // After the write resolved, never on the optimistic change: a save that failed is not a save. The branch is
          // the answer to "was it saved before this click", and inFlightSaveRef above is what stops a double-click
          // reporting two.
          phCapture("job_unsaved", { jobId: job.id, surface: saveSurface, was_saved: true });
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
        phCapture("job_saved", { jobId: job.id, surface: saveSurface, was_saved: false });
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
      // The discriminated read, not the null-collapsing one: a withheld answer is a failed retry the reader has to
      // hear about. The collapsing form returned null for it and the handler ended the spinner in silence.
      const result = await readLiveJobById(jobId, isPro);
      if (!jobSelectionGateRef.current!.isCurrent(selectionToken)) return;
      if (result.status === "found") {
        setSelectedJob((current) => keepSameJobLogoIdentity(result.job, current));
        if (!result.job.proUnlockError) {
          toast.success("Job details unlocked!");
        } else {
          toast.error("Retry failed. Details remain locked.");
        }
      } else {
        // Withheld or absent: nothing unlocked. Same message the handler already used for a failed unlock.
        toast.error("Retry failed. Details remain locked.");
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

  /**
   * The paywall a reader without Pro meets instead of the detail, wherever they met it from.
   *
   * Owner, 5 Dec, tightened 15 Dec: guests and Free see the same full-page upgrade screen the Radar/Tracker nav taps
   * show; the detail is Pro's alone. The job stays in the URL so the card is shareable, the CTA can come back to it
   * after upgrading, and "Back to all jobs" returns to the same scroll position.
   */
  // The feed the reader is reading, pointing at one job. The filters they had set travel with it, so a reader who
  // taps a job out of a filtered feed and pays comes back to the same filtered feed with the job open, not to a
  // bare /jobs. Built from the live URL for the same reason the filter path is: the search is the state.
  const feedUrlWithId = useCallback((jobId: string) => {
    if (typeof window === "undefined") return `/jobs?id=${encodeURIComponent(jobId)}`;
    // Save the list here, at the tap: it is the last moment the reader's offset is still theirs (by unmount the router
    // has scrolled the window to the top) and the last moment the query key is the one the rows on screen answer.
    saveFeedSnapshot({
      q: lastQueryKeyRef.current,
      r: liveJobsRef.current,
      p: loadedPageRef.current,
      n: hasNextPageRef.current,
      s: window.scrollY,
      // The way forward, not the position in a numbered list: a restored page resumes by cursor when there is one.
      c: cursorRef.current ?? lastGoodCursorRef.current ?? null,
    });
    // Always a /jobs URL: the demo's cards are tapped on /demo, and the way back from a payment is the feed, never
    // the demo route. The reader's own search params are what travel.
    const params = new URLSearchParams(window.location.search);
    params.delete("jobId");
    // The demo's own markers are not feed state: a reader who pays from the demo comes back to the feed, not into
    // the demo's post-pricing phase.
    for (const k of ["phase", "postDemo", "demo"]) params.delete(k);
    params.set("id", jobId);
    return `/jobs?${params.toString()}`;
  }, []);

  // Owner, 17 Dec 2026: a locked job tap goes to the pricing page, the same shape the signed-in Apply path already
  // uses (handleLockedAction), instead of drawing an upgrade screen over the feed. The job, and the filters the
  // reader was using, are the way back.
  const openTapUpgrade = useCallback((job: LiveJob) => {
    router.push(`/pricing?next=${encodeURIComponent(feedUrlWithId(job.id))}`);
  }, [router, feedUrlWithId]);

  // The same rule enforced at the state, not only at the click: every path that can put a job on screen (the initial
  // ?id= restore, Back/Forward, a stale refresh, the similar-jobs rail) passes through selectedJob, so one effect
  // closes them all rather than five guards that could drift apart. While the plan is still unknown it decides
  // nothing and the page keeps its skeleton.
  useEffect(() => {
    if (!selectedJob || canOpenJobDetail || planUnknown) return;
    // The job the address asked for is the one case that must not bounce: a reader returning from pricing to
    // /jobs?id=X was sent back BY the paywall, so pushing them at it again is a loop with no exit. It opens, locked.
    if (addressJobId && selectedJob.id === addressJobId) return;
    const blockedId = selectedJob.id;
    setSelectedJob(null);
    setDetailLoading(false);
    setDetailStatus(null);
    // Same rule at the state, not only at the click: every path that puts a job on screen without entitlement (the
    // initial ?id= restore, Back/Forward, a stale refresh, the similar-jobs rail) goes to the pricing page with that
    // job, and the filters, as the way back, rather than to an upgrade screen drawn in the feed's place.
    router.push(`/pricing?next=${encodeURIComponent(feedUrlWithId(blockedId))}`);
  }, [selectedJob, canOpenJobDetail, planUnknown, addressJobId, router, feedUrlWithId]);

  // Owner, 15 Dec: Exit closes the tour and leaves the reader where they are. It used to call endDemoTour, which
  // rewrote the URL to the post-pricing state - a control labelled Exit that navigates is not an exit. The funnel's
  // own path (Done, or a tap on a card) still ends the demo; this only hides the overlay.
  // The reader's own dismissal counts from the first render, so a reload never flashes the popup before an effect can
  // close it. hasDismissedTour() is false during SSR, which is also the state the server renders.
  // A guest who has already taken the tour closes it by taking it: the OK button writes the done marker rather than the
  // dismissal one, and the phase now stays "tour" for them, so the marker is what keeps the overlay from reopening.
  // The suppression is the SESSION's, not the browser's: a tour that can never be replayed is dead the day it is
  // dismissed, and the only way back would be clearing storage (main, 19 Dec, from the walker - his own browser had
  // dismissed it once and could not see it again). The local `tourDone` stamp still decides the funnel's one-open
  // return state; it no longer decides whether the tour may open in a new session.
  const [demoTourClosed, setDemoTourClosed] = useState(() => hasDemoTourBeenSeenThisSession());
  // A tap that arrives while the billing read is still in the air is never answered with a guess: it waits for the
  // plan, shows the detail skeleton meanwhile, and then takes the branch the answer earns. Owner, 15 Dec: the detail
  // is Pro's alone, so "unknown" may not fall through to the listing (that was the leak), and it may not fall through
  // to the paywall either (that would charge a Pro for a moment of silence).
  const [awaitingPlanTap, setAwaitingPlanTap] = useState(false);
  const pendingTapJobRef = useRef<LiveJob | null>(null);

  /** Re-read the tracker after a failed read, from the panel that says the read failed. */
  const reloadTracker = async () => {
    if (!user?.id) return;
    try {
      // The retry re-reads through the same door the page draws from: a retry that cannot answer must leave the panel
      // standing, not clear it because the call did not throw.
      const read = await readTrackedApplications(user.id);
      const apps = read.apps;
      setTrackerReadFailed(read.readFailed && apps.length === 0);
      setTrackedApplications(apps);
      const savedApps = apps.filter((a) => a.stage === "saved");
      setSavedJobIds(savedApps.map((a) => a.jobId || "").filter(Boolean));
      const appliedApps = apps.filter((a) => a.stage === "applied");
      setAppliedJobIds(appliedApps.map((a) => a.jobId || "").filter(Boolean));
      setAppliedCount(appliedApps.length);
    } catch {
      setTrackerReadFailed(true);
    }
  };

  const handleSelectJob = async (job: LiveJob) => {
    // Owner, 15 Dec: "koi b job me tap kare to paywall aana chahiye" - including inside the demo, where the cards are
    // open but the listing is not free. A tap that the demo has not finished ends the demo first, so the guest is not
    // left with a tour over a paywall.
    if (!canOpenJobDetail) {
      if (planUnknown) {
        // The plan is still being read: hold the tap and show the skeleton, then answer it when the plan lands.
        pendingTapJobRef.current = job;
        setAwaitingPlanTap(true);
        return;
      }
      // Owner, 19 Dec 2026: payment is the demo's next step, and payment hands the reader to onboarding (demoExitHref).
      // So a tap on one of the demo's open cards goes to the same marked pricing visit, carrying the job that was
      // tapped as the destination behind onboarding - paying for a card still opens that card, once the resume is in.
      if (demo && demoPhase === "tour") {
        endDemoTour();
        /* Owner, 18 Dec 2026 (app chat), on the demo's open cards: "not signed in -> sign in; signed up -> pricing".
           A guest was taken to the marked pricing visit instead, so the first thing the product asked of someone with
           no account was for money (read live 20 Dec: /pricing?next=%2Fjobs%3Fcategory%3Dengineering%26id%3D...).
           The guest door is the funnel's single one, the same expression the tour's last step and the line under the
           cards use, so the three controls cannot drift apart again. A reader with an account keeps the pricing visit
           that carries the tapped job behind onboarding. */
        if (!user) {
          router.push(demoExitHref({ category: demoCategory, signedIn: false }));
          return;
        }
        router.push(
          `/pricing?next=${encodeURIComponent(feedUrlWithId(job.id))}&${DEMO_MARKER_PARAM}=${DEMO_MARKER_VALUE}`
        );
        return;
      }
      openTapUpgrade(job);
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
      setReadingJobId(job.id);
      try {
        const result = await readLiveJobById(job.id, isPro).catch(() => ({ status: "missing" as const }));
        if (!jobSelectionGateRef.current!.isCurrent(selectionToken)) return;
        if (result.status === "found") {
          const fullJob = result.job;
          if (typeof job.matchScore === "number" && fullJob.scoreRevision && fullJob.scoreRevision === job.scoreRevision) {
            fullJob.matchScore = job.matchScore;
          }
          setSelectedJob(keepSameJobLogoIdentity({ ...fullJob, lean: false, experienceBuckets: undefined }, job));
        } else {
          // The row stays as the list had it, and says that its description did not load. Withheld, not absent: it also
          // keeps the locked banner that the detail already owns. A lean row with no explanation reads as a broken page.
          setSelectedJob((current) => (current?.id === job.id ? {
            ...current,
            descriptionState: "unavailable",
            ...(result.status === "masked" ? { proUnlockError: current.proUnlockError ?? {} } : {}),
          } : current));
        }
      } catch {} finally {
        setReadingJobId((id) => (id === job.id ? null : id));
      }
    }
  };

  // Answers a tap that was held while the plan was unknown. A ref carries the handler so this effect does not re-run
  // on every render of a component whose handler is a plain const.
  const handleSelectJobRef = useRef(handleSelectJob);
  handleSelectJobRef.current = handleSelectJob;
  useEffect(() => {
    if (!awaitingPlanTap || planUnknown) return;
    const held = pendingTapJobRef.current;
    pendingTapJobRef.current = null;
    setAwaitingPlanTap(false);
    if (held) void handleSelectJobRef.current(held);
  }, [awaitingPlanTap, planUnknown]);

  const handleBackToList = () => {
    jobSelectionGateRef.current!.cancel();
    pendingJobIdRef.current = null;
    // Closing the detail ends the restore: a later re-run must not reopen it.
    urlJobIdRef.current = null;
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



  // Owner, 14 Dec: the filter half of the guest demo funnel. A tap on any locked filter (everything except
  // category) closes whatever sheet is open and sends the reader to the pricing page.
  const handleLockedFilterTap = () => {
    setMobileFiltersOpen(false);
    setAllFiltersDrawerOpen(false);
    setPreferencesOpen(false);
    if (typeof window !== "undefined") window.scrollTo({ top: 0, left: 0, behavior: "instant" as ScrollBehavior });
    // Owner, 17 Dec 2026: a locked filter no longer draws an upgrade screen over the feed. The reader goes to the
    // pricing page - the one screen where a plan is bought - with this feed as the way back once it is confirmed.
    const here = typeof window !== "undefined" ? window.location.pathname + window.location.search : "/jobs";
    router.push(`/pricing?next=${encodeURIComponent(here)}`);
  };

  const handleLockedAction = (e?: React.MouseEvent, jobId?: string, from?: "card_apply") => {
    if (e) {
      e.preventDefault();
      e.stopPropagation();
    }
    // The job stays in the return path either way: signing in, or paying, lands the reader back on the job
    // they were applying to rather than the feed top.
    const target = jobId ? `/jobs?id=${encodeURIComponent(jobId)}` : "/jobs";
    // The card measures these two branches without seeing them: JobCardContent reports `card_apply_clicked` with
    // `outcome: signedIn ? "paywall" : "signup"` from its own prop. If this ever grows a third destination, update that
    // capture in the same change - nothing fails if you do not, the funnel just goes quietly wrong (main, 28 Dec 2026).
    if (!user) {
      // Owner, 16 Dec 2026: the order is demo, then signup. A guest who applies on a demo card is already at the end
      // of the demo, so sending them to the login door - "Sign in / Not a member? Sign up now" - asks them to choose
      // again for no reason. They go straight to the sign-up form, which reads `next` itself
      // (src/app/signup/page.tsx) and hands it to /auth/callback, so the reader comes back to the card they applied
      // to after payment and onboarding. The return path is the same one the login door carried, unchanged and
      // validated downstream by the same gate.
      //
      // A guest is the only reader who reaches this branch, and /demo is the only public surface with cards, so this
      // is the demo's Apply. A reader with a session keeps the branch below untouched.
      // Owner, 28 Dec 2026 (app chat): "5 steps over hone ke baad ... if they tap on any part of the card they should
      // be redirected to Payment page." Apply is part of the card, so once the tour is over a guest's Apply goes to
      // the payment page like the card body already does, carrying the job it was about. During the tour nothing
      // changes: the five steps still end on the feed, and a guest inside them keeps the sign-up door.
      const demoTourOver =
        demo && typeof window !== "undefined" && window.localStorage.getItem(GUEST_DEMO_DONE_KEY) === "1";
      router.push(
        demoTourOver
          ? `/pricing?next=${encodeURIComponent(target)}&${DEMO_MARKER_PARAM}=${DEMO_MARKER_VALUE}`
          : `/signup?next=${encodeURIComponent(target)}`
      );
    } else {
      // Owner, 14 Dec: applying to a job opens the payment screen. /pricing is the one place a plan is paid for
      // (offer, promo code, Razorpay), and it takes the job as ?next so a confirmed payment comes back here.
      //
      // The marker rides along (main, 28 Dec 2026): the card cannot know whether the middleware sends this reader to
      // setup first, so the arrival reports it. `from=card_apply` survives the setup redirect because
      // setupHrefForPricing carries the plans page's own query into `next` (src/lib/auth/setupBeforePayment.ts).
      const marker = from === "card_apply" ? "&from=card_apply" : "";
      router.push(`/pricing?next=${encodeURIComponent(target)}${marker}`);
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
  }, [user, preferences?.roles, GUEST_DEMO_DONE_KEY]);

  const handleApplySavedFilter = (preset: SavedFilterPreset) => {
    // A suggested search replaces the filters instead of stacking on them: a stale category, work model, level or
    // company from the previous state would AND with the preset and return rows that do not fit it. It calls the
    // session reset directly rather than going through handleResetFilters, which since row 290 also clears the reader's
    // SAVED salary floor: a preset must not clear a saved value, and it must not inherit whatever the Clear-all button
    // comes to mean later.
    resetSessionFilters();
    // Row 120: the saved floor still filters the preset's rows, so its control keeps showing it.
    setSelectedSalaryMin(savedSalaryFloorSeed("", preferences?.minSalary));
    setSearch(preset.search ?? "");
    setSelectedCategory(preset.category ?? "");
    setRemoteOnly(preset.remoteOnly ?? false);
    toast.info(`Applied filter: "${preset.name}"`);
  };

  /**
   * Remove the saved excluded-skills list from the panel itself.
   *
   * Owner report, 13 Dec: with `excludedSkills=["Python"]` on every feed request the panel still said "No filters
   * applied. Showing all listings in this tab." - a false statement about the reader's own feed, and the only way to
   * undo the exclusion was to reopen the drawer and find it. The panel already lists filters; this row joins them and
   * carries the way back.
   */
  const handleClearExcludedSkills = async () => {
    if (!user || !preferences) return;
    const next = { ...preferences, excludedSkills: [] };
    try {
      await saveUserPreferences(next, user.id);
      // The saved event re-reads the row and re-keys the feed; setting it here stops the panel claiming it meanwhile.
      setPreferences(next);
      toast.success("Excluded skills cleared. Refreshing your feed.");
    } catch {
      toast.error("Could not clear the excluded skills.");
    }
  };

  const appliedCompanyTypes = user && activeTab === "recommended" && sortBy === "match" &&
    savedFeedConstraintsEnforced() && serverCapabilities?.companyTypeFilter === true &&
    preferences?.advancedPreferencesAvailable !== false
    ? normalizeCompanyTypes(preferences?.preferredCompanyTypes)
    : [];

  // Saved industries (the sector axis). Shown in the same panel and removed the same way, so a filter the reader
  // saved is a filter they can see and take off.
  const appliedIndustries = user && activeTab === "recommended" && sortBy === "match" &&
    savedFeedConstraintsEnforced() && serverCapabilities?.industryFilter === true &&
    preferences?.advancedPreferencesAvailable !== false
    ? normalizeIndustryIds(preferences?.preferredIndustries)
    : [];

  const removeFromSavedList = async (column: "preferred_company_types" | "preferred_industries", value: string, failureMessage: string) => {
    if (!user) return;
    try {
      const client = createClient();
      const { data, error } = await client.from("user_preferences").select(column).eq("user_id", user.id).single();
      if (error) throw error;
      const current: string[] = (data as Record<string, string[] | null> | null)?.[column] ?? [];
      const next = current.filter((entry) => entry !== value);
      if (next.length !== current.length) {
        // Compare the saved list so a concurrent edit is not silently overwritten. PostgREST accepts
        // a PostgreSQL array literal for equality; quote all elements, including any unknown old values.
        const currentLiteral = `{${current.map((entry) => `"${entry.replace(/["\\]/g, "\\$&")}"`).join(",")}}`;
        const result = await client.from("user_preferences")
          .update({ [column]: next }).eq("user_id", user.id)
          .eq(column, currentLiteral).select(column).single();
        if (result.error) throw result.error;
      }
      window.dispatchEvent(new Event("careermonke_preferences_updated"));
    } catch {
      toast.error(failureMessage);
    }
  };

  const handleRemoveCompanyType = (companyType: CompanyCategoryId) =>
    removeFromSavedList("preferred_company_types", companyType, "Could not remove that saved company type. Try again.");

  const handleRemoveIndustry = (industry: IndustryId) =>
    removeFromSavedList("preferred_industries", industry, "Could not remove that saved industry. Try again.");

  // Right-panel summary rows, derived only from the live filter state. A row may carry its own removal, because a
  // filter the reader cannot see is a filter they cannot take off.
  // Row 205: the request applies the stricter of the bar's window and the reader's saved one (service.ts:828), so the
  // panel has to name that window rather than the bar's own value - a saved "Past 3 days" under a bar reading "Any
  // time" was a filter the reader could neither see nor remove from this screen.
  const appliedDateWindow = effectiveDateWindow(
    selectedDatePosted,
    savedFeedConstraintsEnforced() && sortBy === "match" ? preferences?.datePosted ?? null : null
  );
  const currentFilterRows: Array<{ label: string; value: string; onRemove?: () => void }> = [
    { label: "Search", value: search.trim() },
    { label: "Country", value: selectedCountryCode },
    { label: "Location", value: selectedLocation },
    { label: "Category", value: categoryPickLabel(selectedCategory) },
    { label: "Level", value: parseExperienceLevels(selectedLevel).map((l) => EXPERIENCE_LEVEL_LABELS[l]).join(", ") },
    { label: "Job type", value: filterValuesLabel(JOB_TYPE_FILTER_LABELS, selectedJobType) },
    { label: "Work model", value: filterValueLabel(WORK_MODEL_FILTER_LABELS, selectedWorkModel || (remoteOnly ? "remote" : "")) },
    {
      label: "Posted",
      value: appliedDateWindow.window ? filterValueLabel(DATE_POSTED_FILTER_LABELS, appliedDateWindow.window) : "",
      // The saved half is cleared by the same path the bar's "Any time" uses, so the two cannot disagree about how to
      // take it off.
      onRemove: appliedDateWindow.fromSaved ? () => handleFilterChange({ datePosted: "all" }) : undefined,
    },
    { label: "Experience", value: selectedExperience },
    { label: "Salary", value: salaryFloorLabel(selectedSalaryMin, salaryFloorCurrency) },
    { label: "Source", value: selectedSourceType ? filterValueLabel(SOURCE_TYPE_FILTER_LABELS, selectedSourceType) : "" },
    { label: "Excluded titles", value: selectedExcludedTitles.join(", ") },
    {
      label: "Excluded skills",
      value: (preferences?.excludedSkills ?? []).join(", "),
      onRemove: handleClearExcludedSkills,
    },
    { label: "Company", value: selectedCompany },
  ].filter((row) => Boolean(row.value));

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
  // Requirement tick-cross states, computed HERE because this is where the candidate profile already lives. The detail
  // view renders a public posting and never reads candidate.skills (scripts/test-jobs-list-detail.ts enforces it).
  // Pro only: a Free response has skills stripped server-side, so a tick list there would cross every requirement.
  const detailRequirementChecks = useMemo(
    () => computeDetailRequirementChecks({ shown: detailJob ?? selectedJob, proFieldsVisible, candidateSkills: candidate?.skills }),
    [detailJob, selectedJob, proFieldsVisible, candidate?.skills]
  );

  // The listing view (not detail/loading) uses the desktop two-column grid with the right panel.
  const isListView = !detailLoading && !(detailStatus === "not-found" && !selectedJob) && !selectedJob;

  const activeFiltersCount =
    (search.trim() ? 1 : 0) +
    (selectedCategory ? 1 : 0) +
    // The taxonomy pick is a filter too (25 Dec 2026). The bar has written `jobFunctionCategory` instead of `category`
    // since 24 Dec, and this count did not see it, so a category page with nothing to show answered "No positions
    // currently found" - the sentence the page uses when the reader has set no filter at all - instead of "No positions
    // match your active filters". That is the sentence the owner quoted on 25 Dec. Counted as one group, the same way
    // activeFilterGroupCount already counts it, so the badge and this count cannot disagree.
    (selectedJobFunction.category || selectedJobFunction.section || selectedJobFunction.pill ? 1 : 0) +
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
    (effectiveYears.mode !== "inherit" ? 1 : 0);
  const hasActiveFilters = activeFiltersCount > 0;
  // Phone + saved preferences. Since the owner's 15 Dec decision the Filters tap opens the filter sheet for everyone, so
  // the badge on it counts the filter groups that sheet applies (see the `activeCount` below). This flag now only picks
  // the element focus returns to; the old comment here ("Filters is the saved-preferences sheet; its badge counts them")
  // described a tap that no longer goes there, and the badge it described was the defect fixed below.
  const phoneSavedFilters = Boolean(isPhone && user && preferences);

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
    // Row 205: every other key here ranks, so showing it cannot mislead about what the list contains. The date window
    // FILTERS (the request applies the stricter of the bar's choice and the saved one), so the control gets the window
    // the request actually applies - the same value the Current filters panel prints - and gets nothing when the
    // request applies none (browse tab, or the constraint flag off). The saved row alone is not that value.
    if (appliedDateWindow.fromSaved) out.datePosted = appliedDateWindow.window;
    else delete out.datePosted;
    return out;
  }, [user, preferences, activeTab, dismissedSaved, appliedDateWindow.fromSaved, appliedDateWindow.window]);

  // Saved preferences are filters now (owner, 11 Dec 15:16), so an empty list can be their doing. When it is,
  // the page must name what narrowed it instead of saying "No positions currently found": that sentence tells
  // the reader nothing exists when the truth is that nothing matched a preference they never set on this screen.
  const savedNarrowing = useMemo(() => {
    if (activeTab !== "recommended" || !user || !preferences) return [] as string[];
    const out: string[] = [];
    if (!selectedCountryCode && savedDisplay?.countryCode) out.push(`country ${savedDisplay.countryCode}`);
    if (!selectedJobType && savedDisplay?.jobType) out.push(`job type ${filterValuesLabel(JOB_TYPE_FILTER_LABELS, savedDisplay.jobType)}`);
    return out;
  }, [activeTab, user, preferences, selectedCountryCode, selectedJobType, savedDisplay]);
  const savedNarrowingActive = savedNarrowing.length > 0;

  // Saved onboarding priorities shown dashed on the filter bar are display-only (they rank, never filter),
  // but the panel must not claim "No filters applied" while the bar shows them: list them, labelled as saved.
  // A control with its own explicit value is already listed above; never list the same control twice.
  const savedFilterRows: Array<[string, string]> = (
    [
      ["Country", savedDisplay?.countryCode, selectedCountryCode],
      ["Job type", savedDisplay?.jobType ? filterValuesLabel(JOB_TYPE_FILTER_LABELS, savedDisplay.jobType) : undefined, selectedJobType],
      ["Work model", savedDisplay?.workModel ? filterValueLabel(WORK_MODEL_FILTER_LABELS, savedDisplay.workModel) : undefined, selectedWorkModel || (remoteOnly ? "remote" : "")],
      // The saved window is applied to the request even when the bar says "Any time" (service.ts:753 takes the
      // stricter of the two), so the panel names it: a filter the reader cannot see is the row-120 shape.
      ["Date posted", savedDisplay?.datePosted ? filterValueLabel(DATE_POSTED_FILTER_LABELS, savedDisplay.datePosted) : undefined, selectedDatePosted],
    ] as Array<[string, string | undefined, string]>
  )
    .filter(([, saved, explicit]) => Boolean(saved) && !explicit)
    .map(([label, saved]) => [`${label} (saved)`, saved as string] as [string, string]);

  const filterValues: JobFilterValues = useMemo(() => ({
    countryCode: selectedCountryCode,
    location: selectedLocation,
    category: selectedCategory,
    jobFunctionCategory: selectedJobFunction.category,
    jobFunctionSection: selectedJobFunction.section,
    jobFunctionPill: selectedJobFunction.pill,
    level: selectedLevel,
    jobType: selectedJobType,
    workModel: selectedWorkModel || (remoteOnly ? "remote" : ""),
    datePosted: selectedDatePosted,
    experience: selectedExperience,
    salaryMin: selectedSalaryMin,
    // The number carries the currency it was entered in, so the server does not read an INR target as USD.
    salaryCurrency: salaryFloorCurrency,
    sourceType: selectedSourceType,
    company: selectedCompany,
    excludedTitles: selectedExcludedTitles,
    includedCompanies: selectedIncludedCompanies,
    excludedCompanies: selectedExcludedCompanies,
    requiredYears: selectedYears,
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
    // The floor's currency is part of the filter value, so a change of currency is a change of filters: without this
    // the chip and the request keep the currency they were built with when the profile loads after the first render.
    salaryFloorCurrency,
    selectedSourceType,
    selectedCompany,
    selectedExcludedTitles,
    selectedIncludedCompanies,
    selectedExcludedCompanies,
    selectedYears,
    // The job function is a filter like any other, and it was missing from this list. The memo builds
    // `jobFunctionCategory`/`Section`/`Pill` from this state, so without it a pick produced an identical `filterValues`
    // object, the fetch effect never saw a change, and nothing was requested - the bar wrote the URL and the list did
    // not move (live, 24 Dec: the taxonomy control's pick left "Active:" empty and fired no request). Same class as
    // #3445's dependency array.
    selectedJobFunction.category,
    selectedJobFunction.section,
    selectedJobFunction.pill,
    sortBy,
  ]);
  filterValuesRef.current = filterValues;

  // The badge on the All Filters button and the count in the drawer header are one number (audit, 13 Dec: the button
  // read 1 while the header read 2 for the same state). The drawer seeds its Country control from the saved country,
  // so its count includes a saved priority the feed is applying; the toolbar counted explicit filters only. Both now
  // call activeFilterGroupCount with the same values.
  const badgeFilterValues: JobFilterValues = {
    ...filterValues,
    countryCode: filterValues.countryCode || resolveFeedCountry(queryCountryCode, savedDisplay?.countryCode),
  };

  /* The city the reader typed, so the empty-state advice can name the filter that emptied the list instead of
     leaving them to work out which one it was. Only location is named: it is the group whose value the reader chose
     and cannot see once the list is empty. */
  const emptyStateFilterNames = {
    location: (badgeFilterValues.location || "").trim() || undefined,
  };
  /* The one sentence both zero-row surfaces say about the filters. The degraded card needs it too (17 Dec): "we could
     not read your city" must never be dressed as "your city has no jobs", so it states the filters and the way out
     alongside its own failure sentence. */
  /* The advice must not send a reader to a control that will not open (live walk, 23 Dec): "Try adjusting your search
     keyword or country filters" beside a Country control that is Pro-locked for this reader. Groups the reader cannot
     change here are left out of the sentence; groups that come from their saved preferences are named apart, because
     the way out of those is Settings, not this bar. */
  const emptyStateAdviceText = emptyStateAdvice(
    [
      // The keyword is not a filter group the count sees, so it is named here.
      ...(debouncedSearch.trim() ? ["search keyword"] : []),
      ...activeFilterLabels(badgeFilterValues, { yearsOn: yearsFilterReady === true }),
    ],
    {
      names: emptyStateFilterNames,
      // Category is the one filter a guest or Free reader may change (filterLock.ts); every other group is locked.
      locked: filtersLocked(isPro, planUnknown)
        ? activeFilterLabels(badgeFilterValues, { yearsOn: yearsFilterReady === true }).filter((label) => {
            const base = label.trim().toLowerCase();
            // filterLock.ts names what the lock covers: country, level, job type, work model, date posted, experience,
            // company, salary, source and the All Filters sheet. Category works, and location is not in that list - the
            // city box stays usable for a Free reader - so neither may be dropped from the sentence. Naming a locked
            // group sends the reader to the paywall; dropping an open one is the same wrong sentence from the other side.
            return base !== "category" && base !== "location";
          })
        : [],
      // The same rows the Current filters panel labels "(saved)", so the two surfaces name the same set.
      saved: savedFilterRows.map(([label]) => label.replace(/\s*\(saved\)$/i, "").trim().toLowerCase()),
    }
  );

  /* A pool timeout that composed to nothing is not a fault, and a Retry cannot fix it: the same filters spend the same
     budget and fail the same way. It gets the truthful sentence and the control that changes the answer - but only
     while there is a filter to clear. With nothing set, re-asking is the only action left and the card keeps its Retry
     rather than showing a Reset that would do nothing. */
  const poolTimeoutNoRetry = isPoolTimeoutEmpty(feedDegradedReason) && (hasActiveFilters || savedNarrowingActive);

  /**
   * Owner, 20 Dec 2026 (via main): the date-posted control wins - "Any time" clears the window stored in the reader's
   * preferences, because the feed applies that stored window server-side, so clearing only the control would leave the
   * list filtered while the control says "Any time".
   *
   * One helper for every surface that can say it (main, 28 Dec 2026). Before this, only the bar's own path reached the
   * clear: the drawer and both sheets applied "Any time" to the session and left the stored window behind, so the same
   * label did two different things to one preference depending on which control was open.
   */
  const saveDateWindowChoice = (requested: string | null | undefined) => {
    if (!user || !preferences) return;
    const next = dateWindowPatch(preferences, requested);
    if (!next) return;
    saveUserPreferences(next, user.id)
      .then(() => setPreferences(next))
      .catch(() =>
        toast.error(
          dateWindowClearedByReader(requested)
            ? "Could not clear your saved date filter."
            : "Could not save your preferences. Your changes are still here, please try again."
        )
      );
  };

  const handleFilterChange = (patch: Partial<JobFilterValues>) => {
    trackFilterChanged("/jobs");
    dismissSaved(SAVED_CONTROL_KEYS.filter((k) => patch[k] !== undefined));
    if (patch.countryCode !== undefined) setSelectedCountryCode(patch.countryCode);
    if (patch.location !== undefined) setSelectedLocation(patch.location);
    if (patch.category !== undefined) {
      setSelectedCategory(patch.category);
      if (patch.category) setRejectedCategory("");
      categoryClearedRef.current = true;
    }
    if (patch.level !== undefined) setSelectedLevel(patch.level);
    if (patch.jobType !== undefined) setSelectedJobType(patch.jobType);
    if (patch.workModel !== undefined) {
      setSelectedWorkModel(patch.workModel);
    }
    if (patch.datePosted !== undefined) {
      setSelectedDatePosted(patch.datePosted);
      // The bar's own path, unchanged in behaviour: the clear lives in one helper now so the drawer and the sheets
      // reach it too.
      saveDateWindowChoice(patch.datePosted);
    }
    if (patch.experience !== undefined) setSelectedExperience(patch.experience);
    if (patch.salaryMin !== undefined) setSelectedSalaryMin(String(patch.salaryMin));
    if (patch.salaryMin !== undefined) persistSalaryFloor(String(patch.salaryMin));
    if (patch.sourceType !== undefined) setSelectedSourceType(patch.sourceType);
    if (patch.company !== undefined) setSelectedCompany(patch.company);
    if (patch.sort !== undefined) setSortBy(patch.sort);
    // The taxonomy tree writes its own three fields, and this handler used to drop them: the pick arrived, the
    // category chip was cleared by the picker, and nothing replaced it, so a section or pill never reached the URL
    // or the request. Live, 22 Dec: pick a section, press Confirm, URL unchanged.
    if (patch.jobFunctionCategory !== undefined || patch.jobFunctionSection !== undefined || patch.jobFunctionPill !== undefined) {
      setSelectedJobFunction({
        category: patch.jobFunctionCategory ?? "",
        section: patch.jobFunctionSection ?? "",
        pill: patch.jobFunctionPill ?? "",
      });
    }
    setPage(1);
  };

  /**
   * The salary floor a reader sets on this screen is theirs, so it is saved (owner, 20 Dec 2026, via main: "save the
   * salary floor from the jobs screen too", because a reload forgot it and the reader had to type it again).
   *
   * Only an explicit change on this screen writes. A restore from the saved row or from a URL param is not a change,
   * and saving one would let a shared `?salaryMin=...` link overwrite the floor the reader set somewhere else - the
   * opposite of what he asked for.
   *
   * The save SPREADS the loaded preferences on purpose: `saveUserPreferences` is a full-row upsert
   * (src/lib/auth/session.ts:888 - `roles: prefs.roles || []`, `locations: prefs.locations || []`, and so on), so a
   * save carrying only the floor would erase the reader's roles, locations, categories, experience level, job types
   * and work auth. Every save site on this page spreads the loaded row for the same reason.
   *
   * Debounced because the floor control can fire per keystroke; the last value wins and a half-typed number is never
   * written.
   */
  const persistSalaryFloor = useCallback((rawMin: string) => {
    if (!user) return;
    // Loaded on the interaction, never with the route: the save, its debounce and the patch builder all live in the
    // module (CI, 20 Dec: chunk 7303 was 593 bytes over with that code in the first-load route chunk).
    void import("@/lib/jobs/salaryFloorSave")
      .then((m) => m.saveSalaryFloorLater({ preferences, rawMin, currency: salaryFloorCurrency, userId: user.id, onSaved: setPreferences }))
      .catch(() => toast.error("Could not save your salary floor."));
  }, [user, preferences, salaryFloorCurrency]);

  const handleApplyAllFiltersNow = (updated: JobFilterValues, nextYears: ExplicitYears | null) => {
    // An Apply changes only what the reader changed in the sheet. It dismissed all four saved values on every press, so
    // one phone filter sent the country as "all" and the feed went worldwide (row 559). The desktop drawer opens on the
    // feed's country and the sheets on the bar's own value, so that is what "changed" is measured from. A country the
    // drawer only showed is not a new choice: sent as one, it would drop the reader's saved cities from the request.
    const shown = allFiltersDrawerOpen ? badgeFilterValues : filterValues;
    const changed = (k: SavedControlKey) => Boolean(updated.clearedAll) || (updated[k] || "") !== (shown[k] || "");
    dismissSaved(SAVED_CONTROL_KEYS.filter(changed));
    trackFilterChanged("/jobs");
    if (changed("countryCode")) setSelectedCountryCode(updated.countryCode || "");
    setSelectedLocation(updated.location);
    setSelectedCategory(updated.category);
    categoryClearedRef.current = true;
    setSelectedLevel(updated.level);
    setSelectedJobType(updated.jobType);
    setSelectedWorkModel(updated.workModel);
    setSelectedDatePosted(updated.datePosted);
    // The drawer's and the sheets' "Any time" reaches the stored window too (main, 28 Dec 2026): one behaviour
    // everywhere, so a reload cannot bring back a window the reader has just declined.
    saveDateWindowChoice(updated.datePosted);
    if (updated.experience !== undefined) setSelectedExperience(updated.experience);
    setSelectedSalaryMin(updated.salaryMin !== undefined ? String(updated.salaryMin) : "");
    persistSalaryFloor(updated.salaryMin !== undefined ? String(updated.salaryMin) : "");
    setSelectedSourceType(updated.sourceType || "");
    setSelectedCompany(updated.company || "");
    // Sheets without list controls (desktop drawers) leave these undefined: keep the current lists.
    if (updated.excludedTitles) setSelectedExcludedTitles(updated.excludedTitles);
    if (updated.includedCompanies) setSelectedIncludedCompanies(updated.includedCompanies);
    if (updated.excludedCompanies) setSelectedExcludedCompanies(updated.excludedCompanies);
    if (nextYears) setSelectedYears(nextYears);
    setSortBy(updated.sort);
    // Same drop as the bar's handler, on the drawer's path: the draft carries the tree's three fields
    // (AllFiltersDrawer.tsx:711-713, passed whole at :416) and this handler applied none of them.
    if (updated.jobFunctionCategory !== undefined || updated.jobFunctionSection !== undefined || updated.jobFunctionPill !== undefined) {
      setSelectedJobFunction({
        category: updated.jobFunctionCategory ?? "",
        section: updated.jobFunctionSection ?? "",
        pill: updated.jobFunctionPill ?? "",
      });
    }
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
      if (epoch !== yearsEpoch.current) return false;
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

  // The demo's flags, published to every surface under the page so the card and filter lanes read them without
  // taking props from here. Outside the demo this is DEMO_FLAGS_OFF.
  // The one row the post-pricing state leaves open, named once: the flags below and the card's own demoUnlocked prop
  // both read it, so the context and the cards can never disagree about which job is open.
  const demoOpenJobId = demo && demoPhase === "post_pricing" ? demoFeed.topRow?.id ?? null : null;

  const demoFlags: DemoFlags =
    demo && demoPhase
      ? demoFlagsFor({ category: demoCategory, phase: demoPhase, openJobId: demoOpenJobId })
      : DEMO_FLAGS_OFF;

  /**
   * Leave the category step for the destination that sent the reader here, when there is one.
   *
   * Owner, 19 Dec: the gate sends an unpaid reader to this step with /jobs in `next`, and that reader must land on the
   * feed with their five open cards - not on the guest tour, which is a different journey with a different ending. The
   * destination is validated here the same way every other return path in the app validates one, so the parameter can
   * never walk the reader off-site.
   */
  const leaveToPickedDestination = (): boolean => {
    if (typeof window === "undefined") return false;
    const next = new URLSearchParams(window.location.search).get("next") || "";
    if (!next.startsWith("/") || next.startsWith("//") || next.includes("\\")) return false;
    window.location.assign(next);
    return true;
  };

  return (
    <DemoFunnelProvider flags={demoFlags}>
    <div data-demo={demo ? "1" : undefined} className={`cm-jobs-reference ${isListView ? "cm-mobile-list" : "cm-mobile-detail"} min-h-screen bg-[#F8FAFC] text-[#0F172A] flex flex-col font-sans`}>
      {demo && demoResolved && demoPhase !== "post_pricing" && demoNotice && (
        // Owner, 15 Dec: with no category step there is nowhere else for the demo's own failure line to live, so it
        // sits over the tour with the retry on it. Same copy and same colours the step used.
        <div
          data-testid="demo-feed-notice"
          role="status"
          className="fixed left-1/2 top-4 z-[70] flex w-[min(92vw,560px)] -translate-x-1/2 items-start gap-3 rounded-xl border border-[#FDE68A] bg-[#FFFBEB] px-4 py-3 text-[13px] leading-5 text-[#7C2D12] shadow-sm"
        >
          <span className="min-w-0 flex-1">{demoNotice}</span>
          <button
            type="button"
            onClick={() => {
              setDemoNotice("");
              demoFeed.retry();
            }}
            className="shrink-0 rounded-full bg-[#1C41BA] px-3 py-1.5 text-[12px] font-semibold text-white"
          >
            Try again
          </button>
        </div>
      )}
      {demo && demoPhase === "category" && (
        // Owner, 16 Dec 2026: "view job then select catagory then demo". The picker is the filter bar's own component,
        // mounted here rather than rebuilt - it takes a value and a callback and loads its own catalog, so nothing
        // about the filter bar or its paywall is duplicated. Picking one moves to the tour's URL, which is what makes
        // the choice survive a reload and what the session route reads.
        <div className="fixed inset-0 z-[75] flex flex-col bg-[#F8FAFC]" data-testid="demo-category-step">
          <div className="mx-auto w-full max-w-xl px-4 pt-10">
            <h1 className="text-xl font-bold text-[#0F172A]">Pick a category</h1>
            <p className="mt-1 text-sm text-[#475569]">
              Choose the kind of role you want to see. The demo opens on that category.
            </p>
            <div className="mt-5 rounded-2xl bg-white p-4 shadow-sm">
              <JobFunctionPicker
                tier={categoryTier}
                // Owner, 19 Dec 2026: "default me computer science rakhdo". The reader who lands here sees their
                // category already chosen rather than a blank list next to a sentence saying the demo opens on it. The
                // value is the same one the continue button records, read from the same helper, so a reader who looks
                // and a reader who just continues cannot end up in different places. It is a visual state only: no
                // cookie is written until the reader picks or continues, so an arrival that is abandoned leaves nothing
                // durable behind.
                value={demoCategory || DEMO_DEFAULT_CATEGORY}
                onChange={(picked) => {
                  // A click on the already-chosen row arrives here as "" - JobFunctionPicker treats the active option as
                  // a clear. On this step that click is a confirmation, not a request to choose nothing: the reader must
                  // end up with a category either way, and the continue button and skip both record the default. So an
                  // empty value takes the default the step opened on and continues, which is the only reading that does
                  // not leave the reader stuck on a chip that does nothing when they touch it.
                  const next = (picked || "").trim() || DEMO_DEFAULT_CATEGORY;
                  // Owner, 19 Dec: the pick is recorded before anything navigates, because a reader who came from the
                  // /jobs gate continues straight to /jobs and the gate reads this cookie on the way back.
                  writeDemoCategoryCookie(next, user?.id ?? null);
                  if (leaveToPickedDestination()) return;
                  // The choice moves the page into the tour and rewrites the URL to the one the funnel already uses,
                  // so a reload lands on the same tour rather than asking again.
                  setDemoCategory(next);
                  setDemoPhase("tour");
                  window.history.replaceState({}, "", demoCategoryHref(next));
                }}
                idPrefix="demo-category"
              />
              {/* No dead end: the picker's list comes from the catalog read, and that read can fail. Without this, a
                  failed read leaves the demo's entry with nothing to click - it would turn a readable demo into a
                  blank screen. The route picks its own ten when no category is named, which is exactly what this
                  does, so the reader still gets the tour. */}
              <button
                type="button"
                data-testid="demo-category-skip"
                onClick={() => {
                  // Owner, 19 Dec: a reader who just continues gets the default category, so /jobs opens their window
                  // instead of asking again. "default me computer science rakhdo". SPEC 20 (29 Dec): the step records
                  // that it was ANSWERED, not that engineering was picked - the window still opens on the default
                  // (demoCategoryOrDefault), and the feed is not seeded with a filter nobody chose.
                  writeDemoCategoryCookie("", user?.id ?? null);
                  if (leaveToPickedDestination()) return;
                  setDemoCategory("");
                  setDemoPhase("tour");
                  window.history.replaceState({}, "", DEMO_ROUTE);
                }}
                className="mt-3 text-[13px] font-semibold text-[#1C41BA] hover:underline"
              >
                Skip and open the demo
              </button>
            </div>
          </div>
        </div>
      )}
      {/* <GuideHeader /> replaced by unified AppIconRail / AppTopBar shell before and after login (!user) */}

      {/* Left Icon Rail (fixed 72px wide narrow / 240px expanded on desktop, bottom tab bar on mobile) */}
      {/* Nav prefetches are warmed on intent or idle here, not on mount: six of them plus the chunks behind them
          were landing inside the window between the route commit and the first tour step (measured 15 Dec). */}
      <AppIconRail prefetchMode="intent" isPro={isPro} planUnknown={planUnknown} />
      <NavPrefetchOnIdle hrefs={["/", "/resume", "/tracker", "/profile", "/radar", "/settings"]} />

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
          // A null user before the session read settles is "not known yet", not a guest: the bar must not paint
          // "Log in / Get started" over a live session and swap it a second later (audit, 13 Dec). The same is true
          // AFTER the first answer: the read can come back null while the browser still holds a session, and the page
          // then declared itself resolved and painted the guest pair anyway (CM item 3, 20 Dec 2026 - on screen at
          // 1.6s with the cookie present, then swapped to the account chip). While a stored session is unread the bar
          // stays unresolved, bounded by AUTH_PENDING_GRACE_MS so a stale cookie cannot hide the way in.
          authResolved={sessionResolved && !(hasStoredSession() && !user && !authPendingGraceOver)}
          // Undefined while the plan is unread: the bar's own tri-state then suppresses the "Upgrade to Pro" promo
          // and the plan pill, so a reader we cannot place is not told they are on Free. Live check 14 Dec showed
          // the promo rendering on /jobs while the entitlement read was stalled.
          isPro={isProDefinitive ? isPro : undefined}
          // 29 Dec 2026 (owner: "This bar should be same for all the tabs"): the bar carries the same right cluster as
          // every other tab - avatar, name, plan pill - so `hidePlanPill` is gone. It was the only reason /jobs showed
          // an avatar alone.
          prefetchMode="intent"
          // Mobile feed shows the same tabs (the old External carve-out went away with the tab itself).
          mobileTabs={isListView ? jobTabs : undefined}
        />
        <main
          id="main-content"
          data-testid="jobs-main-content"
          className={`flex-1 w-full max-w-[1440px] mx-auto px-4 sm:px-6 lg:px-8 pt-3 sm:pt-4 space-y-3 pb-4 md:pb-32 lg:pb-12 ${isListView ? "xl:grid xl:grid-cols-[minmax(0,1fr)_316px] xl:grid-rows-[auto_1fr] xl:gap-x-8 xl:items-start xl:max-w-none" : ""}`}
        >
          {detailLoading || awaitingPlanTap || Boolean(selectedJob && planUnknown) ? (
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
          ) : selectedJob && (canOpenJobDetail || selectedJob.id === addressJobId) ? (
            /* In-place job detail swap inside the same shell. Pro only: a guest or a Free reader never reaches this
               branch, and the effect above closes any path that tried to set selectedJob for them. */
            <div className="max-w-[880px] lg:max-w-[1240px] w-full mx-auto">
              <JobDetailView
                job={detailJob ?? selectedJob}
                candidate={candidate}
                resumeState={resumeState}
                requirementChecks={detailRequirementChecks}
                preferredCompanyTypes={preferences?.preferredCompanyTypes ?? []}
                user={user}
                isPro={proFieldsVisible}
                planUnknown={planUnknown}
                isSaved={savedJobIds.includes(selectedJob.id)}
                isApplied={Boolean(selectedJobTrackedApp && selectedJobTrackedApp.stage !== "saved")}
                trackedStage={selectedJobTrackedApp?.stage || null}
                isUpdatingApplied={updatingAppliedJobId === selectedJob.id}
                onSave={() => handleSaveJob(selectedJob)}
                onToggleApplied={() => handleToggleApplied(selectedJob)}
                onApply={(e) => {
                  trackFunnelEvent("apply_started", { path: "/jobs" });
                  phCapture("job_apply_clicked", { jobId: selectedJob?.id });
                  if (
                    shouldShowUpgradeOnTap({
                      contextReady: accessContextReady,
                      isPro,
                      isProDefinitive,
                      signedIn: Boolean(user),
                    }) ||
                    selectedJob?.proUnlockError
                  ) {
                    handleLockedAction(e, selectedJob?.id);
                  }
                }}
                onBack={handleBackToList}
                onRetryUnlock={proUnlockFailed ? undefined : () => handleRetryUnlock(selectedJob.id)}
                isRetryingUnlock={isRetryingUnlock}
                descriptionLoading={readingJobId === selectedJob.id}
                similarJobs={similarJobs}
                onSelectJob={(job) => {
                  void handleSelectJob(job);
                  window.scrollTo({ top: 0, behavior: "smooth" });
                }}
                isExpired={detailStatus === "expired" || selectedJob.isExpired}
                onLoadCompanyProfile={handleLoadCompanyProfile}
              />
            </div>
          ) : (
            <>
              <div className="space-y-2 sm:space-y-3 lg:col-start-1">
                {/* Desktop saved-priorities banner and "Recommended uses your saved preferences" row removed (owner, 28 Nov 09:14).
                    Saved preferences stay editable: phone Filters button and the All Filters drawer open the same sheet. */}
                {user && (
                  <PreferencesSheet
                    key={user.id}
                    ownerId={user.id}
                    isOpen={preferencesOpen}
                    onClose={() => setPreferencesOpen(false)}
                    committed={preferences}
                    // The category rows drive the page's own category filter - the same setter the All Filters drawer
                    // ends at - so the phone reaches ?category= and a hard filter instead of a saved preference that
                    // only re-ranked. activeCategory feeds the row's checked state back after a pick.
                    onPickCategory={setSelectedCategory}
                    activeCategory={selectedCategory}
                    // Sections and pills on the phone, beside the role search. A pick clears the old category for
                    // the same reason the desktop does: the two vocabularies are alternatives, and sending both
                    // ANDs them into nothing.
                    onPickJobFunction={(sel) => {
                      setSelectedJobFunction(sel ?? { category: "", section: "", pill: "" });
                      if (sel) setSelectedCategory("");
                    }}
                    activeJobFunction={selectedJobFunction}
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
                  // While the reader's newest filter is loading over a list that is still the previous one, the strip
                  // keeps naming the previous one and says it is updating. Labelling old rows with a filter they were
                  // not fetched with is the one thing the strip must never do (owner, 24 Dec).
                  appliedFilters={feedListStale ? appliedFilterValues : null}
                  search={search}
                  onClearSearch={() => setSearch("")}
                  onChange={handleFilterChange}
                  onClearAll={handleResetFilters}
                  // Live walk, 23 Dec, mobile: with a Part-time filter applied the Filters button carried no count, and the
                  // reader could not tell a filtered list from an unfiltered one without opening the sheet. The badge was
                  // counting SAVED PREFERENCES on a phone, not the filters the button opens (owner, 15 Dec: the phone's
                  // Filters tap opens the filter sheet for everyone). One number, the one the button's own sheet applies.
                  // `filterValues`, not `badgeFilterValues`: the latter seeds the resolved feed country, so a reader who
                  // has set nothing would be told they have one filter (24 Dec: the badge and the sheet must agree).
                  activeCount={activeFilterGroupCount(filterValues, { yearsOn: yearsFilterReady === true })}
                  onOpenAllFilters={() => { yearsEpoch.current++; setAllFiltersDrawerOpen(true); }}
                  // Owner, 15 Dec: the phone's Filters tap opens the filter sheet for everyone, signed in or not.
                  //
                  // It used to send a signed-in reader to the preferences editor instead, and that editor has no locks:
                  // measured on live (15 Dec, Free account at 390), a reader could tick Job type = Contract, press
                  // UPDATE, watch the filter badge go 2 to 3 and get the filtered feed, with no paywall anywhere - while
                  // the same eight fields (Job type, Work model, Country, Level, Date posted, Min Salary, Source,
                  // Company) are Pro on desktop. The filter sheet already draws those locks and already opens the
                  // paywall, so the phone now uses it. Preferences keeps its own entry: the saved-summary row's Edit.
                  onOpenMobileFilters={() => setMobileFiltersOpen(true)}
                  isMobileFiltersOpen={mobileFiltersOpen}
                  mobileFiltersTriggerRef={filtersTriggerRef}
                  allFiltersTriggerRef={allFiltersTriggerRef}
                  hasConfirmedResume={hasConfirmedResume}
                  savedDisplay={savedDisplay}
                  // The same derivation the Current filters panel uses, so the Active row names every filter that is
                  // narrowing the list - including the saved ones it used to leave out.
                  savedFilterRows={savedFilterRows}
                  isPro={isPro}
                  planUnknown={planUnknown}
                  categoryTier={categoryTier}
                  salaryCurrency={salaryFloorCurrency}
                  onLockedFilterTap={handleLockedFilterTap}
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
                  activeCount={activeFilterGroupCount(badgeFilterValues, { yearsOn: yearsFilterReady === true })}
                  salaryCurrency={salaryFloorCurrency}
                  savedDateWindow={appliedDateWindow.fromSaved ? appliedDateWindow.window : ""}
                  setupCategory={categoryFromSetup}
                  triggerRef={allFiltersTriggerRef}
                  savedFallback={{ countryCode: resolveFeedCountry(queryCountryCode, savedDisplay?.countryCode) }}
                  categoryTier={categoryTier}
                  yearsControl={{
                    ready: yearsFilterReady === true,
                    // Both feeds apply required years: the search route calls applyRequiredYears on the same
                    // params the recommended route does (owner report, 12 Dec: the control was hidden on All Jobs).
                    tabSupported: true,
                    checking: yearsChecking,
                    saved: preferences && (preferences.requiredYearsMin != null || preferences.requiredYearsMax != null)
                      ? { min: preferences.requiredYearsMin ?? null, max: preferences.requiredYearsMax ?? null }
                      : null,
                  }}
                  onYearsRecheck={() => { void refreshYearsCapability({ fresh: true }); }}
                  // The drawer's Areas of Interests controls read the same capability answer the readiness check just
                  // fetched, so opening the drawer costs one request, not two that could disagree.
                  capabilities={serverCapabilities ?? NO_CAPABILITIES}
                  savedPriorities={
                    savedSummary
                      ? { summary: savedSummary, onEdit: () => { yearsEpoch.current++; setAllFiltersDrawerOpen(false); setPreferencesOpen(true); } }
                      : undefined
                  }
                  isPro={isPro}
                  planUnknown={planUnknown}
                  preferences={preferences}
                  accountPlan={isPro ? "pro" : isProDefinitive ? "free" : "unknown"}
                  onSavePreferences={async (next) => {
                    // Areas of Interests / Company Insights are saved preferences: one write, then the saved-event
                    // re-read changes the feed query key and the list reloads with them applied on every tab.
                    if (!user) return;
                    await saveUserPreferences(next, user.id);
                    toast.success("Filters saved. Refreshing your feed.");
                  }}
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
                  planUnknown={planUnknown}
                  onLockedFilterTap={handleLockedFilterTap}
                  // A guest on the demo signs up into the funnel, not onto the feed (row 157): the same destination the
                  // tour's last step and the line under the cards carry.
                  signInHref={demo ? demoGuestSignupHref() : undefined}
                  // A signed-in reader is not told to sign in: these two groups are profile settings, and the sentence
                  // is where they are set. `user` alone is not evidence of a guest (see hasStoredSession): a cold
                  // navigation can answer null for a signed-in reader, and the line must not flip while it does.
                  signedIn={Boolean(user) || hasStoredSession()}
                  // The same currency the tablet sheet takes (main, 28 Dec 2026): the phone sheet had no salary floor
                  // at all, so the bands had nothing to be expressed in.
                  salaryCurrency={salaryFloorCurrency}
                savedDateWindow={appliedDateWindow.fromSaved ? appliedDateWindow.window : ""}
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
                  activeCount={activeFilterGroupCount(badgeFilterValues, { yearsOn: yearsFilterReady === true })}
                  triggerRef={filtersTriggerRef}
                  isPro={isPro}
                  planUnknown={planUnknown}
                  salaryCurrency={salaryFloorCurrency}
                  onLockedFilterTap={handleLockedFilterTap}
                />
              </div>

              {/* Jobs List Feed & Right Rail (Main Column ~1240px, Right Rail ~316px, Gap 32px on Desktop) */}
              <div className="flex flex-col xl:flex-row gap-8 items-start w-full min-w-0 xl:col-start-1">
                {/* Left Feed Column: about 1240px max on wide desktop, flex-1 */}
                <div className="w-full lg:max-w-[1240px] flex-1 space-y-3 min-w-0">
                  {bootstrapSlow && (
                    <div
                      data-testid="feed-bootstrap-slow"
                      role="status"
                      className="text-xs text-[#64748B] px-1 py-0.5 flex flex-wrap items-center gap-2"
                    >
                      <span>Loading your matches…</span>
                    </div>
                  )}
                  {rejectedCategory && !loadingJobs ? (
                    <div
                      data-testid="category-rejected-notice"
                      role="status"
                      className="flex items-start gap-2 rounded-[12px] border border-[#E2E8F0] bg-white px-3.5 py-2.5 text-[12px] text-[#475569]"
                    >
                      <AlertCircle className="w-4 h-4 text-[#B45309] shrink-0 mt-0.5" />
                      <span>
                        We don&apos;t have a category called &ldquo;{rejectedCategory}&rdquo;, so these are all jobs. Pick a
                        category from the filter to narrow them again.
                      </span>
                    </div>
                  ) : null}
                  {onboardingReplaced && (
                    <div
                      data-testid="onboarding-replaced-notice"
                      role="status"
                      className="flex items-start gap-2 rounded-[12px] border border-[#E2E8F0] bg-white px-3.5 py-2.5 text-[12px] text-[#475569]"
                    >
                      <AlertCircle className="w-4 h-4 text-[#B45309] shrink-0 mt-0.5" />
                      <span>
                        You asked for the setup page. Your setup is already finished, so we opened your jobs.
                        {selectedCategory ? ` The list shows the category ${categoryPickLabel(selectedCategory)}.` : ""}
                      </span>
                    </div>
                  )}
                  {feedListStale && (
                    /* The click's own answer, in the place the reader is looking. The column used to go blank here for
                       the length of the request (4 s to 11 s measured on live, 24 Dec), which is what "nothing happens
                       at all" meant. The cards below stay, dimmed and inert, until the new answer replaces them. */
                    <div
                      data-testid="feed-updating"
                      role="status"
                      aria-live="polite"
                      className="text-xs text-[#475569] px-1 py-0.5 flex items-center gap-2"
                    >
                      <span
                        className="h-3 w-3 rounded-full border-2 border-[#CBD5E1] border-t-[#2563EB] animate-spin motion-reduce:animate-none"
                        aria-hidden="true"
                      />
                      <span>Updating results…</span>
                    </div>
                  )}
                  {loadingJobs || awaitingFirstRows ? (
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
                      {!feedBadRequest && (
                      <p className="text-xs text-[#475569] max-w-sm mx-auto" data-testid="feed-failure-copy">
                        {/* A pool timeout with nothing to serve is not a fault and a retry cannot fix it: the same
                            filters spend the same budget and fail the same way. Say what is true, and offer the one
                            control that changes the answer. Every other failure keeps its sentence and its Retry. */}
                        {poolTimeoutNoRetry
                          ? POOL_TIMEOUT_EMPTY_SENTENCE
                          : isDeadlineEmpty(feedDegradedReason) || isDeadlineReadTimeout(feedDegradedReason)
                          ? DEADLINE_EMPTY_SENTENCE
                          : feedFailureSentence(feedFailureReason, "card", { retryInSeconds: feedRetryWaitSeconds }) ??
                            "We encountered a temporary issue querying the jobs directory. Please try again."}
                      </p>
                      )}
                      {hasActiveFilters && !isJobFunctionFilterConflict(feedFailureReason) && (
                        /* What the reader's own filters are, beside the failure: a degraded answer is not evidence that
                           the city has no jobs, and the two must not read as one claim.
                           Not for the pair refusal (25 Dec 2026): there the advice named the country filter, which is
                           not part of the conflict, and sent the reader to change something that cannot help. The
                           failure sentence itself names the two filters that do conflict. */
                        <p className="text-xs text-[#475569] max-w-sm mx-auto" data-testid="feed-degraded-advice">
                          {emptyStateAdviceText}
                        </p>
                      )}
                      <div className="pt-2">
                        {poolTimeoutNoRetry || feedBadRequest ? (
                          /* The empty state's own Reset control, unchanged, in the slot the Retry would have used:
                             retrying this filter set is the one thing that cannot help. */
                          <button
                            type="button"
                            /* Same label, same meaning: it clears the reader's filters, so the saved floor goes with them
                               (row 290). Left on the session reset alone it is the third copy of the same lie. */
                            onClick={handleResetFilters}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#F1F5F9] hover:bg-[#E2E8F0] text-[#0F172A] text-xs font-bold transition cursor-pointer min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
                          >
                            <RotateCcw className="w-3.5 h-3.5 text-[#2563EB]" />
                            <span>Reset active filters</span>
                          </button>
                        ) : (
                          <button
                            type="button"
                            disabled={feedRetryWaitSeconds > 0}
                            onClick={() => {
                              setIsDegraded(false);
                              setLoadingJobs(true);
                              setRetryNonce((n) => n + 1);
                            }}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-bold transition cursor-pointer min-h-[44px] disabled:opacity-60 disabled:cursor-default"
                          >
                            <RotateCcw className="w-3.5 h-3.5" />
                            <span>{feedRetryWaitSeconds > 0 ? `Retry in ${feedRetryWaitSeconds}s` : "Retry"}</span>
                          </button>
                        )}
                      </div>
                    </div>
                  ) : trackerReadFailed && (activeTab === "saved" || activeTab === "liked" || activeTab === "applied") && displayedJobs.length === 0 ? (
                    /* The reader's own stored list, and the read that would fill it failed. The empty state below is
                       reachable only on success: "No tracked applications yet" is a claim about the reader's data, and
                       a failed query is not evidence for it. */
                    <div
                      data-testid="tracker-read-failed"
                      role="alert"
                      className="bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-6 sm:p-14 text-center space-y-3 shadow-none"
                    >
                      <div className="w-12 h-12 rounded-full bg-amber-50 text-amber-600 flex items-center justify-center mx-auto">
                        <AlertCircle className="w-6 h-6" />
                      </div>
                      <h3 className="text-base font-bold text-[#0F172A]">
                        {activeTab === "applied" ? "Couldn't load your applications" : "Couldn't load your saved jobs"}
                      </h3>
                      <p className="text-xs text-[#475569] max-w-sm mx-auto" data-testid="tracker-read-failed-copy">
                        {appliedCount > 0 && activeTab === "applied"
                          ? `Your tracker shows ${appliedCount} application${appliedCount === 1 ? "" : "s"}. Reading them failed just now, so this is not an empty list.`
                          : "Reading your tracker failed just now. This is not an empty list - your saved jobs and applications are still there."}
                      </p>
                      <div className="pt-2">
                        <button
                          type="button"
                          onClick={() => void reloadTracker()}
                          className="inline-flex items-center justify-center h-9 px-4 rounded-lg bg-[#2563EB] hover:bg-[#1D4ED8] text-white text-xs font-semibold"
                        >
                          Retry
                        </button>
                      </div>
                    </div>
                  ) : displayedJobs.length === 0 && !onDemoAddress && !(canLoadMore && (loadMoreError || autoLoadPaused)) ? (
                    /* Zero rows says something in every state where nothing else does (17 Dec). The old suppression
                       covered every continuation, including one merely in flight - and the tail renders under cards,
                       so a column with no cards and a continuation running showed nothing at all: no sentence, no
                       control. It now covers only the states where the tail really does render recovery, a failed or
                       paused continuation, because there the reason there are no rows is the failure or the pause and
                       "no positions match your active filters" would be false. */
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
                        {(activeTab === "saved" || activeTab === "liked")
                          ? savedCount === 0
                            ? "No saved jobs yet"
                            : "No saved jobs match your active filters"
                          : activeTab === "applied"
                          ? appliedCount === 0
                            ? "No tracked applications yet"
                            : "No applied jobs match your active filters"
                          : hasActiveFilters
                          ? "No positions match your active filters"
                          : savedNarrowingActive
                          ? "No positions match your saved preferences"
                          : "No positions currently found"}
                      </h3>
                      <p className="text-xs text-[#475569] max-w-sm mx-auto">
                        {(activeTab === "saved" || activeTab === "liked")
                          ? savedCount === 0
                            ? "Save roles you're interested in by clicking the bookmark/heart icon on any job card to review them later."
                            : "Try clearing or broadening your filters to view all your saved roles."
                          : activeTab === "applied"
                          ? appliedCount === 0
                            ? /* Live walk, 23 Dec: a Free reader was told "Mark jobs as applied to track interview stages,
                                 application dates, and notes in one place" while that one place - the tracker - is the
                                 paywall they were not told about. The gate is named where the reader meets it, in the
                                 shape of "Job descriptions are part of Pro." */
                              (isPro || planUnknown
                                ? "Mark jobs as applied to track interview stages, application dates, and notes in one place."
                                : "Tracking applications is part of Pro.")
                            : "Try clearing or broadening your filters to view all your applied positions."
                          : hasActiveFilters
                          ? emptyStateAdviceText
                          : savedNarrowingActive
                          ? `Your saved ${savedNarrowing.join(" and ")} narrows this list. Clear it to see the roles outside it.`
                          : "Career site postings refresh on a schedule. Try checking back shortly."}
                      </p>
                      {(hasActiveFilters || savedNarrowingActive) && (
                        <div className="pt-2">
                          <button
                            type="button"
                            /* Each label does what it says: resetting the session's filters leaves the saved
                               preferences alone, and only "Clear saved preferences" dismisses them too. */
                            /* Row 290, third button: with active filters this is Clear all in another place, so it takes Clear
                               all's path and clears the saved floor too. A saved floor is itself an active filter, which
                               is why a reader who has one lands in this state whenever the list comes back empty. */
                            onClick={savedNarrowingActive && !hasActiveFilters ? handleClearSavedPriorities : handleResetFilters}
                            className="inline-flex items-center gap-1.5 px-4 py-2 rounded-full bg-[#F1F5F9] hover:bg-[#E2E8F0] text-[#0F172A] text-xs font-bold transition cursor-pointer min-h-[44px] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD]"
                          >
                            <RotateCcw className="w-3.5 h-3.5 text-[#2563EB]" />
                            <span>{savedNarrowingActive && !hasActiveFilters ? "Clear saved preferences" : "Reset active filters"}</span>
                          </button>
                        </div>
                      )}
                    </div>
                  ) : (
                    /* Job Cards List (Single column, 12px gap) */
                    <div className="space-y-3 pb-[var(--cm-cookie-notice-height,0px)]">
                      {appliedEligibility && appliedEligibility.countries && appliedEligibility.countries.length > 0 && (
                        <div className="text-xs text-[#64748B] px-1 py-0.5" data-testid="eligibility-banner">
                          {/* No number: appliedEligibility.filteredOut is a page or scan drop, not a corpus count
                              (the search route sets it from the served page and from the scanned candidates), so a
                              "N hidden" here claimed a corpus total it never had. The sentence alone is true. */}
                          Showing jobs eligible in {appliedEligibility.countries.join(", ")} (+ worldwide remote)
                        </div>
                      )}
                      {/* The notice describes the feed's answer, so it belongs where that answer is what the reader
                          is looking at. Live, 20 Dec 2026: with the Saved tab open it read "This list shows the newest
                          jobs rather than your ranked matches" over the reader's own saved jobs - a false sentence
                          about a list that is neither ranked nor the newest rows - and its Try again refetched the
                          feed rather than the saved list. The saved, liked and applied tabs are built from the
                          reader's tracker records, not from this response. */}
                      {activeTab === "recommended" && (noticeWiderSet || noticeRecencyOrder || noticeWindowDays !== null) && displayedJobs.length > 0 && (
                        /* The degraded answer serves the newest rows corpus-wide, so the list is wider than the
                           filters the reader set. Saying so is the difference between a fallback and a silent
                           substitution; the error block above is for a degraded answer that carried no rows.
                           Which fallback it was decides the sentence - the deadline fallback never ranked
                           anything and carries no scores, so it must not be described as a widened search. */
                        <FeedDegradedNotice
                          reason={noticeReason}
                          recencyOrder={noticeRecencyOrder}
                          relaxedLabels={feedRelaxedLabels}
                          windowDays={noticeWindowDays}
                          servedCount={feedServedRows}
                          pageSize={FEED_PAGE_SIZE}
                          needsResume={deadlineNeedsResume}
                          resumeUnknown={!resumeSettled}
                          scored={deadlineAnswerScored}
                          onRetry={() => {
                            // A press inside the short-fallback window used to leave the automatic re-ask armed: the
                            // press issued one request, the timer fired a moment later and issued a second one. The
                            // timer was only ever cleared on unmount or on a re-arm for the same key, and this button
                            // has no cooldown, so the only thing standing between the two was the reader's timing.
                            // The key is already in fallbackRefillKeysRef from the arm, so the press's own answer
                            // cannot arm a new one; clearing the pending timer is what closes the window (main, 27 Dec).
                            if (fallbackRefillTimerRef.current !== null) {
                              clearTimeout(fallbackRefillTimerRef.current);
                              fallbackRefillTimerRef.current = null;
                            }
                            setIsDegraded(false);
                            setLoadingJobs(true);
                            setRetryNonce((n) => n + 1);
                          }}
                        />
                      )}
                      {listedJobs.map((job, index) => {
                        const isSaved = savedJobIds.includes(job.id);
                        const staggerDelay = Math.min(index * 0.03, 0.3);
                        // Owner, 13 Dec: every served job shows its score, every time, wider-than-filters answers
                        // included - the server now orders a degraded page by the number it prints. A wider set that
                        // carries no number at all is the emergency deadline read (no preferences read, so nothing
                        // was scored): that one shows the explicit unavailable tile, never the resume prompt, because
                        // a resume cannot change a list that was never ranked against the reader.
                        // Demo (owner, 14 Dec): the demo's own number comes from the server's sample profile, so it is
                        // printed as-is - a guest would otherwise get null from every gate above. The card is told the
                        // number is an example, in the card's own framing rather than by the tour line above it.
                        // The post-onboarding demo's rows arrive scored: the demo route sends "score" and readDemoRows
                        // lifts it onto matchScore. The card reads matchScore, so this has to be handed on - without it
                        // the ten arrived scored and every card still said "Not scored yet" (measured on live, 15 Dec,
                        // careermonke demo 1247: the demo read carried 68.07 and 50, the cards showed nothing).
                        const postDemoScore = postDemo === "tour" && typeof job.matchScore === "number" ? job.matchScore : null;
                        const demoScore = demo && typeof job.matchScore === "number" ? job.matchScore : null;
                        const matchScore = demoScore ?? postDemoScore ?? getJobMatchScore(job, candidate, isPro, Boolean(user));
                        // The pill reads the same clock as the label beside it (first_seen_at). It used to gate on
                        // posted_at as well, so a re-dated row carried the label's arrival age and a posting-time badge
                        // at once (row 10). isEarlyApplicant bounds the age itself.
                        const isRecent = Boolean(isEarlyApplicant(job));
                        const postedRelative = arrivalAgeLabel(job.firstSeenAt) || null;
                        const companyPills = getCardLabelPills(job.jobFunctionSection, job.jobFunctionCategory, job.category, job.categorySource);

                        return (
                          /* One card's crash stays in that card: without this a single bad value in a row reaches the
                             route's error boundary and replaces the whole feed with "Unable to load jobs". */
                          <React.Fragment key={job.id}>
                          {index === categorySplit.firstRelaxedIndex && (
                            <div data-testid="category-boundary" className="flex items-center gap-3 px-1 pt-2 pb-1">
                              <span className="h-px flex-1 bg-[#CBD5E1]" />
                              <span className="text-[11px] font-bold uppercase tracking-wider text-[#64748B]">
                                More jobs outside {categoryBoundaryLabel}
                              </span>
                              <span className="h-px flex-1 bg-[#CBD5E1]" />
                            </div>
                          )}
                          <FeedRowBoundary jobId={job.id}>
                          <motion.article
                            data-testid="job-card"
                            data-job-id={job.id}
                            data-tour={index === 0 ? "tour-job-details" : undefined}
                            // Rows kept while a newer filter loads are the PREVIOUS list: they are not clickable,
                            // because a tap would open a job the reader has already filtered away, and they say so
                            // to assistive tech. pointer-events-none covers the mouse; the handler guard covers
                            // Enter, a stray programmatic click, and the children's own buttons.
                            data-feed-stale={feedListStale ? "true" : undefined}
                            aria-busy={feedListStale || undefined}
                            aria-disabled={feedListStale || undefined}
                            initial={shouldReduceMotion ? false : { opacity: 0, y: 10 }}
                            animate={{ opacity: 1, y: 0 }}
                            transition={
                              shouldReduceMotion
                                ? { duration: 0.01 }
                                : { duration: 0.22, delay: staggerDelay, ease: [0.22, 1, 0.36, 1] }
                            }
                            onClick={() => {
                              if (feedListStale) return;
                              handleSelectJob(job);
                            }}
                            tabIndex={feedListStale ? -1 : 0}
                            onKeyDown={(e) => {
                              if (feedListStale) return;
                              if (e.key === "Enter" && e.target === e.currentTarget) {
                                handleSelectJob(job);
                              }
                            }}
                            className={`group bg-white rounded-[16px] ring-1 ring-[#E2E8F0] p-4 shadow-none transition-[box-shadow,border-color] duration-200 hover:ring-[#93C5FD] focus:ring-2 focus:ring-[#93C5FD] focus:outline-none min-h-fit${feedListStale ? " opacity-60 pointer-events-none select-none cursor-default" : " cursor-pointer"}`}
                          >
                            {/* Owner, 14 Dec: every card is open while the five steps run; after the pricing return
                                only the top row is, and every other card is masked exactly as it is today. Without this
                                the card lane's own demoUnlocked prop is inert and the tour shows masked cards. */}
                            <JobCardContent
                              job={job}
                              index={index}
                              isPro={proFieldsVisible}
                              demoUnlocked={
                                // Owner, 15 Dec: the payload decides which rows may be open, and a masked row keeps
                                // today's masking even while the tour runs - "Verified Employer", no place, no pay.
                                // The clauses below say when a row is shown open; the `comp_masked` test says whether
                                // it may be. Without the last condition the three beyond the demo's window showed
                                // company and title with the pay hidden, which is the half-state he called out.
                                (Boolean(demo && demoPhase && (demoPhase === "tour" || job.id === demoOpenJobId)) ||
                                  // The post-onboarding demo opens the rows the payload left open, and exactly the
                                  // top card once the reader is back from pricing.
                                  postDemo === "tour" ||
                                  // The return state: the server opens exactly one row for an account that finished
                                  // the demo, and that row arrives unmasked (comp_masked false) to a free reader.
                                  (!isPro && job.comp_masked === false)) &&
                                job.comp_masked !== true
                              }
                              // Owner, 19 Dec: a guest's three cards are masked and still carry the demo's number,
                              // because the score is not an identity field. The card takes that on its own prop so the
                              // mask above is untouched: a row the server withheld stays withheld.
                              demoScoreVisible={demoScore !== null && !user}
                              openings={openings.get(job.id)}
                              openingsRows={(openings.get(job.id)?.rows ?? []).map((req) => ({
                                id: req.id,
                                title: req.title ?? null,
                                location: req.location ?? null,
                                applyUrl: (req as { applyUrl?: string | null }).applyUrl ?? null,
                              }))}
                              locationVisible={proFieldsVisible}
                              salaryVisible={proFieldsVisible}
                              planUnknown={demo && demoPhase === "tour" ? false : planUnknown}
                              isSaved={isSaved}
                              matchScore={matchScore}
                              scoreDescription={demoScore !== null ? "Example score: what your match will look like once your resume is in." : undefined}
                              signedIn={Boolean(user)}
                              scoreUnavailable={entitlementUnknown}
                              resumeMissing={resumeNotScorable}
                              isRecent={isRecent}
                              postedRelative={postedRelative}
                              companyPills={companyPills}
                              getTagColorClass={getTagColorClass}
                              formatRelativeTime={arrivalFooterLabel}
                              handleToggleApplied={handleToggleApplied}
                              isApplied={appliedJobIds.includes(job.id)}
                              handleSaveJob={handleSaveJob}
                              handleSelectJob={handleSelectJob}
                              handleLockedAction={handleLockedAction}
                            />
                          </motion.article>
                          </FeedRowBoundary>
                          </React.Fragment>
                        );
                      })}

                      {/* A floor is applied and the page came up short: say so, and offer the one control that lifts it.
                          Rows it brings back carry the existing "Broader match" pill and the sentence that says the
                          reader asked for them, so nothing appears below the floor unannounced. */}
                      {activeTab === "recommended" && belowFloorAvailable && !belowFloor && displayedJobs.length > 0 && (
                        <div className="pt-4 text-center [overflow-anchor:none]" data-testid="jobs-below-floor">
                          <p className="text-xs text-[#475569] pb-2">
                            {floorClaimOverUnlistedRows
                              ? "Some jobs here don't list a salary, so they can't be measured against your floor."
                              : "There are no more jobs at or above your salary floor."}
                          </p>
                          <button
                            type="button"
                            onClick={() => setBelowFloor(true)}
                            className="px-6 py-3 rounded-xl border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[#0F172A] text-xs font-bold transition shadow-none cursor-pointer min-h-[44px]"
                          >
                            Show jobs below my floor
                          </button>
                        </div>
                      )}
                      {/* The same claim, after the widening. "Showing jobs below your salary floor, as you asked" says the
                          rows now on screen are below the floor, and over Unlisted rows it says something the reader can
                          see is not true - in the 19 Dec reproduction the widened set did not change at all, because the
                          unlisted rows were never what the floor was filtering. Gated on the same signal as the line
                          above: any row that prints Unlisted, and neither sentence appears. */}
                      {activeTab === "recommended" && belowFloor && !floorClaimOverUnlistedRows && displayedJobs.length > 0 && (
                        <p className="pt-4 text-center text-xs text-[#475569]" data-testid="jobs-below-floor-on">
                          Showing jobs below your salary floor, as you asked.
                        </p>
                      )}
                      {/* Load More Pagination: strictly scoped to tabs with active server-side pagination.
                          Scrolling auto-loads via the sentinel; the same button is the recovery control for an error or a
                          paused chain, and on desktop it is also the way forward when the chain is simply idle and the
                          feed can still load. A reader whose automatic continuation has stopped - for any reason - is
                          never left at the bottom of the list with nothing to press (owner, 15 Dec, measured live at
                          1280x720: the walk stopped at 205 cards and no control ever rendered). Same component, same
                          label, same styling; it is a safety net, not the cure. */}
                      {/* Owner, 19 Dec 2026: "a line telling them to sign in for more jobs and a score", and main's rule
                          that it belongs under the cards whenever a guest is capped. It lived only inside the tour's last
                          step, so a guest who had taken the tour came back to the capped cards with no way forward on the
                          page itself. Same words and same destination as the tour's note, so the two cannot drift. */}
                      {/* The demo's own tail (owner, 19 Dec): the tour's list keeps going, so the control that asks for
                          the next page belongs under the cards. It is a button as well as a sentinel for the same reason
                          the feed's is - a reader whose automatic continuation stops is never left at the bottom of the
                          list with nothing to press. Nothing here replaces a row that is already drawn. */}
                      {demo && demoPhase === "tour" && demoFeed.status === "ready" && demoFeed.hasMore && !demoFeed.refused && (
                        <div className="pt-4 pb-2 text-center [overflow-anchor:none]" data-testid="demo-corpus-tail" aria-live="polite">
                          <div ref={demoCorpusSentinelRef} aria-hidden="true" data-testid="demo-corpus-sentinel" />
                          {demoFeed.loadingMore ? (
                            <p className="text-xs text-[#475569] py-3" role="status">
                              Loading more jobs...
                            </p>
                          ) : (
                            <button
                              type="button"
                              onClick={() => demoFeed.loadMore()}
                              className="px-6 py-3 rounded-xl border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[#0F172A] text-xs font-bold transition cursor-pointer min-h-[44px]"
                            >
                              Load more jobs
                            </button>
                          )}
                        </div>
                      )}
                      {/* A refusal is not an end (main, 19 Dec, from the live walk): when the server says no, the rows
                          stay, the tail goes, and the reader is told plainly that more needs an account - next to the
                          sign-in line that is already there. No spinner left running, no button that does nothing, and
                          no automatic retry: retrying into a rate limit is a loop. */}
                      {demo && demoPhase === "tour" && demoFeed.refused && (
                        <p className="pt-3 text-center text-xs text-[#475569]" data-testid="demo-corpus-refused">
                          You have reached the end of what the demo shows. Sign in to keep browsing jobs.
                        </p>
                      )}
                      {/* A page the server stopped short of its own read wall (31 Dec 2026). The rows it had are on
                          screen, and the tail above is still live, so this line only stops those rows reading as the
                          end of the list. It says nothing about the corpus. */}
                      {demo && demoPhase === "tour" && demoFeed.cutShort && (
                        <p className="pt-3 text-center text-xs text-[#475569]" data-testid="demo-corpus-cut-short">
                          This part of the demo took too long to load. Scroll down and it picks up where it stopped.
                        </p>
                      )}
                      {demo && !user && (
                        <div className="pt-2 pb-1 text-center" data-testid="demo-guest-signin-line">
                          <button
                            type="button"
                            // The way on from the cap is the funnel's own entry, not /jobs: a guest who signs up
                            // from here must land on the category chooser with the demo behind it (row 157, read
                            // live on d1ff6df167c3 at 07:31 IST - this control was the last one still on /jobs).
                            onClick={() => router.push(demoGuestSignupHref())}
                            className="text-sm font-semibold text-blue-600 hover:text-blue-700 underline underline-offset-2 cursor-pointer"
                          >
                            Sign in for more jobs and your score.
                          </button>
                        </div>
                      )}
                      {showLoadMoreTail && (
                        // overflow-anchor:none: otherwise scroll anchoring keeps this block in view as cards are
                        // inserted above it, the sentinel stays visible and pages chain-load.
                        // The cookie notice is fixed to the bottom of the viewport (z-50) until it is dismissed, and at
                        // 390px it covered this button: measured live, six taps landed on the notice's overlay instead of
                        // the button, and the same taps worked once the notice was dismissed. The notice is not changed
                        // and nothing here waits for consent - the block simply leaves the notice's own measured height
                        // below the button. It is the variable alone, not a base padding plus it, so with no notice the
                        // block keeps exactly the spacing it had before.
                        <div className="pt-4 pb-[var(--cm-cookie-notice-height,0px)] text-center [overflow-anchor:none]" aria-live="polite">
                          <div ref={loadMoreSentinelRef} data-testid="jobs-load-more-sentinel" aria-hidden="true" />
                          {loadMoreError && (
                            <p className="text-xs text-[#B91C1C] pb-2" role="alert">
                              {feedFailureSentence(loadMoreFailureReason, "continuation") ?? "Couldn't load more jobs."}
                            </p>
                          )}
                          {loadingMore && <p className="text-xs text-[#475569] py-3" role="status">Loading Positions...</p>}
                          {(isPhone ? !loadingMore : (loadMoreError || autoLoadPaused || tailWaitExpired || (!loadingMore && !loadingJobs && canLoadMore))) && (
                            <button
                              type="button"
                              onClick={handleLoadMore}
                              disabled={loadingMore}
                              className="px-6 py-3 rounded-xl border border-[#E2E8F0] bg-white hover:bg-[#F8FAFC] text-[#0F172A] text-xs font-bold transition shadow-none cursor-pointer disabled:opacity-60 min-h-[44px]"
                            >
                              {loadMoreError ? "Retry" : "Load More Positions"}
                            </button>
                          )}
                        </div>
                      )}
                      {/* Only claim the end when we know it: with an unknown count a short page is not proof of
                          the end, and "You've reached the end of this list" over a truncated feed is a lie the
                          reader cannot check. */}
                      {activeTab === "recommended" && !belowFloorAvailable && !canLoadMore && totalCount !== null && displayedJobs.length > 0 && (isPhone ? !loadingJobs && !isDegraded : page > 1) && (
                        <p data-testid="jobs-list-end" className="pt-4 text-center text-xs text-[#475569]">
                          {isPhone ? "You've reached the end of this recommended list for your current search and filters." : "You've reached the end of this list."}
                        </p>
                      )}
                    </div>
                  )}
                </div>

                {/* Right Rail Column: about 316px, sticky, hidden on mobile */}
              </div>
              {/* Right panel (xl and up, 1280px+): continuous white surface, listing-only content. It used to start at lg, which
                  squeezed the card text column into about 50px on a 1024px laptop; below xl the feed takes the width.
                  Hidden below lg, so moving it out of the list row cannot change mobile/tablet. */}
              <aside
                aria-label="Listing summary"
                data-testid="jobs-right-panel"
                className="hidden xl:block xl:col-start-2 xl:row-start-1 xl:row-span-2 xl:self-stretch bg-white border-l border-[#E2E8F0] xl:-mr-8 xl:!-mt-4 xl:-mb-12 xl:min-h-[calc(100vh-56px)]"
              >
                <div className="sticky top-14 p-4 space-y-3 max-h-[calc(100vh-56px)] overflow-y-auto">
                  {/* User Profile & Subscription Card (signed-in only) */}
                  {user && (
                    <div className="bg-white rounded-[16px] border border-[#E2E8F0] p-4 space-y-3" data-testid="sidebar-user-card" data-ph-mask="">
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
                        ) : null}
                      </div>
                      <div className="border-b border-[#E2E8F0]" />
                    </div>
                  )}

                  {/* Current filter summary, derived from the live filter state */}
                  <section className="space-y-2" data-testid="current-filter-summary" aria-labelledby="current-filters-title">
                    <div className="flex items-center justify-between">
                      <h3 id="current-filters-title" className="font-bold text-sm text-[#0F172A]">
                        {currentFilterRows.length > 0 || appliedCompanyTypes.length > 0 || appliedIndustries.length > 0
                          ? "Current filters"
                          : "Ranked by your saved preferences"}
                      </h3>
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
                    {/* Owner, 13 Dec: with nothing applied the panel renders nothing. It used to print
                        "No filters applied. Showing all listings in this tab.", which is a claim about the reader's
                        filters - false for a reader whose only filters are saved ones. Rows when there are filters,
                        silence when there are none. */}
                    {currentFilterRows.length === 0 && savedFilterRows.length === 0 && appliedCompanyTypes.length === 0 && appliedIndustries.length === 0 ? null : (
                      <dl className="space-y-1.5 text-xs">
                        {currentFilterRows.map((row) => (
                          <div key={row.label} className="flex items-start justify-between gap-3">
                            <dt className="text-[#475569] shrink-0">{row.label}</dt>
                            <dd className="font-semibold text-[#0F172A] text-right truncate" title={row.value}>
                              {row.value}
                              {row.onRemove && (
                                <button
                                  type="button"
                                  onClick={row.onRemove}
                                  aria-label={`Remove the ${row.label.toLowerCase()} filter`}
                                  className="ml-1.5 text-[#2563EB] hover:underline cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] rounded"
                                >
                                  ×
                                </button>
                              )}
                            </dd>
                          </div>
                        ))}
                        {appliedCompanyTypes.map((companyType) => (
                          <div key={`ct-${companyType}`} className="flex items-start justify-between gap-3">
                            <dt className="text-[#475569] shrink-0">Company type (saved)</dt>
                            <dd className="font-semibold text-[#0F172A] text-right truncate">
                              {COMPANY_CATEGORY_LABELS[companyType]}
                              <button type="button" onClick={() => void handleRemoveCompanyType(companyType)}
                                aria-label={`Remove ${COMPANY_CATEGORY_LABELS[companyType]} from saved company types`}
                                className="ml-1.5 text-[#2563EB] hover:underline cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] rounded">
                                ×
                              </button>
                            </dd>
                          </div>
                        ))}
                        {appliedIndustries.map((industry) => (
                          <div key={`ind-${industry}`} className="flex items-start justify-between gap-3">
                            <dt className="text-[#475569] shrink-0">Industry (saved)</dt>
                            <dd className="font-semibold text-[#0F172A] text-right truncate">
                              {INDUSTRY_LABELS[industry] ?? COMPANY_CATEGORY_LABELS[industry as CompanyCategoryId] ?? industry}
                              <button type="button" onClick={() => void handleRemoveIndustry(industry)}
                                aria-label={`Remove ${INDUSTRY_LABELS[industry]} from saved industries`}
                                className="ml-1.5 text-[#2563EB] hover:underline cursor-pointer focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-[#93C5FD] rounded">
                                ×
                              </button>
                            </dd>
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
                    {/* The summary names only what THIS reader can use. For a Free or demo session the drawer's
                        location, job type and work model controls are locked (filtersLocked below), so the old sentence
                        pointed a reader at three controls they could not touch - in the one place on the page meant to
                        help them narrow a list that is too wide. The two sentences are written out separately rather
                        than one string behind a conditional, so the next person adding a filter edits a sentence a
                        reader can actually see. Which filters are locked is a product decision and is untouched here. */}
                    {isPro && !demo ? (
                      <p>Use All Filters to narrow by location, job type and work model.</p>
                    ) : (
                      <p>Narrow this list by category, the city box or a search term.</p>
                    )}
                    <p>Open a job to read its listed requirements before you apply.</p>
                  </section>
                </div>
              </aside>
            </>
          )}
        </main>
      </div>

      {isDesktop && (
        <>
          <FirstJobsWelcome
            isOpen={welcomeOpen}
            onClose={() => finishWelcome(null)}
            onConfirm={(levels) => finishWelcome(levels)}
            recommendedCount={welcomeRecommendedCount({ isDegraded, totalCount, totalCountScope, loaded: liveJobs.length })}
            initialLevels={selectedLevel}
            savedExperienceLevel={preferences?.experienceLevel}
          />
        </>
      )}

      {/* The demo runs the same five steps at every width (owner, 14 Dec: identical on phone and PC). The first-run
          tour for a signed-in reader stays desktop-only, as it shipped. A demo tour only starts once its rows are on
          screen: the steps anchor on the cards, and a tour that activates against an empty feed skips every step. */}
      {(isDesktop || demo || postDemo === "tour") && (
        <JobsProductTour
          isActive={
            demo
              ? // Owner, 16 Dec 2026: the tour sits after the Sign up / View demo choice. A reader who picks View demo
                // (from the signup card, from /start, or from the landing) and lands in the demo gets the tour; a
                // reader who has not chosen a category yet gets the chooser with no popup over it. The rule is the
                // same for a guest and for a signed-in reader, because the choice - not the session - is what earns
                // the tour. Dismissing it closes it for that reader, as before.
                demoPhase === "tour" && demoFeed.status === "ready" && !demoTourClosed
              : postDemo === "tour"
                // Same rule as the guest demo: the tour only starts once its own ten rows are on screen, so it can
                // never activate against an empty feed and complete into the pricing hand-off.
                ? postDemoFeed.status === "ready"
                : tourActive && !welcomeOpen
          }
          onComplete={demo ? finishDemoTour : postDemo === "tour" ? endPostDemoTour : endTour}
          onExit={demo ? exitDemoTour : postDemo === "tour" ? endPostDemo : endTour}
          // A guest on the demo is never Pro, so the filters step must not promise filters the paywall owns.
          filtersLocked={demo ? true : !isPro}
          // Live, 20 Dec 2026: steps 3 and 4 promised that every card names the company and carries location, salary
          // and level, while 30 of the 33 cards on the guest's own screen read "Verified Employer" with dots. Any
          // reader whose feed is masked hears the masked copy, so the tour describes the screen under it.
          cardsMasked={!isPro}
          // Live, 21 Dec 2026: step 1 promised a score "against your profile" to a reader who has none yet - every
          // card in the demo reads "PREVIEW SCORE", and a reader with no scorable resume has no score at all.
          scoreIsPreview={demo || resumeNotScorable}
          // The demo's last step is the end of the taste, not the end of the tour (owner, 19 Dec): a guest closes it
          // with "OK" and the way on to a full feed is the sign-in line above the button. A reader who already has an
          // account exits to the feed, where "Done" is still the honest word.
          completeLabel={demo && !user ? "OK" : undefined}
          completeNote={
            demo && !user ? (
              <button
                type="button"
                // Owner, 19 Dec 2026: "view job ke baad sign up ke baad catagory choose then view demo me 5 then
                // payment then onboarding". A guest who opens the demo anyway signs up first and is handed back to the
                // funnel's own entry - the category chooser - instead of to /jobs, which skipped both the category and
                // the demo and dropped them straight on the feed.
                onClick={() => router.push(demoGuestSignupHref())}
                // The visible copy is the accessible name; the static audit's tag scanner cannot see through the
                // template literal in onClick, so the name is stated here as well (audit-static-a11y, BUTTON-NO-NAME).
                aria-label="Sign in for more jobs and your score"
                data-testid="demo-tour-signin-note"
                className="font-semibold text-blue-600 hover:text-blue-700 underline underline-offset-2 cursor-pointer"
              >
                Sign in for more jobs and your score.
              </button>
            ) : undefined
          }
        />
      )}
    </div>
    </DemoFunnelProvider>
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

/** Write the address bar without a router transition.
 *
 * Owner, 24 Dec 2026: "URL on the click, not on the response." Every change this page syncs to the URL is a
 * query-string change on the same path, and the page reads `location.search` itself. `router.replace` in the app
 * router is a navigation: the address only changes once the new route's render commits, and on /jobs that commit
 * waits on the feed request - measured live, a category click left `?category=` off the address for the whole 11 s
 * the answer took. A history write is the whole of what this page needs from it: synchronous, no server render, and
 * replaceState still adds no entry, so Back behaves exactly as it did.
 */
function syncAddressBar(nextUrl: string) {
  if (typeof window === "undefined") return;
  const current = `${window.location.pathname}${window.location.search}`;
  if (nextUrl === current) return;
  window.history.replaceState(window.history.state, "", nextUrl);
}

export default function JobsPage() {
  return (
    <Suspense fallback={<JobsPageFallback />}>
      <JobsPageInner />
    </Suspense>
  );
}
