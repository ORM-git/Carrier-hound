"use client";

import React, { useState, useEffect, useRef } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import {
  LayoutGrid,
  List,
  Plus,
  Search,
  Building,
  Calendar,
  ExternalLink,
  Trash2,
  FileText,
  Clock,
  AlertCircle,
  X,
  ChevronDown,
  Sparkles,
} from "lucide-react";
import AppIconRail from "@/components/shell/AppIconRail";
import AppTopBar from "@/components/shell/AppTopBar";
import LoggedInAppShell from "@/components/shell/LoggedInAppShell";
import CompanyLogo from "@/components/CompanyLogo";
import {
  TrackedApplication,
  ApplicationStage,
  KANBAN_STAGES,
  trackedTitle,
} from "@/lib/tracker/types";
import {
  readTrackedApplications,
  updateApplicationStage,
  updateApplicationNotes,
  deleteApplicationFromTracker,
  addApplicationToTracker,
} from "@/lib/tracker/storage";
import { toast } from "react-toastify";
import { phCapture } from "@/lib/analytics/posthog";
import TrackerMatchBadge from "@/components/matcher/TrackerMatchBadge";
import { sanitizeExternalUrl } from "@/lib/security/xss";
import { getAuthUser } from "@/lib/auth/session";
import { getLiveJobsByIds, type LiveJob } from "@/lib/jobs/service";
import { getProAccessStatus } from "@/lib/billing/subscription";
import type { User } from "@supabase/supabase-js";
import ConfirmDialog from "@/components/ui/ConfirmDialog";

/**
 * How many tracked rows get a badge. Every badge row costs one getLiveJobById call, so this caps that fan-out per
 * tracker load at 60 instead of one request per tracked job. Rows past the cap simply show no badge; that is a
 * deliberate ceiling, not a bug, and raising it raises the request count one for one.
 */
const TRACKER_BADGE_JOB_LIMIT = 60;

/**
 * How long this surface waits for the plan before it stops waiting and treats the reader as not-pro.
 *
 * Main, 19 Dec 2026: "Hold the skeleton until the plan answers, but with a hard bound, and when the bound expires treat
 * the plan as unknown-but-paywalled... On a revenue surface the default has to be closed." The alternative - painting
 * the board while the plan is unknown - gives Pro away to anyone whose billing read is slow, and the reader it costs is
 * a Pro reader looking at one extra page load.
 *
 * Four seconds is picked to be beaten by a normal cold load, not to accommodate the read's own 25s retry budget: a plan
 * read that needs longer than this is a failed read, and failing closed is the honest answer for it. The bound is the
 * same on every route and every width because it lives here, not in a layout.
 */
const PLAN_GATE_BOUND_MS = 4000;

/**
 * Owner, 17 Dec 2026: a paywall is not a place to sell any more. The reader is sent to the pricing page, which is
 * the one screen where a plan is actually bought, and carries the page they asked for as the way back once the
 * payment is confirmed.
 */
function RedirectToPricing({ next }: { next: string }) {
  const router = useRouter();
  useEffect(() => {
    router.replace(`/pricing?next=${encodeURIComponent(next)}`);
  }, [router, next]);
  return null;
}

/**
 * The page a paywalled reader asked for, so the pricing page can hand them back to it.
 *
 * /applications renders this same component, so the return path cannot be a constant: it was `next="/tracker"` at the
 * one call site, and a Free reader who asked for /applications was sent to /pricing?next=%2Ftracker and landed on
 * Tracker after paying (18 Dec, reproduced twice).
 *
 * It is a prop on the INNER component, not on the page export. `next build` types a page's props against the route's
 * own params and searchParams and rejects anything else - `TrackerPage({ returnPath })` passed tsc and every vitest test
 * and failed the build (19 Dec, #2790), which is the one check that sees the framework's contract. The default export
 * therefore takes nothing and the route supplies the path through a plain component it renders itself.
 */
