"use client";

import React, { useState, useEffect, Suspense } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import GuideHeader from "@/components/GuideHeader";
import AppIconRail from "@/components/shell/AppIconRail";
import { useSidebarMode } from "@/lib/sidebar";
import AppTopBar from "@/components/shell/AppTopBar";
import LoggedInAppShell from "@/components/shell/LoggedInAppShell";
import { getAuthUser, getUserPreferences, saveUserPreferences, signOutUser } from "@/lib/auth/session";
import { UserPreferences } from "@/lib/auth/types";
import { categoriesForRoles } from "@/lib/onboarding/roleCategories";
import { workModelsFromLegacy } from "@/lib/preferences/feedConstraints";
import { defaultSalaryCurrency } from "@/lib/preferences/currencyFromCountry";
import { readUserSubscription, cancelAutoRenewSubscription } from "@/lib/billing/subscription";
import { PLAN_PRICING } from "@/config/plans";
import BillingAccessSummary from "@/components/billing/BillingAccessSummary";
import { UserSubscription } from "@/lib/billing/types";
import { getCandidateProfile, deleteCandidateProfile } from "@/lib/resume/storage";
import { getTrackedApplications } from "@/lib/tracker/storage";
import PaymentHistory from "@/components/billing/PaymentHistory";
import { createClient } from "@/lib/supabase/client";
import { awaitWithBound, hardNavigate, TERMINAL_BOUND_MS } from "@/lib/navigation/hardNavigate";
import { setFlashMessage } from "@/lib/ui/flashMessage";
import ConfirmDialog from "@/components/ui/ConfirmDialog";
import { phCapture } from "@/lib/analytics/posthog";
import {
  DELETION_FAILED_MESSAGE,
  interpretDeletionAnswer,
  interpretDeletionError,
} from "@/lib/account/deleteOutcome";
import type { User } from "@supabase/supabase-js";
import {
  Download,
  Trash2,
  CheckCircle2,
  Save,
  Lock,
  ArrowRight,
  AlertCircle
} from "lucide-react";
import { toast } from "react-toastify";
import { WORK_AUTH_OPTIONS } from "@/data/onboardingCategories";
import { isWorkAuthComplete, parseWorkAuth, toggleWorkAuth, type WorkAuthId } from "@/lib/onboarding/workAuth";

// Which method this account last signed in with. app_metadata.providers lists every linked provider,
// so an email account that later linked Google read "Google OAuth" even after a password sign-in; the
// identity with the newest last_sign_in_at is the method that was actually used.
function lastSignInProvider(user: User | null | undefined): string | null {
  if (!user) return null;
  const identities = (user.identities ?? []) as Array<{ provider?: string; last_sign_in_at?: string | null }>;
  const dated = identities
    .filter((identity) => identity.provider)
    .sort((a, b) => (b.last_sign_in_at ?? "").localeCompare(a.last_sign_in_at ?? ""));
  if (dated.length > 0 && dated[0].last_sign_in_at) return dated[0].provider ?? null;
  const provider = (user.app_metadata as { provider?: string } | undefined)?.provider;
  return typeof provider === "string" ? provider : null;
}

// One locale and timezone for every date on this page, so the render matches on server and client.
const formatDate = (value: string | number | Date) =>
  new Date(value).toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric", timeZone: "Asia/Kolkata" });

/**
 * When this account last signed in, or null when the session does not say.
 *
 * The line under the account read "Last sign-in:" and printed the method - "Email & password" - which is not a time.
 * Live, 20 Dec 2026, on both a Free and a Pro account: a label promising a value with nothing after it, which reads as
 * a page that failed to load something. A session without the stamp gets a label that matches what it does show.
 */
function lastSignInDate(user: User | null | undefined): string | null {
  const at = user?.last_sign_in_at;
  if (!at) return null;
  const parsed = new Date(at);
  return Number.isNaN(parsed.getTime()) ? null : formatDate(parsed);
}

