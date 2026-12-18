import { TrackedApplication, ApplicationStage } from "./types";
import { createClient } from "../supabase/client";
import { sanitizeTrackerApplicationRecord, stripHtmlAndExecutableMarkup } from "../security/xss";

import { createLogger } from "@/lib/observability/logger";

const log = createLogger({ context: { module: "tracker/storage" } });

export const GUEST_STORAGE_KEY = "careermonke_applications_guest";
export const LEGACY_STORAGE_KEY = "careermonke_applications_tracker";
export const LEGACY_FALLBACK_KEY = "careermonke_applications";

export function getScopedTrackerStorageKey(userId?: string | null): string {
  if (userId && userId.trim()) {
    return `careermonke_applications_${userId.trim()}`;
  }
  return GUEST_STORAGE_KEY;
}

export function generateUUID(): string {
  if (typeof crypto !== "undefined" && typeof crypto.randomUUID === "function") return crypto.randomUUID();
  if (typeof crypto !== "undefined" && typeof crypto.getRandomValues === "function") {
    const b = new Uint8Array(16); crypto.getRandomValues(b);
    b[6] = (b[6] & 0x0f) | 0x40; b[8] = (b[8] & 0x3f) | 0x80;
    const h = Array.from(b, (x) => x.toString(16).padStart(2, "0")).join("");
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20)}`;
  }
  throw new Error("CSPRNG crypto is not available in current runtime environment");
}

function isValidUUID(str?: string | null): boolean {
  if (!str) return false;
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(str);
}

// In-memory state tracking active owner, generation tokens, and caches
let activeTrackerOwnerId: string | null = null;
let activeTrackerGenToken = 0;
let cachedApplications: { data: TrackedApplication[]; timestamp: number; ownerId: string | null; token: number } | null = null;
let inFlightApplicationsPromise: { promise: Promise<TrackedApplicationsRead>; ownerId: string | null; token: number } | null = null;

/**
 * The tracker's answer, with the one thing an array cannot carry: whether the server read actually happened.
 *
 * A failed or timed-out read used to return the local copy alone, so an account whose applications exist only on the
 * server was handed an empty array - the page drew an empty board, which reads as "you have applied to nothing". The
 * page has a failure state for this ("Unable to Load Tracker Pipeline", with Retry); it was unreachable because the
 * read never failed out loud (18 Dec, the "no applied jobs" half of the owner's 10 Dec list).
 *
 * `apps` is unchanged in meaning: whatever can honestly be shown. `readFailed` says the server answer is missing, so a
 * caller can tell "nothing tracked" from "we could not ask".
 */
export type TrackedApplicationsRead = { apps: TrackedApplication[]; readFailed: boolean };

const APPS_CACHE_TTL_MS = 30000; // 30 seconds memoization to prevent duplicate queries

/**
 * Completely clears in-memory state and invalidates any in-flight asynchronous operations
 * on user sign-out or account switch.
 */
export function clearTrackerMemoryState(): void {
  activeTrackerOwnerId = null;
  activeTrackerGenToken++;
  cachedApplications = null;
  inFlightApplicationsPromise = null;
}

export function invalidateTrackedApplicationsCache(): void {
  cachedApplications = null;
  inFlightApplicationsPromise = null;
}

/**
 * Loads applications from user-scoped localStorage, then fetches & syncs with Supabase if logged in.
 * Memoized and deduplicated by active user to prevent cross-account contamination.
 * Unowned legacy applications lists are strictly isolated and never read, merged, or uploaded.
 */
export async function readTrackedApplications(userId?: string | null): Promise<TrackedApplicationsRead> {
  let resolvedUserId = userId;
  if (resolvedUserId === undefined && typeof window !== "undefined") {
    try {
      const supabase = createClient();
      const { data: { session } } = await supabase.auth.getSession();
      if (session?.user) {
        resolvedUserId = session.user.id;
      }
    } catch {}
  }

  // If still undefined and an active owner was previously established, maintain it:
  if (resolvedUserId === undefined && activeTrackerOwnerId !== null) {
    resolvedUserId = activeTrackerOwnerId;
  }

  const currentOwnerId = resolvedUserId ? resolvedUserId.trim() : null;

  // Detect account switch or first initialization:
  if (activeTrackerOwnerId !== currentOwnerId) {
    activeTrackerOwnerId = currentOwnerId;
    activeTrackerGenToken++;
    cachedApplications = null;
    inFlightApplicationsPromise = null;
  }

  const currentToken = activeTrackerGenToken;
  const now = Date.now();

  if (
    cachedApplications &&
    cachedApplications.ownerId === currentOwnerId &&
    cachedApplications.token === currentToken &&
    now - cachedApplications.timestamp < APPS_CACHE_TTL_MS
  ) {
    return { apps: cachedApplications.data, readFailed: false };
  }

  if (
    inFlightApplicationsPromise &&
    inFlightApplicationsPromise.ownerId === currentOwnerId &&
    inFlightApplicationsPromise.token === currentToken
  ) {
    return inFlightApplicationsPromise.promise;
  }

  const fetchPromise = (async (): Promise<TrackedApplicationsRead> => {
    // A remote read that fails is not an answer that the reader has no applications; this flag is how the two are told
    // apart when the answer is handed back.
    let remoteReadFailed = false;
    try {
      let localApps: TrackedApplication[] = [];
      const storageKey = getScopedTrackerStorageKey(currentOwnerId);

      if (typeof window !== "undefined") {
        try {
          const stored = localStorage.getItem(storageKey);
          if (stored) {
            localApps = JSON.parse(stored);
          }
        } catch (e) {
          log.warn("Failed to load local tracker applications", { error: e });
        }
      }

      if (currentOwnerId) {
        try {
          const supabase = createClient();
          const queryPromise = supabase
            .from("applications")
            // Named columns, not "*": this read builds a TrackedApplication from exactly these fields, so a full row
            // costs bytes the caller throws away (Database sheet rank 73). A column added to the table later is not
            // silently carried into the tracker until it is added here and to the mapper below.
            .select(
              "id, job_id, company, title, location, salary_text, comp_masked, apply_url, stage, notes, applied_at, follow_up_at, created_at, updated_at"
            )
            .eq("user_id", currentOwnerId)
            .order("updated_at", { ascending: false });

          const timeoutPromise = new Promise<{ data: null; error: Error }>((resolve) =>
            setTimeout(() => resolve({ data: null, error: new Error("Applications query timeout") }), 4000)
          );

          const { data, error } = await Promise.race([queryPromise, timeoutPromise]);

          // The timeout sentinel above resolves as an error, so this is where a slow read lands too.
          if (error) remoteReadFailed = true;

          // Stale check: if user switched while query was in-flight, discard immediately!
          if (activeTrackerGenToken !== currentToken || activeTrackerOwnerId !== currentOwnerId) {
            return { apps: [], readFailed: false };
          }

          if (!error && data && data.length > 0) {
            const remoteApps: TrackedApplication[] = data.map((row: any) => ({
              id: row.id,
              jobId: row.job_id,
              company: row.company,
              title: row.title,
              location: row.location,
              salaryText: row.salary_text,
              compMasked: row.comp_masked === true,
              applyUrl: row.apply_url,
              stage: row.stage as ApplicationStage,
              notes: row.notes,
              appliedAt: row.applied_at,
              followUpAt: row.follow_up_at,
              createdAt: row.created_at,
              updatedAt: row.updated_at,
            }));

            // Merge local apps for THIS OWNER ONLY with remote apps
            const mergedMap = new Map<string, TrackedApplication>();
            localApps.forEach((a) => mergedMap.set(a.id, a));
            remoteApps.forEach((remote) => {
              const local = mergedMap.get(remote.id);
              mergedMap.set(remote.id, {
                ...remote,
                jobId: remote.jobId || local?.jobId,
              });
            });

            const finalApps = Array.from(mergedMap.values());
            saveToLocalStorage(finalApps, currentOwnerId);
            cachedApplications = { data: finalApps, timestamp: Date.now(), ownerId: currentOwnerId, token: currentToken };
            return { apps: finalApps, readFailed: false };
          }
        } catch (err) {
          // Offline or error: recorded, not assumed to mean "no applications" (see TrackedApplicationsRead).
          remoteReadFailed = true;
        }
      }

      // Stale check before returning local apps
      if (activeTrackerGenToken !== currentToken || activeTrackerOwnerId !== currentOwnerId) {
        return { apps: [], readFailed: false };
      }

      cachedApplications = { data: localApps, timestamp: Date.now(), ownerId: currentOwnerId, token: currentToken };
      return { apps: localApps, readFailed: remoteReadFailed };
    } finally {
      if (inFlightApplicationsPromise?.token === currentToken) {
        inFlightApplicationsPromise = null;
      }
    }
  })();

  inFlightApplicationsPromise = { promise: fetchPromise, ownerId: currentOwnerId, token: currentToken };
  return fetchPromise;
}

/**
 * The applications alone, for every caller that mutates or displays them and must never fail on a read.
 *
 * The five mutation helpers in this file await this one, and so do the jobs page and the settings page: turning a failed
 * read into a rejection there would turn it into a failed "Add application" in exactly the window where the local path
 * works today. The tracker page is the one surface that needs to know the difference, and it reads
 * readTrackedApplications instead.
 */
export async function getTrackedApplications(userId?: string | null): Promise<TrackedApplication[]> {
  const read = await readTrackedApplications(userId);
  return read.apps;
}

/**
 * Saves applications to owner-scoped local storage
 */
function saveToLocalStorage(apps: TrackedApplication[], ownerId?: string | null) {
  const targetOwnerId = ownerId !== undefined ? (ownerId?.trim() || null) : activeTrackerOwnerId;
  const storageKey = getScopedTrackerStorageKey(targetOwnerId);
  invalidateTrackedApplicationsCache();
  cachedApplications = {
    data: apps,
    timestamp: Date.now(),
    ownerId: targetOwnerId,
    token: activeTrackerGenToken,
  };

  if (typeof window !== "undefined") {
    try {
      localStorage.setItem(storageKey, JSON.stringify(apps));
      window.dispatchEvent(new Event("careermonke_tracker_updated"));
    } catch (e) {
      log.warn("Failed to save applications locally", { error: e });
    }
  }
}

function extractJobId(entity: { jobId?: string | null; id?: string | null; stage?: string }): string | undefined {
  if (entity.jobId?.trim()) return entity.jobId.trim();
  if (!entity.stage && entity.id?.trim()) return entity.id.trim();
  return undefined;
}

/**
 * Matches a tracked application against a target job or application record.
 * When BOTH records have non-empty job IDs, compares IDs only.
 * Company and title fallback is only used if at least one record lacks a job ID.
 */
export function isMatchingTrackerJob(
  app: { jobId?: string | null; id?: string | null; stage?: string; company?: string | null; title?: string | null },
  target: { jobId?: string | null; id?: string | null; stage?: string; company?: string | null; title?: string | null }
): boolean {
  const appJobId = extractJobId(app);
  const targetJobId = extractJobId(target);

  // When BOTH records have non-empty job IDs, compare IDs ONLY:
  if (appJobId && targetJobId) {
    return appJobId === targetJobId;
  }

  // Fallback to company and title ONLY if at least one record lacks a job ID:
  if (app.company && target.company && app.title && target.title) {
    return (
      app.company.trim().toLowerCase() === target.company.trim().toLowerCase() &&
      app.title.trim().toLowerCase() === target.title.trim().toLowerCase()
    );
  }

  return false;
}

/**
 * Adds a new job to the tracker
 */
export async function addApplicationToTracker(
  app: Omit<TrackedApplication, "id" | "createdAt" | "updatedAt">,
  userId?: string
): Promise<TrackedApplication> {
  const currentOwner = userId?.trim() || activeTrackerOwnerId;
  const writeToken = activeTrackerGenToken;
  const appId = generateUUID();
  const sanitizedInput = sanitizeTrackerApplicationRecord(app);
  const newApp: TrackedApplication = {
    ...sanitizedInput,
    id: appId,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const current = await getTrackedApplications(currentOwner);
  if (activeTrackerGenToken !== writeToken) {
    return newApp;
  }

  // Check if job already tracked using strict ID matching when available
  const existingIdx = current.findIndex((a) => isMatchingTrackerJob(a, app));

  let targetApp: TrackedApplication;
  let updatedList: TrackedApplication[];
  if (existingIdx >= 0) {
    const existing = current[existingIdx];
    // Preserve existing ID, createdAt, notes (if not explicitly updated), and existing appliedAt/followUpAt
    targetApp = {
      ...existing,
      stage: app.stage,
      notes: app.notes !== undefined && app.notes !== "" ? app.notes : existing.notes,
      appliedAt: app.stage === "applied" ? (existing.appliedAt || new Date().toISOString()) : existing.appliedAt,
      followUpAt: app.followUpAt !== undefined ? app.followUpAt : existing.followUpAt,
      updatedAt: new Date().toISOString(),
    };
    current[existingIdx] = targetApp;
    updatedList = current;
  } else {
    targetApp = newApp;
    updatedList = [newApp, ...current];
  }

  saveToLocalStorage(updatedList, currentOwner);

  // Sync to Supabase in background
  try {
    const supabase = createClient();
    const { data: { session } } = await supabase.auth.getSession();
    const user = session?.user || (await supabase.auth.getUser()).data.user;
    if (user && user.id === currentOwner && activeTrackerGenToken === writeToken) {
      const dbJobId = isValidUUID(targetApp.jobId) ? targetApp.jobId : null;
      const { error } = await supabase.from("applications").upsert({
        id: targetApp.id,
        user_id: user.id,
        job_id: dbJobId,
        company: targetApp.company,
        title: targetApp.title,
        location: targetApp.location || null,
        salary_text: targetApp.salaryText || null,
        comp_masked: targetApp.compMasked === true,
        apply_url: targetApp.applyUrl || null,
        stage: targetApp.stage,
        notes: targetApp.notes || null,
        applied_at: targetApp.appliedAt || null,
        follow_up_at: targetApp.followUpAt || null,
        updated_at: targetApp.updatedAt,
      });
      if (error) {
        log.warn("Failed to sync application to Supabase:", { error: error });
      }
    }
  } catch (e) {}

  return targetApp;
}

/**
 * Updates stage for an application
 */
export async function updateApplicationStage(id: string, stage: ApplicationStage, userId?: string) {
  const currentOwner = userId?.trim() || activeTrackerOwnerId;
  const writeToken = activeTrackerGenToken;
  const current = await getTrackedApplications(currentOwner);
  if (activeTrackerGenToken !== writeToken) return;

  const target = current.find((a) => a.id === id);
  if (!target) return;

  target.stage = stage;
  target.updatedAt = new Date().toISOString();
  if (stage === "applied" && !target.appliedAt) {
    target.appliedAt = new Date().toISOString();
  }

  saveToLocalStorage(current, currentOwner);

  // Supabase sync
  try {
    const supabase = createClient();
    const { data: { session } } = await supabase.auth.getSession();
    const user = session?.user;
    if (user && user.id === currentOwner && activeTrackerGenToken === writeToken) {
      await supabase
        .from("applications")
        .update({
          stage,
          applied_at: target.appliedAt || null,
          updated_at: target.updatedAt,
        })
        .eq("id", id)
        .eq("user_id", user.id);
    }
  } catch (e) {}
}

/**
 * Updates notes for an application
 */
export async function updateApplicationNotes(id: string, notes: string, followUpAt?: string, userId?: string) {
  const currentOwner = userId?.trim() || activeTrackerOwnerId;
  const writeToken = activeTrackerGenToken;
  const current = await getTrackedApplications(currentOwner);
  if (activeTrackerGenToken !== writeToken) return;

  const target = current.find((a) => a.id === id);
  if (!target) return;

  target.notes = notes;
  if (followUpAt !== undefined) target.followUpAt = followUpAt;
  target.updatedAt = new Date().toISOString();

  saveToLocalStorage(current, currentOwner);

  try {
    const supabase = createClient();
    const { data: { session } } = await supabase.auth.getSession();
    const user = session?.user;
    if (user && user.id === currentOwner && activeTrackerGenToken === writeToken) {
      await supabase
        .from("applications")
        .update({
          notes,
          follow_up_at: target.followUpAt || null,
          updated_at: target.updatedAt,
        })
        .eq("id", id)
        .eq("user_id", user.id);
    }
  } catch (e) {}
}

/**
 * Deletes an application from the tracker
 */
export async function deleteApplicationFromTracker(id: string, userId?: string) {
  const currentOwner = userId?.trim() || activeTrackerOwnerId;
  const writeToken = activeTrackerGenToken;
  const current = await getTrackedApplications(currentOwner);
  if (activeTrackerGenToken !== writeToken) return;

  const filtered = current.filter((a) => a.id !== id);
  saveToLocalStorage(filtered, currentOwner);

  try {
    const supabase = createClient();
    const { data: { session } } = await supabase.auth.getSession();
    const user = session?.user;
    if (user && user.id === currentOwner && activeTrackerGenToken === writeToken) {
      await supabase
        .from("applications")
        .delete()
        .eq("id", id)
        .eq("user_id", user.id);
    }
  } catch (e) {}
}

/**
 * Removes an application from the tracker by jobId or id
 */
export async function removeApplicationFromTracker(jobIdOrId: string, userId?: string) {
  const currentOwner = userId?.trim() || activeTrackerOwnerId;
  const writeToken = activeTrackerGenToken;
  const current = await getTrackedApplications(currentOwner);
  if (activeTrackerGenToken !== writeToken) return;

  const target = current.find((a) => a.jobId === jobIdOrId || a.id === jobIdOrId);
  const filtered = current.filter((a) => a.jobId !== jobIdOrId && a.id !== jobIdOrId);

  saveToLocalStorage(filtered, currentOwner);

  try {
    const supabase = createClient();
    const { data: { session } } = await supabase.auth.getSession();
    const user = session?.user;
    if (user && target && user.id === currentOwner && activeTrackerGenToken === writeToken) {
      await supabase
        .from("applications")
        .delete()
        .eq("id", target.id)
        .eq("user_id", user.id);
    }
  } catch (e) {}
}

/**
 * Quick helper to track a job in 1 click
 */
export async function quickTrackJob(
  job: {
    id?: string;
    title: string;
    company: string;
    location?: string;
    salary_text?: string;
    apply_url?: string;
  },
  stage: ApplicationStage = "saved"
): Promise<TrackedApplication> {
  return addApplicationToTracker({
    jobId: job.id,
    company: job.company,
    title: job.title,
    location: job.location,
    salaryText: job.salary_text,
    applyUrl: job.apply_url,
    stage,
    notes: "",
    appliedAt: stage === "applied" ? new Date().toISOString() : undefined,
  });
}