export default function TrackerPageInner({ returnPath = "/tracker" }: { returnPath?: string } = {}) {
  const router = useRouter();
  const [user, setUser] = useState<User | null>(null);
  /** The session read answered (main, 28 Dec 2026). Until it has, a null user is "not known yet", not a guest. */
  const [authResolved, setAuthResolved] = useState(false);
  const [applications, setApplications] = useState<TrackedApplication[]>([]);
  const [isPro, setIsPro] = useState(false);
  const [isProDefinitive, setIsProDefinitive] = useState(false);
  // Set when the plan still has not answered after PLAN_GATE_BOUND_MS: the gate stops waiting and fails closed.
  const [planGateExpired, setPlanGateExpired] = useState(false);
  const [jobRows, setJobRows] = useState<Record<string, LiveJob>>({});
  const [isLoading, setIsLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [viewMode, setViewMode] = useState<"kanban" | "list">("kanban");
  const [searchQuery, setSearchQuery] = useState("");
  const [draggedAppId, setDraggedAppId] = useState<string | null>(null);
  const [dropTargetStage, setDropTargetStage] = useState<ApplicationStage | null>(null);

  // Modal States
  const [isAddModalOpen, setIsAddModalOpen] = useState(false);
  const [activeNotesApp, setActiveNotesApp] = useState<TrackedApplication | null>(null);
  const [notesDraft, setNotesDraft] = useState("");

  // New Application Form State with Inline Validation
  const [newTitle, setNewTitle] = useState("");
  const [newCompany, setNewCompany] = useState("");
  const [newLocation, setNewLocation] = useState("");
  const [newSalary, setNewSalary] = useState("");
  const [newApplyUrl, setNewApplyUrl] = useState("");
  const [newStage, setNewStage] = useState<ApplicationStage>("saved");
  const [newNotes, setNewNotes] = useState("");
  const [formErrors, setFormErrors] = useState<{ title?: string; company?: string }>({});

  const loadData = async (userId?: string) => {
    setIsLoading(true);
    setLoadError(null);
    // The plan never gates the board. A billing read that fails re-checks for ~25s, and waiting on it left the
    // page in a skeleton that never filled. It arrives on its own; the board or the neutral panel draws now.
    void getProAccessStatus(userId)
      .then((proRes) => {
        setIsPro(Boolean(proRes.isPro));
        setIsProDefinitive(Boolean(proRes.isDefinitive));
      })
      .catch(() => {});
    try {
      // The read tells the two apart: an empty tracker and a read that could not answer. Without the flag the page drew
      // an empty board for a failed or timed-out read, and the failure state below was unreachable (18 Dec).
      const read = await readTrackedApplications(userId);
      setApplications(read.apps);
      if (read.readFailed && read.apps.length === 0) {
        setLoadError("Failed to load tracked applications.");
      }
    } catch (err: any) {
      setLoadError(err?.message || "Failed to load tracked applications.");
    } finally {
      setIsLoading(false);
    }
  };

  // The gate's bound. Started once on mount and never restarted: the question is how long a reader waits for a plan,
  // not how many times the plan read is retried. It stops mattering the moment a definitive answer lands.
  useEffect(() => {
    if (isProDefinitive) return;
    const timer = setTimeout(() => setPlanGateExpired(true), PLAN_GATE_BOUND_MS);
    return () => clearTimeout(timer);
  }, [isProDefinitive]);

  useEffect(() => {
    getAuthUser().then((u) => {
      setAuthResolved(true);
      if (!u) {
        // The same return path the paywall branch uses (main, 19 Dec): a visitor who asks for /applications and signs in
        // must land back on /applications, not on Tracker. The constant here was the earlier half of the same defect the
        // paywall branch had - same wrong page, one step sooner in the flow.
        router.replace(`/login?returnTo=${encodeURIComponent(returnPath)}`);
        return;
      }
      setUser(u);
      loadData(u.id);
    });

    const handleUpdate = () => {
      getAuthUser().then((u) => {
        if (u) {
          setUser(u);
          loadData(u.id);
        }
      });
    };
    window.addEventListener("careermonke_tracker_updated", handleUpdate);
    return () => window.removeEventListener("careermonke_tracker_updated", handleUpdate);
  }, [router, returnPath]);

  // Scores for the tracked rows, from the same resolver the /jobs applied tab uses, so both surfaces print one number.
  useEffect(() => {
    const ids = applications.map((a) => a.jobId).filter((id): id is string => Boolean(id)).slice(0, TRACKER_BADGE_JOB_LIMIT);
    if (ids.length === 0) return;
    let cancelled = false;
    // One bounded batch read for the whole page, not one request per row: the row mapping inside getLiveJobsByIds is
    // the single read's own, so a badge still prints the server's number and nothing here re-derives one.
    getLiveJobsByIds(ids).then((updates) => {
      if (cancelled) return;
      // Every live row, not only the scored ones: the card prints the company and title from it too.
      if (Object.keys(updates).length > 0) setJobRows((prev) => ({ ...prev, ...updates }));
    });
    return () => {
      cancelled = true;
    };
  }, [applications]);

  // Company and title come from the live row when the tracker has one for that job id: a saved copy keeps
  // the name it had at save time, so a masked or renamed employer would stay wrong for ever. The stored
  // copy is the fallback for rows the live read has not answered for (or jobs that no longer exist).
  const liveCompany = (app: TrackedApplication): string =>
    (app.jobId ? jobRows[app.jobId]?.company : "") || app.company;
  const liveTitle = (app: TrackedApplication): string =>
    (app.jobId ? jobRows[app.jobId]?.title : "") || trackedTitle(app);

  // Drag and drop handlers
  const handleDragStart = (e: React.DragEvent, id: string) => {
    e.dataTransfer.setData("text/plain", id);
    setDraggedAppId(id);
  };

  const handleDragOver = (e: React.DragEvent, stage: ApplicationStage) => {
    e.preventDefault();
    if (dropTargetStage !== stage) {
      setDropTargetStage(stage);
    }
  };

  const handleDragLeave = (stage: ApplicationStage) => {
    if (dropTargetStage === stage) {
      setDropTargetStage(null);
    }
  };

  const handleDrop = async (e: React.DragEvent, targetStage: ApplicationStage) => {
    e.preventDefault();
    setDropTargetStage(null);
    const appId = e.dataTransfer.getData("text/plain") || draggedAppId;
    setDraggedAppId(null);
    if (!appId) return;

    const app = applications.find((a) => a.id === appId);
    if (!app || app.stage === targetStage) return;

    // Optimistic Update
    setApplications((prev) =>
      prev.map((a) => (a.id === appId ? { ...a, stage: targetStage, updatedAt: new Date().toISOString() } : a))
    );

    try {
      await updateApplicationStage(appId, targetStage);
      // After the write resolved: the optimistic update above runs whether or not it lands, so it is not the fire point.
      phCapture("tracker_stage_changed", {
        from_stage: app.stage, to_stage: targetStage, app_id: appId,
        $insert_id: `tracker-stage:${appId}:${targetStage}:${Date.now()}`,
      });
      toast.success(`Moved to ${targetStage}`);
    } catch {
      // The same event with reverted: true, so a move that failed is visible rather than absent.
      phCapture("tracker_stage_changed", {
        from_stage: app.stage, to_stage: targetStage, app_id: appId, reverted: true,
        $insert_id: `tracker-stage:${appId}:${targetStage}:reverted:${Date.now()}`,
      });
      toast.error("Failed to update stage. Reverting...");
      loadData(user?.id);
    }
  };

  const handleStageSelect = async (appId: string, stage: ApplicationStage) => {
    // Read before the optimistic update: `from_stage` has to be where the card was, not where it is going.
    const fromStage = applications.find((a) => a.id === appId)?.stage;
    setApplications((prev) =>
      prev.map((a) => (a.id === appId ? { ...a, stage, updatedAt: new Date().toISOString() } : a))
    );
    try {
      await updateApplicationStage(appId, stage);
      phCapture("tracker_stage_changed", {
        from_stage: fromStage, to_stage: stage, app_id: appId,
        $insert_id: `tracker-stage:${appId}:${stage}:${Date.now()}`,
      });
      toast.success(`Moved to ${stage}`);
    } catch {
      phCapture("tracker_stage_changed", {
        from_stage: fromStage, to_stage: stage, app_id: appId, reverted: true,
        $insert_id: `tracker-stage:${appId}:${stage}:reverted:${Date.now()}`,
      });
      toast.error("Failed to update stage.");
      loadData(user?.id);
    }
  };

  const [confirmingDeleteId, setConfirmingDeleteId] = useState<string | null>(null);

  const askDelete = (id: string) => {
    phCapture("destructive_action_pressed", { action: "tracker_application_remove", surface: "tracker" });
    setConfirmingDeleteId(id);
  };

  /* Row 249: an in-page confirmation instead of window.confirm, for the same reasons as the settings controls. */
  const handleDelete = async (id: string) => {
    setApplications((prev) => prev.filter((a) => a.id !== id));
    try {
      await deleteApplicationFromTracker(id);
      phCapture("tracker_application_deleted", { app_id: id, $insert_id: `tracker-delete:${id}:${Date.now()}` });
      toast.info("Application removed");
    } catch {
      toast.error("Failed to delete application.");
      loadData(user?.id);
    }
  };

  const handleOpenNotes = (app: TrackedApplication) => {
    setActiveNotesApp(app);
    setNotesDraft(app.notes || "");
  };

  const handleSaveNotes = async () => {
    if (!activeNotesApp) return;
    const appId = activeNotesApp.id;
    const newNotesVal = notesDraft.trim();

    setApplications((prev) =>
      prev.map((a) => (a.id === appId ? { ...a, notes: newNotesVal, updatedAt: new Date().toISOString() } : a))
    );
    setActiveNotesApp(null);

    try {
      await updateApplicationNotes(appId, newNotesVal);
      phCapture("tracker_note_saved", {
        app_id: appId, note_length: newNotesVal.length,
        $insert_id: `tracker-notes:${appId}:${newNotesVal.length}:${Date.now()}`,
      });
      toast.success("Notes saved");
    } catch {
      toast.error("Failed to save notes.");
      loadData(user?.id);
    }
  };

  const handleCreateApplication = async (e: React.FormEvent) => {
    e.preventDefault();
    const errors: { title?: string; company?: string } = {};
    if (!newTitle.trim()) errors.title = "Job title is required.";
    if (!newCompany.trim()) errors.company = "Company name is required.";

    if (Object.keys(errors).length > 0) {
      setFormErrors(errors);
      return;
    }

    try {
      const added = await addApplicationToTracker({
        title: newTitle.trim(),
        company: newCompany.trim(),
        location: newLocation.trim() || undefined,
        salaryText: newSalary.trim() || undefined,
        applyUrl: newApplyUrl.trim() || undefined,
        stage: newStage,
        notes: newNotes.trim() || undefined,
      });

      phCapture("tracker_application_created", {
        company: newCompany.trim(),
        has_url: Boolean(newApplyUrl.trim()),
        $insert_id: `tracker-create:${added.id}`,
      });
      /* Live, 20 Dec 2026: one save rendered the card twice ("Saved 2") until a reload showed 1. addApplicationToTracker
         writes storage, which fires careermonke_tracker_updated, whose listener reloads the whole list - and this line
         prepended the same row on top of that reload. Keep the instant feedback, but only when the row is not already
         there, so the two paths converge on one card whichever lands first. */
      setApplications((prev) => (prev.some((a) => a.id === added.id) ? prev : [added, ...prev]));
      setIsAddModalOpen(false);
      setNewTitle("");
      setNewCompany("");
      setNewLocation("");
      setNewSalary("");
      setNewApplyUrl("");
      setNewNotes("");
      setNewStage("saved");
      setFormErrors({});
      toast.success("Application tracked!");
    } catch {
      toast.error("Failed to add application.");
    }
  };

  const filteredApps = applications.filter((app) => {
    if (!searchQuery.trim()) return true;
    const q = searchQuery.toLowerCase();
    return (
      app.title.toLowerCase().includes(q) ||
      app.company.toLowerCase().includes(q) ||
      (app.location && app.location.toLowerCase().includes(q)) ||
      (app.notes && app.notes.toLowerCase().includes(q))
    );
  });

  // The tracker's own search (analytics spec item 4). Same shape as the feed's: debounced value plus the count that
  // answered it, fired from one place rather than from the filter itself, and only once the reader has typed something.
  const [debouncedTrackerSearch, setDebouncedTrackerSearch] = useState("");
  const lastTrackerSearchRef = useRef<string | null>(null);
  useEffect(() => {
    const handler = setTimeout(() => setDebouncedTrackerSearch(searchQuery), 300);
    return () => clearTimeout(handler);
  }, [searchQuery]);
  useEffect(() => {
    const query = debouncedTrackerSearch.trim();
    if (!query) return;
    const fired = `${query}\u0000${filteredApps.length}`;
    if (lastTrackerSearchRef.current === fired) return;
    lastTrackerSearchRef.current = fired;
    phCapture("tracker_search_performed", {
      query_length: query.length,
      result_count: filteredApps.length,
      $insert_id: `tracker-search:${user?.id ?? "anon"}:${query}:${filteredApps.length}`,
    });
  }, [debouncedTrackerSearch, filteredApps.length, user?.id]);

  const stageCounts = {
    saved: applications.filter((a) => a.stage === "saved").length,
    applied: applications.filter((a) => a.stage === "applied").length,
    interview: applications.filter((a) => a.stage === "interview").length,
    offer: applications.filter((a) => a.stage === "offer").length,
    rejected: applications.filter((a) => a.stage === "rejected").length,
  };

  if (isLoading) {
    return (
      <LoggedInAppShell pageLabel="TRACKER" user={user} authResolved={authResolved} isPro={isProDefinitive ? isPro : undefined}>
        <div className="max-w-[1400px] w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
          <div className="h-8 w-64 bg-[#E2E8F0] animate-pulse rounded-full" />
          <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-4">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="min-h-[420px] p-3 rounded-[16px] bg-[#F1F5F9] border border-[#E2E8F0] space-y-3">
                <div className="h-5 w-24 bg-[#E2E8F0] rounded-full animate-pulse" />
                <div className="h-28 w-full bg-white rounded-[12px] ring-1 ring-[#E2E8F0] animate-pulse" />
                <div className="h-28 w-full bg-white rounded-[12px] ring-1 ring-[#E2E8F0] animate-pulse" />
              </div>
            ))}
          </div>
        </div>
      </LoggedInAppShell>
    );
  }

  // The billing answer did not land yet, and the bound has not run out: hold the skeleton. The old shape showed a
  // "we couldn't confirm your plan" panel here instead, which is what a cold first visit actually saw on /applications -
  // the board's skeleton ended on the tracker read, not on the plan read, so a Free reader's first visit never reached
  // the paywall at all (18 Dec, reproduced twice; the second and third visits hit the plan cache and paywalled).
  if (!isProDefinitive && !planGateExpired) {
    return (
      <LoggedInAppShell pageLabel="TRACKER" user={user} authResolved={authResolved}>
        <div className="max-w-[1400px] w-full mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-6">
          <div className="h-8 w-64 bg-[#E2E8F0] animate-pulse rounded-full" />
          <div className="grid grid-cols-1 md:grid-cols-3 lg:grid-cols-5 gap-4">
            {[0, 1, 2, 3, 4].map((i) => (
              <div key={i} className="min-h-[420px] p-3 rounded-[16px] bg-[#F1F5F9] border border-[#E2E8F0] space-y-3">
                <div className="h-5 w-24 bg-[#E2E8F0] rounded-full animate-pulse" />
                <div className="h-28 w-full bg-white rounded-[12px] ring-1 ring-[#E2E8F0] animate-pulse" />
                <div className="h-28 w-full bg-white rounded-[12px] ring-1 ring-[#E2E8F0] animate-pulse" />
              </div>
            ))}
          </div>
        </div>
      </LoggedInAppShell>
    );
  }

  // The bound ran out and the plan still has not answered: unknown is treated as not-pro. Same exit as a definitive
  // Free answer, so a slow read costs a real Pro reader one page load and never gives Pro away.
  if (!isProDefinitive || !isPro) {
    return <RedirectToPricing next={returnPath} />;
  }

  // Definitively non-Pro, or the bound ran out on an unknown plan: owner, 17 Dec 2026, "wherever a paywall appears, take
  // them to the pricing page". The tracker used to sell on the page it blocked; it now hands the reader to the one
  // screen where a plan is actually bought, with the page they asked for as the way back once payment is confirmed.

  return (
    <LoggedInAppShell
      pageLabel="TRACKER"
      user={user}
      authResolved={authResolved}
      isPro={isPro}
      mainClassName="flex-1 max-w-[1400px] w-full mx-auto px-4 sm:px-6 lg:px-8 py-5 sm:py-4 space-y-5 sm:space-y-3.5 pb-8 md:pb-24 lg:pb-12"
    >
          {/* Top row above the board: segmented control, search input pill, primary blue Add button */}
          <div className="flex flex-col sm:flex-row sm:items-center justify-between gap-3.5">
            {/* Segmented control for views (Board / List) */}
            <div className="inline-flex items-center p-1 rounded-full bg-[#F1F5F9] border border-[#E2E8F0] shrink-0 self-start sm:self-auto">
              <button
                type="button"
                onClick={() => setViewMode("kanban")}
                className={`flex items-center gap-1.5 px-4 py-1.5 rounded-full text-[12px] font-bold transition-all min-h-[36px] cursor-pointer ${
                  viewMode === "kanban"
                    ? "bg-white text-[#0F172A] shadow-sm ring-1 ring-[#E2E8F0]"
                    : "text-[#475569] hover:text-[#0F172A]"
                }`}
              >
                <LayoutGrid className="w-3.5 h-3.5" />
                <span>Board</span>
              </button>
              <button
                type="button"
                onClick={() => setViewMode("list")}
                className={`flex items-center gap-1.5 px-4 py-1.5 rounded-full text-[12px] font-bold transition-all min-h-[36px] cursor-pointer ${
                  viewMode === "list"
                    ? "bg-white text-[#0F172A] shadow-sm ring-1 ring-[#E2E8F0]"
                    : "text-[#475569] hover:text-[#0F172A]"
                }`}
              >
                <List className="w-3.5 h-3.5" />
                <span>List</span>
              </button>
            </div>

            {/* Middle & Right: Search input pill like top bar & Primary blue Add button */}
            <div className="flex flex-1 sm:justify-end items-center gap-2.5">
              <div className="relative flex-1 max-w-sm">
                <Search className="w-4 h-4 absolute left-3.5 top-1/2 -translate-y-1/2 text-[#94A3B8]" />
                <input
                  type="text"
                  aria-label="Search by company, role, or notes"
                  value={searchQuery}
                  onChange={(e) => setSearchQuery(e.target.value)}
                  placeholder="Search by title or company..."
                  className="w-full text-[13px] pl-9 pr-8 py-2 min-h-[40px] rounded-full border border-[#E2E8F0] bg-[#F1F5F9] focus:bg-white text-[#0F172A] placeholder-[#94A3B8] focus:outline-none focus:ring-2 focus:ring-[#93C5FD] transition-colors"
                />
                {searchQuery && (
                  <button
                    aria-label="Clear search"
                    type="button"
                    onClick={() => setSearchQuery("")}
                    className="absolute right-3 top-1/2 -translate-y-1/2 text-[#94A3B8] hover:text-[#0F172A] text-xs"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              <button
                type="button"
                onClick={() => setIsAddModalOpen(true)}
                className="inline-flex items-center gap-1.5 px-5 py-2 min-h-[40px] rounded-full bg-[#2563EB] hover:bg-[#1D4ED8] active:bg-[#1E40AF] text-white text-[13px] font-bold shadow-none transition focus:outline-none focus:ring-2 focus:ring-[#93C5FD] focus:ring-offset-1 cursor-pointer shrink-0"
              >
                <Plus className="w-4 h-4" />
                <span>Add application</span>
              </button>
            </div>
          </div>

          {/* Error State with Retry */}
          {loadError ? (
            <div className="bg-white border border-[#FEE2E2] rounded-[16px] p-8 sm:p-12 text-center space-y-4 max-w-xl mx-auto shadow-none">
              <div className="w-12 h-12 rounded-full bg-[#FEE2E2] text-[#DC2626] mx-auto flex items-center justify-center">
                <AlertCircle className="w-6 h-6" />
              </div>
              <div className="space-y-1">
                <h3 className="text-lg font-bold text-[#0F172A]">Unable to Load Tracker Pipeline</h3>
                <p className="text-xs sm:text-sm text-[#475569]">{loadError}</p>
              </div>
              <div className="pt-2">
                <button
                  type="button"
                  onClick={() => loadData(user?.id)}
                  className="inline-flex items-center justify-center gap-2 px-5 py-2.5 min-h-[44px] rounded-full bg-[#2563EB] hover:bg-[#1D4ED8] text-white font-bold text-xs transition cursor-pointer"
                >
                  <span>Retry Connection</span>
                </button>
              </div>
            </div>
          ) : viewMode === "kanban" ? (
            /* View Mode 1: KANBAN BOARD */
            /* Mobile: columns become a horizontal snap-scroll row */
            <div
              data-testid="tracker-board"
              className="flex overflow-x-auto snap-x snap-mandatory gap-3.5 pb-4 -mx-4 px-4 sm:mx-0 sm:px-0 sm:grid sm:grid-cols-2 md:grid-cols-3 lg:grid-cols-5 sm:gap-4 sm:overflow-visible items-start"
            >
              {KANBAN_STAGES.map((col) => {
                const colApps = filteredApps.filter((a) => a.stage === col.id);
                const isDropTarget = dropTargetStage === col.id;

                return (
                  <div
                    key={col.id}
                    data-testid={`tracker-column-${col.id}`}
                    onDragOver={(e) => handleDragOver(e, col.id)}
                    onDragLeave={() => handleDragLeave(col.id)}
                    onDrop={(e) => handleDrop(e, col.id)}
                    className={`bg-[#F1F5F9] rounded-[16px] p-3 transition-colors min-h-[220px] sm:min-h-[260px] flex flex-col shrink-0 min-w-[280px] w-[82vw] max-w-[320px] snap-center sm:min-w-0 sm:w-auto sm:max-w-none ${
                      isDropTarget
                        ? "ring-2 ring-[#2563EB] bg-[#EFF6FF]"
                        : "border border-transparent"
                    }`}
                  >
                    {/* Column Header */}
                    <div className="flex items-center justify-between pb-2.5 px-1 border-b border-[#E2E8F0] mb-3">
                      <span className="text-[14px] font-bold text-[#0F172A]">
                        {col.label}
                      </span>
                      <span className="text-[11px] font-bold px-2 py-0.5 rounded-full bg-[#0F172A] text-white">
                        {colApps.length}
                      </span>
                    </div>

                    {/* Cards List */}
                    <div className="space-y-3 flex-1 overflow-y-auto">
                      {colApps.length === 0 ? (
                        /* Empty column: dashed #CBD5E1 border, one muted line of existing wording */
                        <div className="h-32 border-2 border-dashed border-[#CBD5E1] rounded-[12px] flex items-center justify-center p-4 text-center">
                          <span className="text-[12px] text-[#64748B] font-medium">
                            Drop applications here
                          </span>
                        </div>
                      ) : (
                        colApps.map((app) => {
                          const isDragging = draggedAppId === app.id;
                          return (
                            <div
                              key={app.id}
                              data-testid="tracker-card"
                              draggable
                              onDragStart={(e) => handleDragStart(e, app.id)}
                              onDragEnd={() => setDraggedAppId(null)}
                              className={`bg-white rounded-[12px] p-3.5 space-y-2.5 group transition-all duration-200 select-none ${
                                isDragging
                                  ? "ring-2 ring-[#93C5FD] shadow-[0_8px_20px_rgba(15,23,42,0.12)] opacity-80 cursor-grabbing"
                                  : "ring-1 ring-[#E2E8F0] shadow-none hover:ring-[#93C5FD] cursor-grab"
                              }`}
                            >
                              {/* Header: 32px company logo, bold 14px title, 13px #475569 company */}
                              <div className="flex items-start gap-2.5">
                                <CompanyLogo
                                  company={liveCompany(app)}
                                  applyUrl={app.applyUrl}
                                  className="w-8 h-8 rounded-lg shrink-0 object-contain p-0.5 border border-[#E2E8F0] bg-white"
                                />

                                <div className="min-w-0 flex-1 space-y-0.5">
                                  <div className="flex items-start justify-between gap-1.5">
                                    <h4 className="text-[14px] font-bold text-[#0F172A] leading-snug line-clamp-2">
                                      {liveTitle(app)}
                                    </h4>
                                    <button
                                      type="button"
                                      onClick={() => askDelete(app.id)}
                                      className="text-[#64748B] hover:text-[#DC2626] transition p-1 cursor-pointer shrink-0 min-h-[28px] min-w-[28px] flex items-center justify-center"
                                      title="Remove application"
                                    >
                                      <Trash2 className="w-3.5 h-3.5" />
                                    </button>
                                  </div>

                                  <div className="text-[13px] text-[#475569] truncate">
                                    {liveCompany(app)}
                                  </div>
                                </div>
                              </div>

                              {/* Match Score Badge & Location/Salary Chips */}
                              <div className="flex flex-wrap items-center gap-1.5">
                                <TrackerMatchBadge app={app} row={app.jobId ? jobRows[app.jobId] : undefined} isPro={isPro} signedIn={Boolean(user)} />
                                {app.location && (
                                  <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-[#F1F5F9] text-[#475569] truncate max-w-[140px]">
                                    {app.location}
                                  </span>
                                )}
                                {app.salaryText && (
                                  <span className="text-[11px] font-medium px-2 py-0.5 rounded-full bg-[#DCFCE7] text-[#166534] truncate max-w-[140px]">
                                    {app.salaryText}
                                  </span>
                                )}
                              </div>

                              {/* Applied/updated date 12px #64748B */}
                              <div className="text-[12px] text-[#64748B] flex items-center gap-1">
                                <Clock className="w-3 h-3 shrink-0" />
                                <span>
                                  {app.appliedAt
                                    ? `Applied ${new Date(app.appliedAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`
                                    : `Updated ${new Date(app.updatedAt || app.createdAt).toLocaleDateString("en-US", { month: "short", day: "numeric" })}`}
                                </span>
                              </div>

                              {/* Notes UI: keep as is, restyled with same tokens */}
                              {app.notes && (
                                <div
                                  onClick={() => handleOpenNotes(app)}
                                  className="p-2 bg-[#F8FAFC] rounded-[8px] border border-[#E2E8F0] text-[12px] text-[#475569] line-clamp-2 cursor-pointer hover:bg-white hover:border-[#93C5FD] transition"
                                  title="Click to edit notes"
                                >
                                  <span className="font-semibold text-[#0F172A] mr-1">Note:</span>
                                  {app.notes}
                                </div>
                              )}

                              {/* Actions Bottom Bar */}
                              <div className="pt-2 border-t border-[#E2E8F0] flex items-center justify-between gap-2 min-h-[36px]">
                                <select
                                  value={app.stage}
                                  onChange={(e) => handleStageSelect(app.id, e.target.value as ApplicationStage)}
                                  className="text-[11px] font-medium py-1 px-2 rounded-full border border-[#CBD5E1] bg-[#F8FAFC] text-[#0F172A] focus:outline-none focus:ring-1 focus:ring-[#93C5FD] cursor-pointer"
                                >
                                  {KANBAN_STAGES.map((s) => (
                                    <option key={s.id} value={s.id}>
                                      Move: {s.label}
                                    </option>
                                  ))}
                                </select>

                                <div className="flex items-center gap-1">
                                  <button
                                    type="button"
                                    onClick={() => handleOpenNotes(app)}
                                    className="p-1.5 text-[#94A3B8] hover:text-[#2563EB] transition cursor-pointer min-h-[32px] min-w-[32px] flex items-center justify-center rounded-full hover:bg-[#EFF6FF]"
                                    title="Add/Edit Notes"
                                  >
                                    <FileText className="w-3.5 h-3.5" />
                                  </button>

                                  {sanitizeExternalUrl(app.applyUrl) && (
                                    <a
                                      href={sanitizeExternalUrl(app.applyUrl)!}
                                      target="_blank"
                                      rel="noopener noreferrer"
                                      className="p-1.5 text-[#94A3B8] hover:text-[#2563EB] transition min-h-[32px] min-w-[32px] flex items-center justify-center rounded-full hover:bg-[#EFF6FF]"
                                      title="Open Official Job Page"
                                    >
                                      <ExternalLink className="w-3.5 h-3.5" />
                                    </a>
                                  )}
                                </div>
                              </div>
                            </div>
                          );
                        })
                      )}
                    </div>
                  </div>
                );
              })}
            </div>
          ) : (
            /* View Mode 2: LIST / TABLE VIEW */
            <div className="bg-white rounded-[16px] ring-1 ring-[#E2E8F0] overflow-hidden shadow-none">
              <div className="overflow-x-auto">
                <table className="w-full text-left text-xs sm:text-sm">
                  <thead className="bg-[#F8FAFC] border-b border-[#E2E8F0] text-[#475569] font-semibold uppercase text-[11px] tracking-wider">
                    <tr>
                      <th className="py-3 px-4">Company & Role</th>
                      <th className="py-3 px-4">Stage</th>
                      <th className="py-3 px-4 hidden sm:table-cell">Location & Salary</th>
                      <th className="py-3 px-4 hidden md:table-cell">Date Applied</th>
                      <th className="py-3 px-4">Notes</th>
                      <th className="py-3 px-4 text-right">Actions</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-[#E2E8F0]">
                    {filteredApps.length === 0 ? (
                      <tr>
                        <td colSpan={6} className="py-8 text-center text-[#64748B]">
                          No applications tracked yet. Click "Add application" to add one.
                        </td>
                      </tr>
                    ) : (
                      filteredApps.map((app) => (
                        <tr key={app.id} className="hover:bg-[#F8FAFC] transition-colors">
                          <td className="py-3.5 px-4">
                            <div className="flex items-center gap-2">
                              <span className="font-bold text-[#0F172A]">{liveTitle(app)}</span>
                              <TrackerMatchBadge app={app} row={app.jobId ? jobRows[app.jobId] : undefined} isPro={isPro} signedIn={Boolean(user)} />
                            </div>
                            <div className="text-xs text-[#475569] flex items-center gap-1 mt-0.5">
                              <Building className="w-3 h-3 text-[#64748B]" />
                              <span>{liveCompany(app)}</span>
                            </div>
                          </td>
                          <td className="py-3.5 px-4">
                            <select
                              value={app.stage}
                              onChange={(e) => handleStageSelect(app.id, e.target.value as ApplicationStage)}
                              className="text-xs font-semibold py-1.5 px-2.5 rounded-full border border-[#E2E8F0] bg-white text-[#0F172A] cursor-pointer min-h-[36px]"
                            >
                              {KANBAN_STAGES.map((s) => (
                                <option key={s.id} value={s.id}>
                                  {s.label}
                                </option>
                              ))}
                            </select>
                          </td>
                          <td className="py-3.5 px-4 hidden sm:table-cell text-xs text-[#475569]">
                            <div>
                              {app.compMasked === true && !app.location ? (
                                <span className="filter blur-[3px] select-none" aria-label="Location locked">••••••••••</span>
                              ) : (
                                app.location || "Remote"
                              )}
                            </div>
                            {app.salaryText && (
                              <div className="text-[#166534] font-medium text-xs">
                                {app.salaryText}
                              </div>
                            )}
                          </td>
                          <td className="py-3.5 px-4 hidden md:table-cell text-xs text-[#475569]">
                            {app.appliedAt ? new Date(app.appliedAt).toLocaleDateString() : "—"}
                          </td>
                          <td className="py-3.5 px-4">
                            <button
                              type="button"
                              onClick={() => handleOpenNotes(app)}
                              className="text-xs text-[#475569] hover:text-[#2563EB] flex items-center gap-1 cursor-pointer max-w-[150px] truncate min-h-[36px]"
                            >
                              <FileText className="w-3.5 h-3.5 shrink-0 text-[#94A3B8]" />
                              <span className="truncate">{app.notes || "Add notes..."}</span>
                            </button>
                          </td>
                          <td className="py-3.5 px-4 text-right">
                            <div className="inline-flex items-center gap-2">
                              {sanitizeExternalUrl(app.applyUrl) && (
                                <a
                                  href={sanitizeExternalUrl(app.applyUrl)!}
                                  target="_blank"
                                  rel="noopener noreferrer"
                                  className="p-1.5 text-[#94A3B8] hover:text-[#2563EB] transition min-h-[36px] min-w-[36px] flex items-center justify-center rounded-full hover:bg-[#F1F5F9]"
                                  title="Open Link"
                                >
                                  <ExternalLink className="w-4 h-4" />
                                </a>
                              )}
                              <button
                                type="button"
                                onClick={() => askDelete(app.id)}
                                className="p-1.5 text-[#94A3B8] hover:text-[#DC2626] transition cursor-pointer min-h-[36px] min-w-[36px] flex items-center justify-center rounded-full hover:bg-[#FEE2E2]"
                                title="Delete"
                              >
                                <Trash2 className="w-4 h-4" />
                              </button>
                            </div>
                          </td>
                        </tr>
                      ))
                    )}
                  </tbody>
                </table>
              </div>
            </div>
          )}

          {/* Empty State Banner if no applications */}
          {applications.length === 0 && (
            <div className="bg-white rounded-[16px] p-8 sm:p-12 text-center ring-1 ring-[#E2E8F0] space-y-4 max-w-xl mx-auto shadow-none">
              <div className="w-12 h-12 rounded-full bg-[#EFF6FF] border border-[#BFDBFE] text-[#2563EB] mx-auto flex items-center justify-center">
                <Sparkles className="w-6 h-6" />
              </div>
              <div className="space-y-1">
                <h3 className="text-lg font-bold text-[#0F172A]">Your application pipeline is empty</h3>
                <p className="text-xs sm:text-sm text-[#475569]">
                  Track jobs from the 3D Radar or Job Directory, or click below to manually add an application.
                </p>
              </div>
              <div className="pt-2 flex flex-col sm:flex-row items-center justify-center gap-3">
                <button
                  type="button"
                  onClick={() => setIsAddModalOpen(true)}
                  className="w-full sm:w-auto px-5 py-2.5 min-h-[44px] rounded-full bg-[#2563EB] text-white font-bold text-xs shadow-none hover:bg-[#1D4ED8] transition cursor-pointer"
                >
                  Track First Application
                </button>
                <Link
                  href="/jobs"
                  className="w-full sm:w-auto px-5 py-2.5 min-h-[44px] rounded-full bg-[#F1F5F9] border border-[#E2E8F0] font-bold text-xs text-[#0F172A] hover:bg-[#E2E8F0] transition flex items-center justify-center"
                >
                  Browse Tech Jobs
                </Link>
              </div>
            </div>
          )}

      
      {/* MODAL 1: ADD APPLICATION */}
      {isAddModalOpen && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[rgba(15,23,42,0.6)] backdrop-blur-xs p-4 animate-fadeIn">
          <div className="bg-white rounded-[20px] ring-1 ring-[#E2E8F0] shadow-[0_16px_48px_rgba(15,23,42,0.18)] w-full max-w-md p-6 sm:p-5 space-y-4 sm:space-y-3 text-[#0F172A]">
            <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3">
              <h3 className="text-[16px] font-bold text-[#0F172A] flex items-center gap-2">
                <span>Track Job Application</span>
              </h3>
              <button
                aria-label="Close dialog"
                type="button"
                onClick={() => setIsAddModalOpen(false)}
                className="text-[#94A3B8] hover:text-[#0F172A] p-1 min-h-[36px] min-w-[36px] flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <form onSubmit={handleCreateApplication} className="space-y-4">
              <div>
                <label className="block text-xs font-semibold text-[#0F172A] mb-1">Company Name *</label>
                <input
                  aria-label="Company name"
                  type="text"
                  name="company"
                  value={newCompany}
                  onChange={(e) => {
                    setNewCompany(e.target.value);
                    if (formErrors.company) setFormErrors((prev) => ({ ...prev, company: undefined }));
                  }}
                  placeholder="e.g. Stripe, Airbnb, Datadog"
                  className={`w-full text-xs sm:text-sm px-3.5 py-2.5 min-h-[44px] rounded-[12px] border transition-colors bg-[#F8FAFC] focus:bg-white text-[#0F172A] ${
                    formErrors.company
                      ? "border-[#DC2626] focus:ring-2 focus:ring-[#DC2626] focus:outline-none"
                      : "border-[#CBD5E1] focus:ring-2 focus:ring-[#93C5FD] focus:outline-none"
                  }`}
                />
                {formErrors.company && (
                  <p className="text-xs text-[#DC2626] font-medium mt-1">{formErrors.company}</p>
                )}
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#0F172A] mb-1">Job Title *</label>
                <input
                  aria-label="Job title"
                  type="text"
                  name="title"
                  value={newTitle}
                  onChange={(e) => {
                    setNewTitle(e.target.value);
                    if (formErrors.title) setFormErrors((prev) => ({ ...prev, title: undefined }));
                  }}
                  placeholder="e.g. Senior Full-Stack Engineer"
                  className={`w-full text-xs sm:text-sm px-3.5 py-2.5 min-h-[44px] rounded-[12px] border transition-colors bg-[#F8FAFC] focus:bg-white text-[#0F172A] ${
                    formErrors.title
                      ? "border-[#DC2626] focus:ring-2 focus:ring-[#DC2626] focus:outline-none"
                      : "border-[#CBD5E1] focus:ring-2 focus:ring-[#93C5FD] focus:outline-none"
                  }`}
                />
                {formErrors.title && (
                  <p className="text-xs text-[#DC2626] font-medium mt-1">{formErrors.title}</p>
                )}
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#0F172A] mb-1">Location</label>
                  <input
                    aria-label="Location"
                    type="text"
                    value={newLocation}
                    onChange={(e) => setNewLocation(e.target.value)}
                    placeholder="Remote / City"
                    className="w-full text-xs px-3.5 py-2.5 min-h-[44px] rounded-[12px] border border-[#CBD5E1] bg-[#F8FAFC] focus:bg-white text-[#0F172A] focus:ring-2 focus:ring-[#93C5FD] focus:outline-none"
                  />
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#0F172A] mb-1">Salary Band</label>
                  <input
                    aria-label="Salary band"
                    type="text"
                    value={newSalary}
                    onChange={(e) => setNewSalary(e.target.value)}
                    placeholder="e.g. $140k - $170k"
                    className="w-full text-xs px-3.5 py-2.5 min-h-[44px] rounded-[12px] border border-[#CBD5E1] bg-[#F8FAFC] focus:bg-white text-[#0F172A] focus:ring-2 focus:ring-[#93C5FD] focus:outline-none"
                  />
                </div>
              </div>

              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs font-semibold text-[#0F172A] mb-1">Initial Stage</label>
                  <select
                    value={newStage}
                    onChange={(e) => setNewStage(e.target.value as ApplicationStage)}
                    className="w-full text-xs px-3.5 py-2.5 min-h-[44px] rounded-[12px] border border-[#CBD5E1] bg-[#F8FAFC] text-[#0F172A] focus:ring-2 focus:ring-[#93C5FD] focus:outline-none cursor-pointer"
                  >
                    {KANBAN_STAGES.map((s) => (
                      <option key={s.id} value={s.id}>
                        {s.label}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs font-semibold text-[#0F172A] mb-1">Job Link (URL)</label>
                  <input
                    aria-label="Job link URL"
                    type="url"
                    value={newApplyUrl}
                    onChange={(e) => setNewApplyUrl(e.target.value)}
                    placeholder="https://..."
                    className="w-full text-xs px-3.5 py-2.5 min-h-[44px] rounded-[12px] border border-[#CBD5E1] bg-[#F8FAFC] focus:bg-white text-[#0F172A] focus:ring-2 focus:ring-[#93C5FD] focus:outline-none"
                  />
                </div>
              </div>

              <div>
                <label className="block text-xs font-semibold text-[#0F172A] mb-1">Notes</label>
                <textarea
                  rows={2}
                  value={newNotes}
                  onChange={(e) => setNewNotes(e.target.value)}
                  placeholder="Recruiter contact, interview round info..."
                  className="w-full text-xs p-3 rounded-[12px] border border-[#CBD5E1] bg-[#F8FAFC] focus:bg-white text-[#0F172A] focus:ring-2 focus:ring-[#93C5FD] focus:outline-none resize-none"
                />
              </div>

              <div className="pt-2 flex items-center justify-end gap-3 min-h-[44px]">
                <button
                  type="button"
                  onClick={() => setIsAddModalOpen(false)}
                  className="px-4 py-2 min-h-[40px] text-xs font-semibold text-[#0F172A] bg-[#F1F5F9] hover:bg-[#E2E8F0] rounded-full transition cursor-pointer"
                >
                  Cancel
                </button>
                <button
                  type="submit"
                  className="px-5 py-2 min-h-[40px] text-xs font-bold bg-[#2563EB] text-white hover:bg-[#1D4ED8] rounded-full shadow-none transition cursor-pointer focus:outline-none focus:ring-2 focus:ring-[#93C5FD]"
                >
                  Save Application
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* MODAL 2: NOTES EDITOR */}
      {activeNotesApp && (
        <div className="fixed inset-0 z-50 flex items-center justify-center bg-[rgba(15,23,42,0.6)] backdrop-blur-xs p-4 animate-fadeIn">
          <div className="bg-white rounded-[20px] ring-1 ring-[#E2E8F0] shadow-[0_16px_48px_rgba(15,23,42,0.18)] w-full max-w-md p-6 sm:p-5 space-y-4 sm:space-y-3 text-[#0F172A]">
            <div className="flex items-center justify-between border-b border-[#E2E8F0] pb-3">
              <div>
                <h3 className="text-base font-bold text-[#0F172A]">
                  {activeNotesApp.company} Notes
                </h3>
                <p className="text-xs text-[#475569]">{liveTitle(activeNotesApp)}</p>
              </div>
              <button
                aria-label="Close notes"
                type="button"
                onClick={() => setActiveNotesApp(null)}
                className="text-[#94A3B8] hover:text-[#0F172A] p-1 min-h-[36px] min-w-[36px] flex items-center justify-center"
              >
                <X className="w-5 h-5" />
              </button>
            </div>

            <div className="space-y-2">
              <label className="block text-xs font-medium text-[#475569]">
                Round notes, interviewer names, follow-up dates:
              </label>
              <textarea
                rows={5}
                value={notesDraft}
                onChange={(e) => setNotesDraft(e.target.value)}
                placeholder="e.g. Chat with hiring manager scheduled for Thursday 2pm. Mentioned Go and Kubernetes architecture..."
                className="w-full text-xs sm:text-sm p-3 rounded-[12px] border border-[#CBD5E1] bg-[#F8FAFC] focus:bg-white text-[#0F172A] focus:ring-2 focus:ring-[#93C5FD] focus:outline-none resize-none"
              />
            </div>

            <div className="pt-2 flex items-center justify-end gap-3 min-h-[44px]">
              <button
                type="button"
                onClick={() => setActiveNotesApp(null)}
                className="px-4 py-2 min-h-[40px] text-xs font-semibold text-[#0F172A] bg-[#F1F5F9] hover:bg-[#E2E8F0] rounded-full transition"
              >
                Cancel
              </button>
              <button
                type="button"
                onClick={handleSaveNotes}
                className="px-5 py-2 min-h-[40px] text-xs font-bold bg-[#2563EB] text-white hover:bg-[#1D4ED8] rounded-full shadow-none transition focus:outline-none focus:ring-2 focus:ring-[#93C5FD]"
              >
                Save Notes
              </button>
            </div>
          </div>
        </div>
      )}

      <ConfirmDialog
        open={confirmingDeleteId !== null}
        testId="confirm-remove-application"
        title="Remove this application?"
        message="Remove this application from tracker?"
        confirmLabel="Remove"
        destructive
        onCancel={() => setConfirmingDeleteId(null)}
        onConfirm={() => {
          const id = confirmingDeleteId;
          setConfirmingDeleteId(null);
          if (id) void handleDelete(id);
        }}
      />
    </LoggedInAppShell>
  );
}
