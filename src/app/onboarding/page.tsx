"use client";

import React, { useState, useEffect, useRef, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { getOwnedPlan } from "@/lib/billing/ownedPlan";
import { createClient } from "@/lib/supabase/client";
import { commitParsedResumeFacts } from "@/lib/onboarding/commitResumeFacts";
import { checkAccountOnboardingCompleted, markAccountOnboardingCompleted } from "@/lib/auth/onboarding";
import {
  getValidReturnUrl,
  getAuthUser,
  getUserPreferences,
  saveUserPreferences,
  signOutUser,
} from "@/lib/auth/session";
import { UserPreferences } from "@/lib/auth/types";
import { hasAnalyticsConsent, trackFunnelEvent } from "@/lib/analytics/funnel";
import { markOnboardingStartPending, watchOnboardingStartConsent } from "@/lib/analytics/onboardingStartFlush";
import { phCapture } from "@/lib/analytics/posthog";
import { cardApplyArrival } from "@/lib/jobs/cardApplyArrival";
import { Loader2, AlertCircle } from "lucide-react";
import { toast } from "react-toastify";
import { hardNavigate } from "@/lib/navigation/hardNavigate";
import { markOnboardingReplaced, replacedByFeed } from "@/lib/auth/onboardingReplaced";
import OnboardingStep1 from "@/components/onboarding/OnboardingStep1";
import AppLoadScreen from "@/components/auth/AppLoadScreen";
import OnboardingStep2, { ResumeParseSummary } from "@/components/onboarding/OnboardingStep2";
import { setFirstJobsMarker } from "@/components/onboarding/onboardingMarkers";
import { isOnboardingActive, isOnboardingStep2EnabledClient } from "@/config/onboarding";
import { normalizeUserCountries } from "@/lib/countries";
import { parseWorkAuth, serializeWorkAuth } from "@/lib/onboarding/workAuth";
import { fetchOnboardingResumePresence } from "@/lib/resume/presence";
import { decideStoredResumeStep } from "@/lib/resume/presenceRules";
import { getCandidateProfile } from "@/lib/resume/storage";
import { DEMO_CATEGORY_COOKIE, readCookieValue, writeDemoCategoryCookie } from "@/lib/demo/demoCategoryCookie";
import { categoryForRoles } from "@/lib/demo/categoryFromRole";

/**
 * How long Finish waits for the preferences save before it stops waiting. The answers are usually already saved by the
 * early save that starts when step 2 opens, so this bound only ever fires on a request that is genuinely stuck - and
 * a reader must not sit on a disabled button because of one (live walk, 18 Dec 2026: "Saving your preferences" with no
 * navigation, no error and no way forward for 45s).
 */
const FINISH_SAVE_BOUND_MS = 8000;

/** How long the account check may take before the reader gets a way on. The value /start uses, for the same reads. */
const CHECK_DEADLINE_MS = 15000;

/** Set when this tab went to the sign-in page from here. If it comes back with no session, a second trip is a loop. */
const SIGN_IN_SENT_KEY = "cm_onb_signin_sent";

/** Resolves with `work`, or rejects with `message` once `ms` has passed. The timer is cleared in the same scope. */
async function awaitWithBound<T>(work: Promise<T>, ms: number, message: string): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<T>((_, reject) => {
        timer = setTimeout(() => reject(new Error(message)), ms);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

function OnboardingPageInner() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const rawNext = searchParams.get("returnTo") || searchParams.get("return_to") || searchParams.get("next");
  const validatedNext = getValidReturnUrl(rawNext, "/jobs");
  // Normalize removed routes to /jobs
  const next =
    validatedNext === "/dashboard" ||
    validatedNext === "/resume" ||
    validatedNext.startsWith("/dashboard/") ||
    validatedNext.startsWith("/resume/")
      ? "/jobs"
      : validatedNext;

  const mode = searchParams.get("mode") || searchParams.get("edit");
  const isEditMode = mode === "edit" || mode === "true";
  const requestedPaidSetup = !isEditMode && searchParams.get("paidSetup") === "1";
  const [verifiedPaidUser, setVerifiedPaidUser] = useState<string | null>(null);
  const paymentFollowsSetup = !isEditMode && /^\/pricing(?:[?#]|$)/.test(next);
  // Owner, 12 Dec 2026: "Resume ko mandatory kardo". The resume is required for every onboarding arrival now, not
  // only the demo funnel's paid path that first asked for it: the feed and the match score are built from it, so an
  // account without one has nothing to be shown. Edit mode stays exempt - a reader editing saved preferences is not
  // onboarding, and must not be made to upload a resume again to change a job type.
  //
  // The step-2 flag is the other exemption, and it is not a loophole: with that flag off this screen renders no upload
  // control at all, so a requirement here would be a step nobody can satisfy. The server gate is what stops that
  // deploy's readers at /jobs, and the flag is on in production (a live Free account completed onboarding with a
  // resume on 20 Dec).
  const resumeRequired = !isEditMode && isOnboardingStep2EnabledClient();

  const resumeArrival = searchParams.get("step") === "2";
  const [currentStep, setCurrentStep] = useState<1 | 2>(resumeArrival ? 2 : 1);
  const [userId, setUserId] = useState<string | undefined>(undefined);
  const paidSetup = requestedPaidSetup && verifiedPaidUser === userId;
  const [authToken, setAuthToken] = useState<string | undefined>(undefined);
  const [checkingAuth, setCheckingAuth] = useState(true);
  // The check threw, ran out of time, or came back from sign-in with no session. The reader gets a screen with buttons.
  const [checkFailed, setCheckFailed] = useState(false);
  const signInHref = `/login?returnTo=${encodeURIComponent(rawNext ? `/onboarding?next=${encodeURIComponent(rawNext)}` : "/onboarding")}`;
  const [isSaving, setIsSaving] = useState(false);
  const [processingError, setProcessingError] = useState<string | null>(null);

  /**
   * Warm the route the reader lands on, while they are still on onboarding (latency pass, 15 Dec).
   *
   * Measured on live, build 8742241b1c9c, from the Finish click on a brand-new account: the /jobs route spent ~1.8s
   * fetching its RSC payload and then ~6.6s loading its page chunk bundle before it could commit, out of ~11.6s to
   * commit in total - the single largest term in the ~25s from Finish to the demo's first tour step. This effect fires
   * on mount of step 1, not when step 2 opens, so that download happens in the reader's own time on the onboarding
   * screen instead of after the Finish click. It is the same router.prefetch the app already uses for ordinary links;
   * no page, layout, card state or funnel rule changes.
   */
  useEffect(() => {
    try {
      router.prefetch(next);
    } catch {}
  }, [router, next]);

  // Form state - strictly NO invented defaults
  const [roles, setRoles] = useState<string[]>([]);
  const [employmentTypes, setEmploymentTypes] = useState<string[]>([]);
  const [country, setCountry] = useState<string>("");
  const [countryCode, setCountryCode] = useState<string>("");
  const [workAuth, setWorkAuth] = useState<string>("");
  const [openToRemote, setOpenToRemote] = useState<boolean>(true);
  const [remoteTouched, setRemoteTouched] = useState(false);
  const [existingPrefs, setExistingPrefs] = useState<UserPreferences | null>(null);

  // Preserve saved Step 2 state across Back navigation
  const [savedResumeName, setSavedResumeName] = useState<string | null>(null);
  const [savedLinkedinUrl, setSavedLinkedinUrl] = useState<string | null>(null);
  const [linkedinDraft, setLinkedinDraft] = useState<string | null>(null);
  const [savedResumeFile, setSavedResumeFile] = useState<File | null>(null);
  const [savedResumeParse, setSavedResumeParse] = useState<ResumeParseSummary | null>(null);

  // Funnel tracking: onboarding started on mount. Editing saved preferences is not onboarding,
  // so edit mode emits no funnel events (keeps the signup -> onboarding funnel honest).
  useEffect(() => {
    if (isEditMode) return;
    // Without consent nothing is sent - phCapture drops rather than queues, so the arrival is held in memory and
    // flushed when the banner is answered, carrying the time the reader actually arrived.
    if (!hasAnalyticsConsent()) {
      markOnboardingStartPending("/onboarding");
      return;
    }
    trackFunnelEvent("onboarding_started", { path: "/onboarding" });
    // A reader sent here from a blocked card Apply is reported as that (main, 28 Dec 2026): setup now comes before
    // payment, so this page is where a card tap can end up, and only the arrival knows it.
    const arrival = typeof window === "undefined" ? null : cardApplyArrival(window.location.search);
    phCapture("onboarding_started", arrival ? { from: arrival.from, jobId: arrival.jobId } : undefined);
  }, [isEditMode]);

  // The banner's answer, for as long as this page is mounted. It drops the held arrival on unmount so a later
  // visit cannot inherit it.
  useEffect(() => watchOnboardingStartConsent(), []);

  // Which step the reader actually reached (18 Dec). onboarding_started and onboarding_completed bound the whole flow,
  // and between them the drop could only be read from button clicks - 123 people started it and 81 finished, with no way
  // to say whether the loss was at the first screen or the second. One event per step, once per arrival at it.
  useEffect(() => {
    if (isEditMode) return;
    phCapture("onboarding_step_viewed", { step: currentStep, path: "/onboarding" });
  }, [currentStep, isEditMode]);

  // Auth gate & existing preferences check
  useEffect(() => {
    let isMounted = true;
    // A read that never answers does not throw, so only a timer can end the load screen for it.
    const deadline = setTimeout(() => setCheckFailed(true), CHECK_DEADLINE_MS);
    let refused = false;
    // A new document, not a route change. When the server still accepts the session it sends /login back to this
    // address, and a route change to the page that is already open does nothing: the load screen stayed for ever.
    const goToSignIn = () => {
      if (window.sessionStorage.getItem(SIGN_IN_SENT_KEY)) {
        setCheckFailed(true);
        return;
      }
      window.sessionStorage.setItem(SIGN_IN_SENT_KEY, "1");
      hardNavigate(signInHref);
    };
    getAuthUser().then(async (user) => {
      if (!isMounted) return;
      if (!user) {
        goToSignIn();
        return;
      }

      setUserId(user.id);

      try {
        const supabase = createClient();
        const { data: { session } } = await supabase.auth.getSession();
        if (session?.access_token) {
          setAuthToken(session.access_token);
          // Row 417: the user above can come from this device alone, so a session that the server had ended opened the
          // questions and Finish refused them. The token is passed in, so this takes no lock and holds no read below;
          // a slow or failed answer changes nothing, only a refusal does.
          void (async () => {
            const { error } = await supabase.auth.getUser(session.access_token);
            if (!isMounted || !(error?.status === 401 || error?.status === 403 || error?.name === "AuthSessionMissingError")) return;
            refused = true;
            goToSignIn();
          })().catch(() => {});
        }

        // The URL requests a check. Only a plan owned by the authenticated
        // session can change how the form saves or skip the ordinary redirect.
        const verified = requestedPaidSetup && !!session?.access_token &&
          session.user?.id === user.id &&
          (await getOwnedPlan(session.access_token)).status === "owned";
        if (!isMounted || refused) return;
        setVerifiedPaidUser(verified ? user.id : null);

        const isCompleted = await checkAccountOnboardingCompleted(supabase, user.id, { readTombstones: false });
        // Both resume stores, read for EVERY account and not only a completed one (row 405, 26 Dec 2026). They used to
        // be read inside the completed branch below, so an account that owns a parsed, confirmed resume but does not read
        // as completed was asked to upload the resume it already had. The prefill was gated on a verdict about a
        // different question (should this reader be bounced to /jobs), and a reader in the broken shape is exactly the one
        // who has to stay. The two doors are read because either one can hold the resume the scorer uses.
        const [resumeCandidate, resumePresence] = await Promise.all([
          getCandidateProfile(user.id).catch(() => null),
          fetchOnboardingResumePresence(user.id).catch(() => null),
        ]);
        if (refused) return;
        // Whether to bounce and whether to open on the stored file are one decision, exported so it can be tested
        // without mounting this page (row 405; see decideStoredResumeStep).
        const storedResume = decideStoredResumeStep({
          isCompleted,
          isEditMode: Boolean(isEditMode),
          onboardingActive: isOnboardingActive(),
          candidateConfirmed: Boolean(resumeCandidate?.confirmedAt),
          presence: resumePresence,
        });
        if (!verified && storedResume.bounceToFeed) {
          if (isCompleted && replacedByFeed(next)) markOnboardingReplaced();
          router.replace(next);
          return;
        }
        // The reader has a file on record, so the step opens on it instead of asking for a second upload: the filename is
        // the stored object's own name, and the parse state is what the stored row says. This runs for every reader who
        // reaches the step, completed or not - that is the whole of row 405.
        if (storedResume.prefill) {
          setSavedResumeName(storedResume.prefill.name);
          setSavedResumeParse(storedResume.prefill.parse);
        }

        // The session reader can fall back to browser storage. Require an explicit role
        // choice on paid step 1, while retaining saved roles on a resume-only return.
        const prefs = await getUserPreferences(user.id);
        if (prefs) {
          setExistingPrefs(prefs);

          if ((!verified || resumeArrival) && Array.isArray(prefs.roles) && prefs.roles.length > 0) {
            setRoles(prefs.roles);
          }
          if (Array.isArray(prefs.employmentTypes) && prefs.employmentTypes.length > 0) {
            setEmploymentTypes(prefs.employmentTypes);
          }
          if (prefs.country) {
            setCountry(prefs.country);
            if (prefs.countryCode) setCountryCode(prefs.countryCode);
          } else if (Array.isArray(prefs.locations) && prefs.locations.length > 0) {
            const normalized = normalizeUserCountries(prefs.locations);
            if (normalized.names.length > 0) {
              setCountry(normalized.names[0]);
              if (normalized.codes.length > 0) {
                setCountryCode(normalized.codes[0]);
              }
            }
          }
          // Only prefill a work authorization that parses to a valid selection set
          // (legacy seeded "Authorized" is not one of the options and stays blank).
          const savedWorkAuth = parseWorkAuth(prefs.workAuth);
          if (savedWorkAuth && savedWorkAuth.length > 0) {
            setWorkAuth(serializeWorkAuth(savedWorkAuth));
          }
          if (prefs.remotePreference) {
            setOpenToRemote(prefs.remotePreference !== "onsite");
          }
        }
      } catch (err) {
        console.warn("Could not load initial onboarding preferences:", err);
      } finally {
        if (isMounted && !refused) {
          window.sessionStorage.removeItem(SIGN_IN_SENT_KEY);
          setCheckingAuth(false);
        }
      }
    }).catch((err) => {
      console.warn("Could not check the account on onboarding:", err);
      if (isMounted) setCheckFailed(true);
    });

    return () => {
      isMounted = false;
      clearTimeout(deadline);
    };
  }, [router, signInHref, next, isEditMode, requestedPaidSetup, resumeArrival]);

  // Logout handler
  const handleLogout = async () => {
    try {
      await signOutUser();
    } catch {}
    router.push("/login");
  };

  // Role toggles
  const handleToggleRole = (role: string) => {
    setRoles((prev) =>
      prev.includes(role) ? prev.filter((r) => r !== role) : [...prev, role]
    );
  };

  const handleRemoveRole = (role: string) => {
    setRoles((prev) => prev.filter((r) => r !== role));
  };

  // Employment type toggle
  const handleToggleEmploymentType = (type: string) => {
    setEmploymentTypes((prev) => {
      if (prev.includes(type)) {
        return prev.filter((t) => t !== type);
      }
      return [...prev, type];
    });
  };

  // Country selection handler
  const handleSelectCountry = (c: { code: string; name: string }) => {
    setCountry(c.name);
    setCountryCode(c.code);
  };

  // The preference save is the only thing /jobs waits for: its feed is built from these rows, so the save has to
  // land before the page renders, or the reader gets a list for the wrong profile. It used to be fired on the Finish
  // click, which put its whole round trip between the click and the navigation - 2.08s on the 15 Dec measurement at
  // 390 wide, with the reader watching a dead button. It now starts as soon as the step has everything it needs, and
  // Finish reuses the same promise, so an ordinary finish navigates with nothing in between.
  const prefSaveRef = useRef<{ signature: string; promise: Promise<void> } | null>(null);

  const buildPreferencePayload = () => {
    // Keep the saved any/hybrid/remote/onsite value unless the user actually flipped the toggle.
    const finalRemotePref: UserPreferences["remotePreference"] =
      !remoteTouched && existingPrefs?.remotePreference
        ? existingPrefs.remotePreference
        : openToRemote
          ? "remote"
          : "onsite";
    return { roles, employmentTypes, country, countryCode, workAuth, remotePreference: finalRemotePref };
  };

  const savePreferencesOnce = (): Promise<void> => {
    const payload = buildPreferencePayload();
    // On the way to payment this request is also the completion marker (see paymentFollowsSetup above), so the flag
    // travels in the body and in the memo signature: the two kinds of save are never confused for one another.
    const body = { ...payload, complete: paymentFollowsSetup || paidSetup };
    const signature = JSON.stringify(body);
    if (prefSaveRef.current?.signature === signature) return prefSaveRef.current.promise;

    const promise = (async () => {
      // Validated preferences returned by /api/onboarding (exactly what the DB now holds).
      let serverPreferences: UserPreferences | null = null;

      // Try server-validated endpoint first if token is available
      if (authToken) {
        let res: Response | null = null;
        try {
          res = await fetch("/api/onboarding", {
            method: "POST",
            headers: {
              "Content-Type": "application/json",
              Authorization: `Bearer ${authToken}`,
            },
            // Before payment, the Finish request must confirm the server committed setup.
            body: JSON.stringify(body),
          });
        } catch {
          // Network failure only: fall back to client session persistence below
        }
        if (res && !res.ok) {
          // The server rejected or failed the save: never bypass its validation with a client write.
          const data = await res.json().catch(() => ({}));
          throw new Error(data?.error || "Failed to save preferences");
        }
        if (res?.ok) {
          const data = await res.json().catch(() => null);
          if (!data?.preferences || typeof data.preferences !== "object") {
            throw new Error("Failed to save preferences");
          }
          serverPreferences = data.preferences as UserPreferences;
        }
      }

      if ((paymentFollowsSetup || paidSetup) && !serverPreferences?.onboardingCompleted) {
        throw new Error("We couldn't confirm your preferences were saved. Your answers are kept - try again.");
      }

      if (serverPreferences) {
        // Cache the server's validated copy, not a local rebuild, so cache and DB agree.
        localStorage.setItem("careermonke_preferences", JSON.stringify(serverPreferences));
        window.dispatchEvent(new Event("careermonke_preferences_updated"));
      } else {
        // Fallback (network failure only): client-side session save. saveUserPreferences
        // writes the local cache itself, and only after the DB accepted the row.
        const existingLocations: string[] = Array.isArray(existingPrefs?.locations)
          ? existingPrefs.locations
          : [];
        const mergedLocations = Array.from(new Set([country, ...existingLocations])).filter(Boolean);

        const userPrefs: UserPreferences = {
          ...(existingPrefs || {}),
          roles,
          categories: existingPrefs?.categories || [],
          experienceLevel: existingPrefs?.experienceLevel || undefined,
          employmentTypes,
          locations: mergedLocations,
          country,
          countryCode: countryCode || undefined,
          workAuth,
          remotePreference: payload.remotePreference,
          salaryCurrency: existingPrefs?.salaryCurrency || undefined,
          // Keep the stored digest choice; never opt anyone in (digest UI and sending stay off).
          dailyDigestOptIn: existingPrefs?.dailyDigestOptIn ?? false,
          // Never opt the account in from a save, and never from this fallback in particular: it runs on the early
          // save as well as on Finish, and completion is the reader's act. Finish writes the marker itself.
          onboardingCompleted: existingPrefs?.onboardingCompleted ?? false,
          updatedAt: new Date().toISOString(),
        };

        await saveUserPreferences(userPrefs, userId as string);
        // No completion marker here. This branch is taken by the early save whenever the network fails or there is
        // no token yet, so writing it here marked a reader onboarded who abandoned step 2 without pressing Finish -
        // the exact defect the early save was reworked to remove. Finish's own marker call covers the offline case.
      }
    })();

    prefSaveRef.current = { signature, promise };
    // A background save that fails is not an unhandled rejection: Finish awaits this same promise and reports it.
    // Dropping the memo on failure also keeps the retry honest - the next attempt really fires a request.
    promise.catch(() => {
      if (prefSaveRef.current?.promise === promise) prefSaveRef.current = null;
    });
    return promise;
  };

  // Start the save as soon as step 2 has what it needs: the step-1 answers, and - when this funnel requires one - a
  // resume on file, because the server marks onboarding complete on this call and a reader who abandons step 2
  // without a resume must not be marked done. Changing an answer starts a fresh save.
  useEffect(() => {
    if (currentStep !== 2 || !userId || paymentFollowsSetup || paidSetup) return;
    if (resumeRequired && !savedResumeName && !savedResumeFile && !savedResumeParse) return;
    savePreferencesOnce().catch(() => {});
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [currentStep, userId, resumeRequired, savedResumeName, savedResumeFile, savedResumeParse, roles, employmentTypes, country, countryCode, workAuth, openToRemote, remoteTouched, paymentFollowsSetup, paidSetup]);

  // Finish: reuse the save that is already in flight or settled, then navigate with nothing in between.
  const handleFinishOnboarding = async () => {
    if (!userId || isSaving) return;
    // The resume is mandatory for every new account now (owner, 12 Dec), and a file we could not read is not a
    // resume: it yields no fields, so the feed would have nothing to score. The second sentence is the honest one -
    // the reader is told the file was not read, not left to assume it was.
    const hasResumeFile = Boolean(savedResumeName || savedResumeFile || savedResumeParse);
    const resumeUnreadable = savedResumeParse?.status === "failed";
    if (resumeRequired && (!hasResumeFile || resumeUnreadable)) {
      setProcessingError(
        resumeUnreadable
          ? "We couldn't read your resume, so it can't build your matches yet. Upload a PDF or DOCX we can read - if it came from another app, re-export it first."
          : "Add your resume to finish - your match scores and job feed are built from it."
      );
      return;
    }
    setIsSaving(true);
    setProcessingError(null);

    try {
      // Paid step 1 already committed the answers. A resume-only return must never
      // write cached preferences or mark a partial account complete.
      if (!paidSetup) {
        await awaitWithBound(
          savePreferencesOnce(),
          FINISH_SAVE_BOUND_MS,
          "We couldn't confirm your preferences were saved. Your answers are kept - try again."
        );
      }

      // Door two (20 Dec): a resume replaced on this step is written to onboarding_resume_profiles and nowhere else, so
      // /profile kept serving the PREVIOUS resume's skills after the reader had replaced the file. Finish is the commit
      // point - the reader has just seen these facts - so the confirmed facts are brought up to date here, and only
      // when the parse is strictly newer than the row (the three limits live in syncParsedResumeFactsAtCommit,
      // which the server runs: the browser may not write that table).
      // Bounded like the save above and never fatal: a failure is logged and the reader still moves on.
      try {
        const synced = await awaitWithBound(
          commitParsedResumeFacts(),
          FINISH_SAVE_BOUND_MS,
          "resume facts sync timed out"
        );
        if (!synced) {
          console.warn("[onboarding] parsed resume facts not synced at commit");
          phCapture("onboarding_facts_sync_failed");
        }
      } catch (err) {
        console.error("[onboarding] parsed resume facts sync failed at commit", err);
        phCapture("onboarding_facts_sync_failed");
      }

      // The click is what marks the account onboarded: the early save deliberately left that alone, because the
      // demo and the "already onboarded" redirect both hang off onboarding_completed_at. A failure here is not
      // worth stranding the reader on a dead button - the answers are already saved, so it navigates either way -
      // but it is the worst outcome quietly: no demo, and a product that does not think they finished. Leave a
      // trace the next person can grep for.
      // ...and it is deliberately NOT awaited: the answers are already saved above, so the reader moves on now
      // and the marker write finishes behind them. Awaiting it here is what once left a finished reader watching
      // a dead button for 25s when the write was slow. A failure still surfaces exactly as before - a log line
      // and a PostHog event - it just no longer holds the page.
      // The payment handoff already committed the marker through the awaited server request, so it is only the
      // ordinary path that still writes it here.
      if (!paymentFollowsSetup && !paidSetup) {
        void markAccountOnboardingCompleted(createClient(), userId).catch((err) => {
          console.error("[onboarding] completion marker failed after Finish", err);
          phCapture("onboarding_completion_marker_failed");
        });
      }

      // First-run only: publish account-scoped first-Jobs marker on successful accepted save!
      if (!isEditMode) {
        setFirstJobsMarker(userId);
        trackFunnelEvent("onboarding_completed", { path: "/onboarding" });
        phCapture("onboarding_completed");
      }

      toast.success(
        isEditMode
          ? "Preferences updated! Showing recommended jobs for your profile."
          : "Preferences saved! Showing recommended jobs for your profile."
      );

      // Row 406 (26 Dec 2026): the feed's category has one durable home, `cm_demo_category`, and one writer, the demo's
      // category step - which this funnel never reaches. Sign-in goes to /pricing, then /onboarding, then /jobs, and by
      // then the account is completed, so the gate that sends an unpaid, not-onboarded reader to the category step never
      // fires. The reader landed on Category All with no parameter and nothing saying a choice was lost. So the handoff
      // records one: the category their own step-1 role implies, or the product's stated default when it implies none.
      // Only when the cookie is absent, so a reader who picked on the step keeps that pick. At Finish and not on arrival:
      // a new account has no role until step 1 is answered, so an earlier write is always the default.
      if (!readCookieValue(document.cookie, DEMO_CATEGORY_COOKIE)) {
        // SPEC 20 (29 Dec): the role-derived category is a real inference and is still recorded, but when the roles
        // imply nothing the handoff records that the step was answered rather than storing the product default as if
        // the reader had chosen it.
        writeDemoCategoryCookie(categoryForRoles(roles) ?? "", userId ?? null);
      }

      /* Straight to the feed, by replacing the document rather than by a client-side route change. A soft navigation
         only commits once the destination's RSC payload arrives; on a stalled network it does not fail and does not
         time out, it leaves the reader here with the button already disabled - measured live 18 Dec 2026 on a
         finished account: 45 seconds on "Saving your preferences", no navigation, no error, no way forward, while the
         saved answers were already on the account. This is the same mechanism that held /start on "Checking where you
         left off", and it takes the same fix. */
      hardNavigate(next);
    } catch (err: any) {
      setProcessingError(err?.message || "Failed to save your preferences. Please try again.");
      toast.error(err?.message || "Failed to save preferences.");
      setIsSaving(false);
    }
  };

  if (checkingAuth && checkFailed) {
    return (
      <div className="min-h-screen bg-[#F8FAFC] flex items-center justify-center px-4">
        <div role="alert" className="w-full max-w-sm rounded-3xl bg-white p-6 shadow-sm space-y-4 text-center">
          <h1 className="text-lg font-bold text-zinc-900">We couldn&apos;t check your account</h1>
          <p className="text-sm leading-relaxed text-zinc-600">
            Your session may have ended, or the connection is slow. Sign in again, or try this page again.
          </p>
          <div className="flex flex-col gap-2 pt-1">
            <button
              type="button"
              onClick={() => hardNavigate(signInHref)}
              className="min-h-[44px] px-5 rounded-full text-sm font-bold text-[#0F172A] bg-[#0082FF] hover:bg-[#0039F5] hover:text-white transition"
            >
              Sign in again
            </button>
            <button
              type="button"
              onClick={() => window.location.reload()}
              className="min-h-[44px] px-5 rounded-full text-sm font-semibold text-zinc-600 hover:text-zinc-900 transition"
            >
              Try again
            </button>
          </div>
        </div>
      </div>
    );
  }

  if (checkingAuth) {
    // Same load screen as the sign-in hand-off, so the chain reads as one app (owner, 14 Dec: "After signin - load
    // screen").
    return (
      <AppLoadScreen
        label="Loading your account…"
        detail="Checking your saved preferences so we open the right step."
        testId="onboarding-load-screen"
      />
    );
  }

  return (
    <main
      // While the cookie notice is up, the phone steps' fixed bars sit on it; this padding keeps the page end reachable.
      className="min-h-screen bg-zinc-50/60 dark:bg-zinc-950 text-zinc-900 dark:text-zinc-100 flex flex-col justify-between pb-[var(--cm-cookie-notice-height,0px)] lg:pb-0"
      // Session replay: these steps carry the reader's own resume and profile text, so the page content is masked.
      data-ph-mask=""
    >
      <div>
        {/* Error alert banner if submission fails */}
        {processingError && (
          <div className="max-w-lg md:max-w-2xl lg:max-w-4xl mx-auto w-full px-4 md:px-8 pt-4">
            <div
              role="alert"
              className="p-3.5 rounded-2xl bg-red-50 dark:bg-red-950/40 border border-red-200 dark:border-red-800 text-sm text-red-700 dark:text-red-300 flex items-center gap-2.5 shadow-sm"
            >
              <AlertCircle className="w-4 h-4 flex-shrink-0" />
              <span>{processingError}</span>
            </div>
          </div>
        )}

        {isSaving && (
          <p role="status" aria-live="polite" className="sr-only">
            Saving your preferences
          </p>
        )}

        {currentStep === 1 ? (
          <OnboardingStep1
            roles={roles}
            onToggleRole={handleToggleRole}
            onRemoveRole={handleRemoveRole}
            employmentTypes={employmentTypes}
            onToggleEmploymentType={handleToggleEmploymentType}
            country={country}
            onSelectCountry={handleSelectCountry}
            openToRemote={openToRemote}
            onToggleOpenToRemote={() => {
              setRemoteTouched(true);
              setOpenToRemote(!openToRemote);
            }}
            workAuth={workAuth}
            onSelectWorkAuth={setWorkAuth}
            isEditMode={isEditMode}
            onLogout={handleLogout}
            onNext={async () => {
              // The step answers its own press: OnboardingStep1 refuses an incomplete form and names the row that is
              // missing (step1MissingRequirement.test.tsx). A second guard here duplicated that refusal without its
              // message, so a page-level caller that bypassed the component was blocked in silence. One guard, and it
              // is the one the reader can see.
              setProcessingError(null);
              if (paidSetup) {
                setIsSaving(true);
                try {
                  await awaitWithBound(savePreferencesOnce(), FINISH_SAVE_BOUND_MS, "Preference save timed out");
                } catch {
                  setProcessingError("Couldn't save your preferences. Please try again.");
                  return;
                } finally {
                  setIsSaving(false);
                }
              }
              setCurrentStep(2);
            }}
          />
        ) : (
          <OnboardingStep2
            onBack={() => {
              setProcessingError(null);
              setCurrentStep(1);
            }}
            onFinish={handleFinishOnboarding}
            isSaving={isSaving}
            authToken={authToken}
            onLogout={handleLogout}
            initialResumeName={savedResumeName}
            initialResumeParse={savedResumeParse}
            onResumeSaved={(name, parse) => {
              setSavedResumeName(name);
              setSavedResumeParse(parse);
            }}
            initialLinkedinUrl={savedLinkedinUrl}
            onLinkedinSaved={setSavedLinkedinUrl}
            linkedinDraft={linkedinDraft}
            onLinkedinDraftChange={setLinkedinDraft}
            initialResumeFile={savedResumeFile}
            onResumeFileSaved={setSavedResumeFile}
          />
        )}
      </div>

      {/* Corporate copyright footer */}
      <footer className="py-4 text-center text-xs text-zinc-400 dark:text-zinc-500 border-t border-zinc-100 dark:border-zinc-800/40">
        © 2026 Olive Ridley Media Private Limited. All rights reserved.
      </footer>
    </main>
  );
}

export default function OnboardingPage() {
  return (
    <Suspense
      fallback={
        <div
          role="status"
          aria-label="Loading onboarding"
          aria-live="polite"
          className="min-h-screen flex items-center justify-center bg-zinc-50 dark:bg-zinc-950 text-zinc-500"
        >
          <Loader2 className="w-8 h-8 animate-spin text-[#0020B0] lg:text-brand-600" aria-hidden="true" />
          <span className="sr-only">Loading onboarding...</span>
        </div>
      }
    >
      <OnboardingPageInner />
    </Suspense>
  );
}
