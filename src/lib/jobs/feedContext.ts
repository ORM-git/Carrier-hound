import type { User } from "@supabase/supabase-js";
import type { CandidateProfile } from "@/lib/resume/types";
import type { UserPreferences } from "@/lib/auth/types";
import type { TrackedApplication } from "@/lib/tracker/types";

/**
 * The jobs feed is gated on the account context: no page-1 request is issued until the context settles
 * (src/app/jobs/page.tsx, the feed effect). That gate had no overall deadline of its own. Every read inside
 * it is individually bounded except preferences, and the subscription read alone may take 10 s, so on a
 * saturated database the gate could sit open past any wait a user will make - the page showed skeletons with
 * no request in flight at all. This module owns the gate: one deadline around the whole load, and it always
 * resolves ready.
 */
export const FEED_CONTEXT_DEADLINE_MS = 6000;

export interface FeedContextReads {
  getAuthUser: () => Promise<User | null>;
  getProAccessStatus: () => Promise<{ isPro?: boolean; isDefinitive?: boolean } | null>;
  getCandidateProfile: () => Promise<CandidateProfile | null>;
  getTrackedApplications: (userId: string) => Promise<TrackedApplication[]>;
  getUserPreferencesWithDeadline: (userId: string) => Promise<UserPreferences | null>;
}

export interface FeedContext {
  user: User | null;
  isPro: boolean;
  isProDefinitive: boolean;
  candidate: CandidateProfile | null;
  resumeState: "confirmed" | "unconfirmed" | "none";
  applications: TrackedApplication[];
  preferences: UserPreferences | null;
}

export interface FeedContextResult {
  /** Always safe to apply: whatever had arrived when the load settled or the deadline fired. */
  context: FeedContext;
  /** True when the deadline fired before every read settled. */
  timedOut: boolean;
  /** The tracker read's rows if they land after the deadline. Never rejects, resolves null when there are none. */
  lateApplications: Promise<TrackedApplication[] | null>;
  /** Preferences if they land after the deadline. Never rejects, resolves null when there are none. */
  latePreferences: Promise<UserPreferences | null>;
}

export const EMPTY_FEED_CONTEXT: FeedContext = {
  user: null,
  isPro: false,
  isProDefinitive: false,
  candidate: null,
  resumeState: "none",
  applications: [],
  preferences: null,
};

export async function loadFeedContext(
  reads: FeedContextReads,
  deadlineMs: number = FEED_CONTEXT_DEADLINE_MS
): Promise<FeedContextResult> {
  // Filled in as each stage lands, so a deadline that fires mid-load still returns real partial state.
  const partial: FeedContext = { ...EMPTY_FEED_CONTEXT };

  let settleLateApplications: (apps: TrackedApplication[] | null) => void = () => {};
  const lateApplications = new Promise<TrackedApplication[] | null>((resolve) => {
    settleLateApplications = resolve;
  });
  let settleLatePreferences: (prefs: UserPreferences | null) => void = () => {};
  const latePreferences = new Promise<UserPreferences | null>((resolve) => {
    settleLatePreferences = resolve;
  });

  const load = (async () => {
    // allSettled: a slow or failing Pro/profile read must never strand the signed-in state.
    const [authResult, proResult, candidateResult] = await Promise.allSettled([
      reads.getAuthUser(),
      reads.getProAccessStatus(),
      reads.getCandidateProfile(),
    ]);
    const user = authResult.status === "fulfilled" ? authResult.value : null;
    const proRes = proResult.status === "fulfilled" ? proResult.value : null;
    const cp = candidateResult.status === "fulfilled" ? candidateResult.value : null;
    partial.user = user;
    partial.isPro = Boolean(proRes?.isPro);
    partial.isProDefinitive = Boolean(proRes?.isDefinitive);
    partial.candidate = cp && cp.confirmedAt ? cp : null;
    partial.resumeState = cp?.confirmedAt ? "confirmed" : cp ? "unconfirmed" : "none";

    if (!user) {
      settleLateApplications(null);
      settleLatePreferences(null);
      return;
    }
    // Preferences land beside the tracker so the feed query key changes once (one page-1 request) instead of
    // again when they arrive later. Neither read may reject out of here.
    const [apps, prefs] = await Promise.all([
      reads.getTrackedApplications(user.id).catch(() => [] as TrackedApplication[]),
      reads.getUserPreferencesWithDeadline(user.id).catch(() => null),
    ]);
    partial.applications = apps;
    partial.preferences = prefs;
    settleLateApplications(apps);
    settleLatePreferences(prefs);
  })().catch(() => {
    settleLateApplications(null);
    settleLatePreferences(null);
  });

  let timer: ReturnType<typeof setTimeout> | undefined;
  const deadline = new Promise<"deadline">((resolve) => {
    timer = setTimeout(() => resolve("deadline"), deadlineMs);
  });
  try {
    const outcome = await Promise.race([load.then(() => "loaded" as const), deadline]);
    return { context: { ...partial }, timedOut: outcome === "deadline", lateApplications, latePreferences };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * Whether late preferences must be applied after the deadline fired. Applying them changes the feed query key,
 * which costs one more page-1 request; that is worth paying only when the feed is currently running WITHOUT the
 * user's saved filters, because showing jobs that are not their search is a wrong answer, not a slow one. When
 * the late value matches what the feed already used, the key does not change and no second request fires.
 */
export function feedPreferencesChanged(
  used: UserPreferences | null | undefined,
  late: UserPreferences | null | undefined
): boolean {
  return (late?.updatedAt ?? null) !== (used?.updatedAt ?? null);
}