function SettingsPageInner() {
  const { isExpanded } = useSidebarMode();
  const router = useRouter();
  const searchParams = useSearchParams();
  const isPendingQuery = searchParams.get("state") === "deletion_pending";
  const initialTab = searchParams.get("tab") || (isPendingQuery ? "privacy" : "preferences");

  const [activeTab, setActiveTab] = useState<"preferences" | "notifications" | "billing" | "privacy">(
    initialTab as any
  );
  const [isDeletionPending, setIsDeletionPending] = useState(isPendingQuery);
  const [user, setUser] = useState<User | null>(null);
  const [loading, setLoading] = useState(true);

  // Preferences form state
  const [roles, setRoles] = useState<string[]>([]);
  const [customRole, setCustomRole] = useState("");
  // The loaded row: a save spreads it so fields this form does not edit (country, eligibility,
  // saved feed constraints) are never erased.
  const [loadedPrefs, setLoadedPrefs] = useState<UserPreferences | null>(null);
  // Whether the saved preferences have actually been read. Until they have, the form is showing defaults it would save
  // over the user's real values, so a save is refused rather than quietly dropped (see handleSavePreferences).
  const [prefsRead, setPrefsRead] = useState<"loading" | "ready" | "error">("loading");
  const [experienceLevel, setExperienceLevel] = useState<UserPreferences["experienceLevel"]>("");
  const [remotePreference, setRemotePreference] = useState<UserPreferences["remotePreference"]>("any");
  const [locations, setLocations] = useState<string[]>([]);
  const [workAuth, setWorkAuth] = useState("");
  const [workAuthError, setWorkAuthError] = useState<string | null>(null);
  const [savingPrefs, setSavingPrefs] = useState(false);
  // Not editable here; loaded so a save writes the onboarding job types back instead of overwriting them.
  const [employmentTypes, setEmploymentTypes] = useState<string[]>([]);
  const [minSalary, setMinSalary] = useState<number | undefined>(undefined);
  const [salaryCurrency, setSalaryCurrency] = useState("USD");
  // Not editable here; loaded only so a preferences save writes the stored choice back unchanged.
  const [dailyDigestOptIn, setDailyDigestOptIn] = useState(false);

  // Billing state
  const [subscription, setSubscription] = useState<UserSubscription | null>(null);
  // Whether the subscription read has answered. "ready" with a null subscription means
  // this account really has none; "error" means nothing is known, so the plan block must
  // stay neutral instead of telling a paying user they are on the Free plan.
  const [subscriptionRead, setSubscriptionRead] = useState<"loading" | "ready" | "error">("loading");
  const [isCancellingAutoRenew, setIsCancellingAutoRenew] = useState(false);

  const loadSubscription = React.useCallback(() => {
    setSubscriptionRead("loading");
    readUserSubscription()
      .then((result) => {
        setSubscription(result.subscription);
        setSubscriptionRead(result.status);
      })
      .catch(() => {
        setSubscriptionRead("error");
      });
  }, []);

  const handleCancelAutoRenew = async () => {
    if (isCancellingAutoRenew) return;
    setIsCancellingAutoRenew(true);
    try {
      const res = await cancelAutoRenewSubscription();
      if (res.success) {
        toast.success("Auto-renewal cancelled. Pro access remains active until the end of your billing cycle.");
        setSubscription((prev) => (prev ? { ...prev, cancelAtPeriodEnd: true } : null));
      } else {
        toast.error(res.error || "Failed to cancel auto-renewal. Please contact support.");
      }
    } catch (err: any) {
      toast.error(err?.message || "Failed to cancel auto-renewal.");
    } finally {
      setIsCancellingAutoRenew(false);
    }
  };

  const loadPreferences = React.useCallback((userId: string) => {
    setPrefsRead("loading");
    return getUserPreferences(userId)
      .then((p) => {
        setLoadedPrefs(p);
        setRoles(p.roles || []);
        setExperienceLevel(p.experienceLevel || "");
        setRemotePreference(p.remotePreference || "any");
        setLocations(p.locations || []);
        setWorkAuth(p.workAuth || "");
        setEmploymentTypes(p.employmentTypes || []);
        setMinSalary(p.minSalary);
        // An explicit choice wins; otherwise the form starts in the currency of the saved country.
        setSalaryCurrency(p.salaryCurrency || defaultSalaryCurrency(p.country, p.countryCode));
        setDailyDigestOptIn(p.dailyDigestOptIn ?? false);
        setPrefsRead("ready");
      })
      .catch(() => {
        // Nothing to fall back to: the form is showing defaults, and saving them would overwrite what the user saved
        // last time. The form says so and offers a retry instead of accepting input it cannot merge.
        setPrefsRead("error");
      });
  }, []);

  useEffect(() => {
    getAuthUser().then((u) => {
      if (!u) {
        router.replace("/login?returnTo=/settings");
        return;
      }
      setUser(u);

      loadPreferences(u.id);

      loadSubscription();

      // Check server account status for interrupted deletion
      createClient().auth.getSession().then((sessionRes: any) => {
        const session = sessionRes?.data?.session;
        if (session?.access_token) {
          fetch("/api/account/status", {
            headers: { Authorization: `Bearer ${session.access_token}` },
          })
            .then((r) => (r.ok ? r.json() : null))
            .then((status) => {
              if (status?.deletionPending) {
                setIsDeletionPending(true);
                setActiveTab("privacy");
              }
            })
            .catch(() => {});
        }
      });

      setLoading(false);
    });
  }, [router, loadSubscription, loadPreferences]);

  const handleSavePreferences = async (e: React.FormEvent) => {
    e.preventDefault();
    if (savingPrefs) return;
    // The gate below returns early when workAuth is still empty, and workAuth is empty exactly while the saved
    // preferences are still being read. A save in that window used to do nothing at all: no request, no toast, no
    // error, and the user believed it worked. Refuse it out loud instead, before any other check can return silently.
    if (prefsRead !== "ready") {
      toast.error(
        prefsRead === "error"
          ? "Your saved preferences could not be loaded, so nothing was saved. Use Retry above, then save again."
          : "Your saved preferences are still loading. Try saving again in a moment."
      );
      return;
    }
    // Same rule as onboarding: one of {1}, {2}, {3}, {2,3}. Never filled in for the user.
    if (!isWorkAuthComplete(workAuth)) {
      setWorkAuthError("Choose your work authorization before saving.");
      return;
    }
    const remoteChanged = remotePreference !== (loadedPrefs?.remotePreference || "any");
    const updated: UserPreferences = {
      ...(loadedPrefs ?? {}),
      roles,
      categories: categoriesForRoles(roles),
      experienceLevel: experienceLevel || undefined,
      // An untouched select keeps a saved multi-select (e.g. Hybrid + Remote) instead of collapsing it.
      workModels: remoteChanged ? workModelsFromLegacy(remotePreference) : loadedPrefs?.workModels,
      employmentTypes,
      locations,
      remotePreference,
      workAuth,
      minSalary,
      salaryCurrency,
      dailyDigestOptIn,
      onboardingCompleted: true,
      updatedAt: new Date().toISOString(),
    };
    setSavingPrefs(true);
    try {
      await saveUserPreferences(updated, user?.id);
      setLoadedPrefs(updated);
      toast.success("Job target preferences saved successfully.");
    } catch {
      // The form keeps the edited values so the user can retry.
      toast.error("Could not save your preferences. Your changes are still here, please try again.");
    } finally {
      setSavingPrefs(false);
    }
  };

  const handleAddRole = (e: React.FormEvent) => {
    e.preventDefault();
    if (customRole.trim() && !roles.includes(customRole.trim())) {
      setRoles([...roles, customRole.trim()]);
      setCustomRole("");
    }
  };

  const handleExportData = async () => {
    const prefs = await getUserPreferences(user?.id);
    const resume = await getCandidateProfile();
    const apps = await getTrackedApplications();

    const exportBundle = {
      user: {
        id: user?.id,
        email: user?.email,
      },
      preferences: prefs,
      candidateProfile: resume,
      trackedApplications: apps,
      exportedAt: new Date().toISOString(),
    };

    const blob = new Blob([JSON.stringify(exportBundle, null, 2)], { type: "application/json" });
    const url = URL.createObjectURL(blob);
    const a = document.createElement("a");
    a.href = url;
    a.download = `careermonke_data_export_${new Date().toISOString().slice(0, 10)}.json`;
    a.click();
    URL.revokeObjectURL(url);
    toast.success("Exported your complete account data as JSON.");
  };

  const [confirmingDestructive, setConfirmingDestructive] = useState<"resume" | "account" | null>(null);

  const askDeleteResume = () => {
    phCapture("destructive_action_pressed", { action: "resume_delete", surface: "settings" });
    setConfirmingDestructive("resume");
  };

  const askDeleteAccount = () => {
    phCapture("destructive_action_pressed", { action: "account_delete", surface: "settings" });
    setConfirmingDestructive("account");
  };

  /* Row 249: the confirmation is in the page, not in window.confirm. A native dialog is invisible to session
     replay, blocks the main thread while it is up, and is answered false without asking once a browser suppresses
     dialogs - so the control could look dead and the press left no trace. Same words, same single step. */
  const handleDeleteResume = async () => {
    // Say only what happened: the delete reports its own failures now instead of swallowing them.
    try {
      await deleteCandidateProfile();
    } catch (err: any) {
      toast.error(err?.message || "Your resume could not be deleted. Please try again.");
      return;
    }
    toast.info("Resume deleted.");
  };

  const handleDeleteAccount = async () => {

    try {
      const supabase = createClient();
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;

      if (!token) {
        toast.error("You must be signed in to delete your account.");
        return;
      }

      /* The one request in the product where "no answer" is the worst outcome: the account may or may not be gone.
         Bounded, and the timeout is handled below by leaving rather than by waiting - an account that no longer exists
         while its page is still on screen is the state this exists to prevent. */
      const res = await awaitWithBound(
        fetch("/api/account/delete", {
          method: "POST",
          headers: {
            "Content-Type": "application/json",
            Authorization: `Bearer ${token}`,
          },
        }),
        TERMINAL_BOUND_MS,
        "Account deletion"
      );

      const result = await res.json().catch(() => ({}));

      /* The decision itself lives in src/lib/account/deleteOutcome.ts, where it is tested on its own: an irreversible
         action's outcome must not be inferred by reading the page. Only a confirmed success clears local state. */
      const outcome = interpretDeletionAnswer(res, result);
      if (outcome.kind === "failed") {
        toast.error(outcome.message);
        return;
      }

      // Success: clean local state and sign out. The account and its rows are already gone by now, so a cleanup
      // failure here is not a failed deletion - it must not turn a successful account delete into an error toast.
      try {
        await deleteCandidateProfile();
      } catch (cleanupError) {
        console.warn("Local resume cleanup after account deletion failed", cleanupError);
      }
      await signOutUser();
      /* The document is about to be replaced, so a toast here dies with it (review, 18 Dec 2026: the reader landed on /
         signed out, told nothing). The sentence is carried in sessionStorage and shown once on the page they land on. */
      setFlashMessage("Your account and all personal data have been permanently deleted.");
      // Replace the document: a soft navigation off a deleted account can be left pending, and the reader would be
      // looking at a page for an account that no longer exists.
      hardNavigate("/");
    } catch (err: any) {
      console.error("Delete account error:", err);
      const outcome = interpretDeletionError(err);
      // A timed-out deletion is not a failed one: the server may have completed it. Clear the local session and leave,
      // and say the outcome is unconfirmed rather than leaving the reader on a page that may not exist any more.
      if (outcome.kind === "unconfirmed") {
        try {
          await signOutUser();
        } catch {}
        // Same carrier: the sentence that says the account may be gone has to outlive the document replace.
        setFlashMessage(outcome.message);
        hardNavigate("/");
        return;
      }
      toast.error(outcome.kind === "failed" ? outcome.message : DELETION_FAILED_MESSAGE);
    }
  };

  const handleCancelDeletion = async () => {
    try {
      const supabase = createClient();
      const { data: { session } } = await supabase.auth.getSession();
      const token = session?.access_token;

      if (!token) {
        toast.error("You must be signed in to cancel deletion.");
        return;
      }

      const res = await fetch("/api/account/delete", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Authorization: `Bearer ${token}`,
        },
        body: JSON.stringify({ action: "cancel" }),
      });

      const result = await res.json().catch(() => ({}));
      if (!res.ok || result.success !== true) {
        toast.error(result.error || "Failed to cancel deletion request.");
        return;
      }

      setIsDeletionPending(false);
      toast.info("Deletion request cancelled. Account reset for fresh setup.");
      router.push("/onboarding");
    } catch (err: any) {
      console.error("Cancel deletion error:", err);
      toast.error(err?.message || "An error occurred cancelling deletion.");
    }
  };

  if (loading) {
    return (
      <LoggedInAppShell pageLabel="SETTINGS" user={user}>
        <div className="flex-1 flex items-center justify-center min-h-[60vh]">
          <div className="w-8 h-8 border-2 border-blue-600 border-t-transparent rounded-full animate-spin" />
        </div>
      </LoggedInAppShell>
    );
  }

  const isPro = subscription?.status === "active";
  const planKnown = subscriptionRead === "ready";
  const planPending = subscriptionRead === "loading";

  /* Recurring-plan facts, read from the subscription rather than assumed (24 Dec). The renew block used to say
     "₹799/month" and "renews monthly for up to 12 cycles" for every recurring plan, so a weekly or quarterly
     reader was told the wrong price and the wrong cycle on the only screen where they can cancel. The mandate
     check is the `sub_` prefix, the same rule the cancel endpoint enforces; a reader whose renewal is failing sits
     in `in_grace_period`, which is not `active`, and used to lose the cancel control exactly when they needed it. */
  const hasRecurringMandate = Boolean(subscription?.subscriptionId?.startsWith("sub_"));
  const recurringPlanCode =
    subscription?.planId === "weekly" || subscription?.planId === "quarterly" || subscription?.planId === "monthly"
      ? subscription.planId
      : null;
  const recurringPlan = recurringPlanCode ? PLAN_PRICING[recurringPlanCode] : null;
  const recurringCycle = recurringPlanCode === "weekly" ? "week" : recurringPlanCode === "quarterly" ? "quarter" : "month";
  const recurringMaxCycles = recurringPlanCode === "weekly" ? 52 : recurringPlanCode === "quarterly" ? 4 : 12;
  const canCancelAutoRenew =
    hasRecurringMandate &&
    (subscription?.status === "active" ||
      subscription?.status === "trialing" ||
      subscription?.status === "in_grace_period");

  return (
    <LoggedInAppShell pageLabel="SETTINGS" user={user} isPro={planKnown ? isPro : undefined} hasOwnPageHeading>
      <div className="max-w-[1180px] w-full mx-auto px-4 sm:px-8 pt-7 pb-5">
        <div>
          <h1 className="text-[clamp(28px,5vw,40px)] leading-[1.08] font-bold tracking-[-0.04em] text-[#0B1437]">
            Settings
          </h1>
          <p className="text-[15.5px] text-[#636E93] mt-1.5">
            Manage your target preferences, notifications, billing, and privacy controls.
          </p>
        </div>

        {/* Signed-in Account Identity Card */}
        {user && (
          <div className="mt-5 bg-white rounded-[24px] py-[18px] px-5 border border-[#E1E7F3] flex flex-col sm:flex-row sm:items-center justify-between gap-4">
            <div className="w-10 h-10 rounded-full grid place-items-center bg-[#1C41BA] text-white font-bold text-[15px] shrink-0" aria-hidden="true">
              {(user.email || "U").trim().charAt(0).toUpperCase()}
            </div>
            <div className="space-y-1.5 flex-1 min-w-0">
              <span className="text-xs font-semibold text-[#636E93] block">
                Signed-in Account
              </span>
              <div className="text-sm sm:text-base font-bold text-slate-900 flex items-center gap-2">
                <span>{user.email || "Authenticated User"}</span>
                <span className="text-[10px] font-bold px-2 py-0.5 rounded-full bg-emerald-50 text-emerald-700 border border-emerald-200">
                  Verified
                </span>
              </div>
              <div className="flex flex-wrap items-center gap-2 pt-1 text-xs text-slate-600">
                <span className="text-slate-500">
                  {lastSignInDate(user) ? `Last sign-in: ${lastSignInDate(user)}` : "Sign-in method:"}
                </span>
                {lastSignInProvider(user) === "google" ? (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-slate-100 text-slate-800 text-xs font-semibold border border-slate-200">
                    <span className="w-1.5 h-1.5 rounded-full bg-emerald-500"></span>
                    Google OAuth
                  </span>
                ) : (
                  <span className="inline-flex items-center gap-1.5 px-2.5 py-0.5 rounded-full bg-blue-50 text-blue-800 text-xs font-semibold border border-blue-200">
                    <span className="w-1.5 h-1.5 rounded-full bg-blue-500"></span>
                    Email &amp; password
                  </span>
                )}
              </div>
            </div>

            <button
              type="button"
              onClick={async () => {
                // Terminal exit: replace the document so a stalled route cannot leave a signed-out reader on their page.
                await signOutUser();
                hardNavigate("/");
              }}
              className="inline-flex items-center justify-center gap-1.5 px-4 py-2.5 rounded-xl border border-slate-200 hover:bg-slate-50 text-slate-700 text-xs font-bold transition cursor-pointer min-h-[44px] shrink-0"
            >
              <span>Sign Out</span>
            </button>
          </div>
        )}

        {/* Tab Navigation: same full-width pill bar as the reference settings subnav */}
        <div className="mt-4 flex gap-1 p-1 rounded-full bg-[#F2F5FD] w-full overflow-x-auto" role="tablist" aria-label="Settings sections">
          {[
            { id: "preferences", label: "Profile & Preferences" },
            { id: "notifications", label: "Notifications" },
            { id: "billing", label: "Billing & Plans" },
            { id: "privacy", label: "Privacy & Data" },
          ].map((t) => {
            const active = activeTab === t.id;
            return (
              <button
                key={t.id}
                type="button"
                role="tab"
                aria-selected={active}
                onClick={() => setActiveTab(t.id as any)}
                className={`flex-1 inline-flex items-center justify-center h-9 px-3.5 rounded-full text-[13px] font-semibold whitespace-nowrap transition cursor-pointer min-w-max ${
                  active ? "bg-[#1C41BA] text-white" : "text-[#414D73] hover:text-[#0B1437]"
                }`}
              >
                {t.label}
              </button>
            );
          })}
        </div>

        {/* ========================================================================= */}
        {/* TAB 1: PREFERENCES                                                        */}
        {/* ========================================================================= */}
        {activeTab === "preferences" && (
          <form onSubmit={handleSavePreferences} className="mt-3.5 bg-white rounded-[24px] p-6 sm:p-7 border border-[#E1E7F3] space-y-6">
            <h2 className="text-[20px] font-bold tracking-[-0.03em] text-[#0B1437]">
              Target Job Preferences
            </h2>

            {prefsRead === "error" && (
              <div
                role="alert"
                className="flex flex-wrap items-center gap-3 rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-[13px] text-amber-900"
              >
                <AlertCircle className="w-4 h-4 shrink-0" />
                <span className="flex-1">
                  We could not load your saved preferences, so saving is paused. Your saved values are still there; retry
                  the read before changing anything.
                </span>
                <button
                  type="button"
                  onClick={() => user && loadPreferences(user.id)}
                  className="px-3 py-1.5 rounded-full bg-amber-900 text-white text-xs font-bold"
                >
                  Retry
                </button>
              </div>
            )}

            {prefsRead === "loading" && (
              <p role="status" className="text-[13px] text-[#414D73]">
                Loading your saved preferences. Saving stays disabled until they arrive, so nothing you had saved before
                gets overwritten.
              </p>
            )}

            <div className="space-y-3">
              <label className="block text-[13px] font-bold text-[#414D73]">
                Target Roles
              </label>
              <div className="flex flex-wrap gap-2">
                {roles.map((r) => (
                  <span
                    key={r}
                    className="inline-flex items-center gap-1.5 px-3 py-1 rounded-xl bg-blue-50 text-blue-800 text-xs font-semibold border border-blue-200"
                  >
                    <span>{r}</span>
                    <button
                      aria-label={`Remove ${r}`}
                      type="button"
                      onClick={() => setRoles(roles.filter((x) => x !== r))}
                      className="hover:text-red-500 cursor-pointer ml-1 text-sm font-bold"
                    >
                      ×
                    </button>
                  </span>
                ))}
              </div>

              <div className="flex gap-2">
                <input
                  type="text"
                  aria-label="Add another role"
                  value={customRole}
                  onChange={(e) => setCustomRole(e.target.value)}
                  placeholder="Add another role (e.g. Lead Frontend Engineer)"
                  className="flex-1 h-11 text-sm px-4 rounded-full border border-transparent bg-[#F2F5FD] focus:bg-white focus:border-[#1C41BA] focus:outline-none"
                />
                <button
                  type="button"
                  onClick={handleAddRole}
                  className="h-11 px-4 bg-[#E8EEFE] hover:bg-[#DCE5FF] text-[#1C41BA] text-sm font-semibold rounded-full transition cursor-pointer"
                >
                  + Add
                </button>
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                <label className="block text-[13px] font-bold text-[#414D73] mb-1.5">
                  Seniority Level
                </label>
                <select
                  value={experienceLevel}
                  onChange={(e) => setExperienceLevel(e.target.value as any)}
                  className="w-full text-xs sm:text-sm py-2.5 px-3 rounded-xl border border-slate-200 bg-white focus:outline-blue-600 shadow-2xs cursor-pointer"
                >
                  <option value="">Not set</option>
                  <option value="intern">Internship / Student</option>
                  <option value="entry">Entry-Level (0 - 2 years)</option>
                  <option value="mid">Mid-Level (2 - 5 years)</option>
                  <option value="senior">Senior (5 - 8 years)</option>
                  <option value="lead">Lead / Staff (8+ years)</option>
                </select>
              </div>

              <div>
                <label className="block text-[13px] font-bold text-[#414D73] mb-1.5">
                  Remote Preference
                </label>
                <select
                  value={remotePreference}
                  onChange={(e) => setRemotePreference(e.target.value as any)}
                  className="w-full text-xs sm:text-sm py-2.5 px-3 rounded-xl border border-slate-200 bg-white focus:outline-blue-600 shadow-2xs cursor-pointer"
                >
                  <option value="remote">100% Remote Only</option>
                  <option value="hybrid">Hybrid (Remote + Office)</option>
                  <option value="onsite">On-Site Only</option>
                  <option value="any">Open to Any Setup</option>
                </select>
                {(loadedPrefs?.workModels?.length ?? 0) > 1 && remotePreference === (loadedPrefs?.remotePreference || "any") && (
                  <p className="mt-1 text-[11px] text-slate-500">
                    Saved in Preferences: {loadedPrefs!.workModels!.map((m) => m[0].toUpperCase() + m.slice(1)).join(" + ")}. Changing this replaces it.
                  </p>
                )}
              </div>
            </div>

            <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
              <div>
                {/* Same canonical 1 / 2 / 3 / 2+3 contract as onboarding; free text could save values the API rejects. */}
                <fieldset>
                  <legend className="block text-[13px] font-bold text-[#414D73] mb-1.5">
                    Work Authorization
                  </legend>
                  {WORK_AUTH_OPTIONS.map((opt) => (
                    <label key={opt.id} className="flex items-center gap-2.5 min-h-[44px] text-xs sm:text-sm text-slate-800 cursor-pointer">
                      <input
                        type="checkbox"
                        checked={(parseWorkAuth(workAuth) ?? []).includes(opt.id as WorkAuthId)}
                        onChange={() => {
                          setWorkAuth(toggleWorkAuth(workAuth, opt.id as WorkAuthId));
                          setWorkAuthError(null);
                        }}
                        aria-describedby={workAuthError ? "settings-work-auth-error" : undefined}
                        className="w-4 h-4 accent-blue-600"
                      />
                      <span>{opt.label}</span>
                    </label>
                  ))}
                  {workAuthError && (
                    <p id="settings-work-auth-error" role="alert" className="text-xs text-red-700 mt-1">
                      {workAuthError}
                    </p>
                  )}
                </fieldset>
              </div>

              <div>
                <label className="block text-[13px] font-bold text-[#414D73] mb-1.5">
                  Target Salary & Currency
                </label>
                <div className="flex gap-2">
                  <select
                    value={salaryCurrency}
                    onChange={(e) => setSalaryCurrency(e.target.value)}
                    className="w-20 text-xs py-2.5 px-2 rounded-xl border border-slate-200 bg-white font-bold"
                  >
                    <option value="USD">USD $</option>
                    <option value="INR">INR ₹</option>
                    <option value="EUR">EUR €</option>
                    <option value="GBP">GBP £</option>
                  </select>
                  <input
                    type="number"
                    aria-label="Minimum salary target"
                    value={minSalary || ""}
                    onChange={(e) => setMinSalary(e.target.value ? Number(e.target.value) : undefined)}
                    placeholder="Min salary target"
                    className="flex-1 text-xs sm:text-sm px-3 py-2.5 rounded-xl border border-slate-200 bg-white"
                  />
                </div>
              </div>
            </div>

            <div className="pt-2">
              <button
                type="submit"
                disabled={savingPrefs || prefsRead !== "ready"}
                className="inline-flex items-center gap-1.5 h-[50px] px-6 rounded-full bg-[#D8FF49] hover:bg-[#C9F238] text-[#0B1437] font-bold text-sm transition cursor-pointer disabled:opacity-60"
              >
                <Save className="w-4 h-4" />
                <span>
                  {savingPrefs ? "Saving..." : prefsRead === "loading" ? "Loading preferences..." : "Save Preferences"}
                </span>
              </button>
            </div>
          </form>
        )}

        {/* ========================================================================= */}
        {/* TAB 2: NOTIFICATIONS                                                      */}
        {/* ========================================================================= */}
        {activeTab === "notifications" && (
          <div className="mt-3.5 bg-white rounded-[24px] p-6 sm:p-7 border border-[#E1E7F3] space-y-6">
            <h2 className="text-[20px] font-bold tracking-[-0.03em] text-[#0B1437]">
              Notification Preferences
            </h2>

            {/* The AI matching digest opt-in is intentionally not offered; stored choices are kept as-is. */}
            <div className="rounded-2xl bg-[#F5F6F9] p-[18px] text-center">
              <p className="text-sm font-semibold text-[#414D73]">There are no notification settings to manage right now.</p>
            </div>
          </div>
        )}

        {/* ========================================================================= */}
        {/* TAB 3: BILLING                                                            */}
        {/* ========================================================================= */}
        {activeTab === "billing" && (
          <div className="mt-3.5 bg-white rounded-[24px] p-6 sm:p-7 border border-[#E1E7F3] space-y-6">
            <div className="flex items-center justify-between">
              <div>
                <h2 className="text-[20px] font-bold tracking-[-0.03em] text-[#0B1437]">
                  Subscription & Billing
                </h2>
                <p className="text-xs text-slate-500">
                  Manage your Career Monke Pro access and payment orders.
                </p>
              </div>

              <span
                className={`text-xs font-bold px-3 py-1 rounded-full ${
                  planKnown && isPro
                    ? "bg-emerald-100 text-emerald-800"
                    : "bg-slate-100 text-slate-700"
                }`}
              >
                {!planKnown
                  ? planPending
                    ? "Checking plan"
                    : "Plan unknown"
                  : isPro
                    ? "Pro Active"
                    : "Free Plan"}
              </span>
            </div>

            <div className="p-5 rounded-[20px] bg-[#F2F5FD] space-y-3">
              <div className="flex items-start justify-between">
                <div>
                  <h3 className="font-bold text-sm text-slate-900">
                    {!planKnown
                      ? planPending
                        ? "Checking your plan"
                        : "Could not load your plan"
                      : isPro
                        ? "Career Monke Pro Plan"
                        : "Career Monke Free Tier"}
                  </h3>
                  {planKnown ? (
                    <BillingAccessSummary isPro={isPro} />
                  ) : (
                    <p className="text-xs text-slate-500">
                      {planPending
                        ? "Looking up your subscription."
                        : "We could not reach billing, so this account's plan is unknown. Your access is unchanged."}
                    </p>
                  )}
                </div>

                {!planKnown && !planPending && (
                  <button
                    type="button"
                    onClick={loadSubscription}
                    className="px-3 py-1.5 rounded-lg border border-slate-300 text-slate-700 hover:bg-white text-xs font-semibold transition cursor-pointer"
                  >
                    Try again
                  </button>
                )}

                {/* Row 91 (17 Dec): gated on planKnown, so a slow or failed plan read left this tab with no route to
                    pricing at all - the only one was the top-bar pill. The control now renders for every account that is
                    not known to be Pro, and while the plan is unknown it is disabled: visible, so the reader can see
                    where paying lives, and inert, so it cannot read as a downgrade or invite a second payment (row 39).
                    No copy, no element and no position is added; the disabled state is the design system's own. */}
                {!isPro && (
                  <button
                    type="button"
                    onClick={() => router.push(`/pricing?next=${encodeURIComponent("/settings")}`)}
                    disabled={!planKnown}
                    className="px-4 py-2 bg-blue-600 hover:bg-blue-700 text-white text-xs font-bold rounded-xl transition shadow-xs cursor-pointer disabled:cursor-not-allowed disabled:opacity-60"
                  >
                    Upgrade to Pro
                  </button>
                )}
              </div>

              {subscription?.currentPeriodEnd && (hasRecurringMandate || isPro) && (
                <div className="pt-3 border-t border-slate-200/80 flex flex-col sm:flex-row sm:items-center sm:justify-between gap-3 text-xs">
                  {hasRecurringMandate ? (
                    subscription.cancelAtPeriodEnd ? (
                      <div>
                        <span className="text-amber-700 dark:text-amber-400 font-semibold block">
                          Auto-renewal cancelled
                        </span>
                        <span className="text-slate-500">
                          Your Pro access remains active until <strong>{formatDate(subscription.currentPeriodEnd)}</strong>.
                        </span>
                      </div>
                    ) : (
                      <>
                        <div>
                          <span className="text-slate-600 block">
                            Auto-renews on: <strong>{formatDate(subscription.currentPeriodEnd)}</strong>
                            {recurringPlan ? ` (₹${recurringPlan.price_inr}/${recurringCycle})` : ""}
                          </span>
                          <span className="text-slate-400 text-[11px]">
                            Renews every {recurringCycle} for up to {recurringMaxCycles} cycles unless cancelled. Cancel
                            anytime before your renewal date.
                          </span>
                        </div>
                        <button
                          type="button"
                          onClick={handleCancelAutoRenew}
                          disabled={isCancellingAutoRenew || !canCancelAutoRenew}
                          className="self-start sm:self-auto px-3 py-1.5 rounded-lg border border-rose-300 text-rose-700 hover:bg-rose-50 text-xs font-semibold transition disabled:opacity-50 cursor-pointer disabled:cursor-not-allowed"
                        >
                          {isCancellingAutoRenew ? "Cancelling..." : "Cancel Auto-Renewal"}
                        </button>
                      </>
                    )
                  ) : (
                    <span className="text-slate-600">
                      Pro access ends on: <strong>{formatDate(subscription.currentPeriodEnd)}</strong> (plans do not auto-renew)
                    </span>
                  )}
                </div>
              )}
            </div>
            {user?.id && <PaymentHistory userId={user.id} />}
          </div>
        )}

        {/* ========================================================================= */}
        {/* TAB 4: PRIVACY & DATA                                                     */}
        {/* ========================================================================= */}
        {activeTab === "privacy" && (
          <div className="mt-3.5 bg-white rounded-[24px] p-6 sm:p-7 border border-[#E1E7F3] space-y-6">
            <h2 className="text-[20px] font-bold tracking-[-0.03em] text-[#0B1437]">
              Privacy, Data & Account Controls
            </h2>

            <div className="space-y-4">
              {/* Account Deletion Interrupted Recovery Banner */}
              {isDeletionPending && (
                <div className="p-4 rounded-xl border border-amber-300 bg-amber-50/80 space-y-3">
                  <div className="space-y-1">
                    <span className="font-bold text-xs sm:text-sm text-amber-900 block">
                      Account Deletion Incomplete
                    </span>
                    <p className="text-xs text-amber-800">
                      A previous account deletion attempt was interrupted before completion. Your profile data has been removed. You can retry deletion now to permanently delete your auth account, or cancel the deletion request to start fresh.
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <button
                      type="button"
                      onClick={askDeleteAccount}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-[#F23D5E] hover:bg-[#FFECEF] text-[#F23D5E] text-xs font-bold transition cursor-pointer"
                    >
                      <Trash2 className="w-3.5 h-3.5" />
                      <span>Retry Account Deletion</span>
                    </button>
                    <button
                      type="button"
                      onClick={handleCancelDeletion}
                      className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded-lg bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-bold transition cursor-pointer"
                    >
                      <span>Cancel Deletion & Start Fresh</span>
                    </button>
                  </div>
                </div>
              )}

              {/* Export Data */}
              <div className="p-[18px] rounded-[18px] border border-[#E1E7F3] bg-white flex items-center justify-between gap-4">
                <div className="space-y-0.5">
                  <span className="font-bold text-xs sm:text-sm text-slate-900 block">Export All Account Data</span>
                  <p className="text-[11px] text-slate-500">
                    Download a copy of your preferences, confirmed resume facts, and tracked applications.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={handleExportData}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white border border-slate-300 hover:bg-slate-50 text-slate-700 text-xs font-bold transition shadow-2xs cursor-pointer shrink-0"
                >
                  <Download className="w-3.5 h-3.5" />
                  <span>Export JSON</span>
                </button>
              </div>

              {/* Delete Resume */}
              <div className="p-[18px] rounded-[18px] border border-[#E1E7F3] bg-white flex items-center justify-between gap-4">
                <div className="space-y-0.5">
                  <span className="font-bold text-xs sm:text-sm text-slate-900 block">Delete Resume Facts</span>
                  <p className="text-[11px] text-slate-500">
                    Purge all parsed resume facts from our database and reset personalized match calculations.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={askDeleteResume}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-white border border-[#F23D5E] hover:bg-[#FFECEF] text-[#F23D5E] text-xs font-bold transition shadow-2xs cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete Resume</span>
                </button>
              </div>

              {/* Delete Account */}
              <div className="p-[18px] rounded-[18px] border border-[#F7CCD5] bg-[#FFF7F8] flex items-center justify-between gap-4">
                <div className="space-y-0.5">
                  <span className="font-bold text-xs sm:text-sm text-red-900 block">Delete Account</span>
                  <p className="text-[11px] text-red-700">
                    Permanently deletes your account, authentication identity, saved resume facts, preferences, and application history.
                  </p>
                </div>
                <button
                  type="button"
                  onClick={askDeleteAccount}
                  className="inline-flex items-center gap-1.5 px-4 py-2 rounded-xl bg-red-600 hover:bg-red-700 text-white text-xs font-bold transition shadow-2xs cursor-pointer shrink-0"
                >
                  <Trash2 className="w-3.5 h-3.5" />
                  <span>Delete Account</span>
                </button>
              </div>
            </div>
          </div>
        )}
      </div>

      <ConfirmDialog
        open={confirmingDestructive === "resume"}
        testId="confirm-delete-resume"
        title="Delete your resume facts?"
        message="Are you sure you want to permanently delete your resume facts? This cannot be undone."
        confirmLabel="Delete"
        destructive
        onCancel={() => setConfirmingDestructive(null)}
        onConfirm={() => {
          setConfirmingDestructive(null);
          void handleDeleteResume();
        }}
      />

      <ConfirmDialog
        open={confirmingDestructive === "account"}
        testId="confirm-delete-account"
        title="Delete your account?"
        message="WARNING: This will permanently delete your account, authentication identity, saved resume facts, preferences, and application history. This action cannot be undone. Are you sure?"
        confirmLabel="Delete account"
        destructive
        onCancel={() => setConfirmingDestructive(null)}
        onConfirm={() => {
          setConfirmingDestructive(null);
          void handleDeleteAccount();
        }}
      />
    </LoggedInAppShell>
  );
}

export default function SettingsPage() {
  return (
    <Suspense>
      <SettingsPageInner />
    </Suspense>
  );
}
