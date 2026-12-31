/**
 * src/lib/auth/onboarding.ts
 *
 * Single Canonical Evaluator for Account Onboarding Completion across:
 * - Middleware (src/middleware.ts)
 * - Onboarding page (src/app/onboarding/page.tsx)
 *
 * Rules (matching migration 20261114b_profiles_onboarding_completed_at.sql exactly):
 * 1. public.profiles:
 *    - profiles.onboarding_completed_at IS NOT NULL -> completed.
 *    - Substantive legacy profile: trimmed non-empty full_name OR non-empty target_roles array -> completed.
 * 2. public.candidate_profiles:
 *    - confirmed_at IS NOT NULL -> completed.
 *    - Non-empty skills array -> completed.
 *    - Trimmed non-empty raw_resume_text -> completed.
 *    - Non-empty experience_json array (length > 0) -> completed.
 * 3. public.user_preferences:
 *    - STRICT: onboarding_completed === true -> completed.
 *    - A partial answer (roles saved with onboardingCompleted=false) must NOT count as completed.
 * 4. public.onboarding_resume_uploads / onboarding_resume_profiles:
 *    - A resume file on record from onboarding Step 2 -> completed, whichever store the file is recorded in.
 *      Someone who uploaded and closed the tab before Finish has done the work; sending them back to the
 *      start of onboarding is the bug this closes.
 *
 * 5. Brand new accounts (no profile, no resume, no preferences) -> false (shows onboarding).
 *
 * 6. Soft-deleted candidate_profiles / user_preferences rows never count, and the check never writes.
 *
 * Error Handling:
 * - Supabase errors in markAccountOnboardingCompleted are handled and surfaced (thrown)
 *   so callers only treat completion as persisted when the write actually succeeded.
 */

import type { SupabaseClient } from "@supabase/supabase-js";
import { createLogger } from "@/lib/observability/logger";
import { getValidReturnUrl } from "./returnTo";
import { presenceFromRows } from "@/lib/resume/presenceRules";
import { onboardingStateFromSignals, type AccountOnboardingState } from "./onboardingSignals";

const log = createLogger({ context: { module: "auth/onboarding" } });

/**
 * Set once a client proves it cannot read the tombstone table, so one page load asks at most once.
 *
 * Module-level state, so it is shared by every caller in the process. That is only safe because every server caller
 * passes a client that can read the table: the middleware and /api/account/status both use the admin client, and those
 * are the paths that decide a user's access. If a server caller ever passed a user-scoped client instead, its 42501
 * would set this flag and every later check in that process would skip the probe, so a real tombstone would read as
 * absent and a deleted account would look live. That failure is silent: no warning, no error, just the wrong answer.
 * A new server caller must pass the admin client, or pass readTombstones: false if it does not need the check.
 */
let tombstoneProbeDenied = false;

/**
 * Missing `deleted_at` (pre-20261106h schema) is the only error that falls back to an unfiltered read.
 * Without that column the deletion handler hard-deletes instead of soft-deleting, so no row can be a
 * soft-deleted one; any other error is not treated as completion.
 */
function isMissingDeletedAtColumn(error: any): boolean {
  if (!error) return false;
  const msg = String(error.message || "").toLowerCase();
  return (error.code === "42703" || error.code === "PGRST204") && msg.includes("deleted_at");
}

/** Reads one live (not soft-deleted) row for a table that has a `deleted_at` column. */
async function selectLiveRow(supabase: any, table: string, columns: string, userId: string): Promise<any | null> {
  const filtered = await supabase
    .from(table)
    .select(`${columns}, deleted_at`)
    .eq("user_id", userId)
    .is("deleted_at", null)
    .maybeSingle();
  if (!filtered.error) {
    return filtered.data && !filtered.data.deleted_at ? filtered.data : null;
  }
  if (!isMissingDeletedAtColumn(filtered.error)) {
    log.warn(`Error querying ${table} for onboarding check`, { code: filtered.error.code });
    return null;
  }
  const legacy = await supabase.from(table).select(columns).eq("user_id", userId).maybeSingle();
  if (legacy.error || !legacy.data || legacy.data.deleted_at) return null;
  return legacy.data;
}

/**
 * Read-only: never writes completion (it runs during sign-in), and soft-deleted rows of a deleted or
 * partially deleted account never count. public.profiles has no deleted_at column (migration 20261114b);
 * the deletion handler removes the profiles row before any soft delete, so a stale marker cannot survive.
 */
export type { AccountOnboardingState };

/**
 * The one evaluator, with the certainty of its answer kept.
 *
 * "incomplete" means every source was read and none of them shows a finished profile.
 * "unknown" means at least one read failed, so the account may well be finished and we cannot say.
 * A gate must fail open on "unknown" (owner rule: fail open, never a 503), which is why a bare boolean
 * is not enough for the /jobs gate - see src/middleware.ts.
 */
export async function evaluateAccountOnboarding(
  supabase: SupabaseClient | any,
  userId: string,
  options: { readTombstones?: boolean } = {}
): Promise<AccountOnboardingState> {
  if (!supabase || !userId || typeof userId !== "string") {
    return "incomplete";
  }

  let uncertain = false;

  // A deletion attempt is a durable recovery marker. Keep the surviving identity out of the
  // ordinary completed-account flow until its owner resolves the interrupted deletion.
  //
  // Only a privileged client can read public.deleted_account_tombstones: migration 20261106h revokes it from anon
  // and authenticated, because each row names a real user whose account is being deleted. A user-scoped client is
  // asked at most once per page load, never once per call, and never warns: after the first 42501 this context stops
  // asking and relies on server authority (the middleware and /api/account/status, both on the admin client).
  // Callers that know they hold a user client pass readTombstones: false and skip the round trip entirely.
  if (options.readTombstones !== false && !tombstoneProbeDenied) {
    try {
      const { data: tombstone, error } = await supabase
        .from("deleted_account_tombstones")
        .select("user_id")
        .eq("user_id", userId)
        .is("purged_at", null)
        .maybeSingle();
      if (error) {
        if (error.code === "42501") {
          tombstoneProbeDenied = true;
          log.debug("Tombstone probe unavailable to this client (42501); relying on server authority");
        } else if (!isMissingTombstoneTable(error)) {
          log.warn("Unable to verify account deletion state", { code: error.code });
          uncertain = true;
        }
      } else if (tombstone) {
        return "incomplete";
      }
    } catch (err) {
      log.warn("Unable to verify account deletion state", { error: err });
      uncertain = true;
    }
  }

  // 0. public.user_preferences (live rows only). Read FIRST, because it decides what the rest is worth.
  //
  // Measured 16-25 Dec 2026: 12 of 17 accounts created after the payment-first funnel shipped had a resume and no
  // preferences row, and every one of them was served the real feed. The feed is built from this row - roles are its
  // relevance predicate, country/country_code are its bound - so with no row it fell through to the newest 500 jobs
  // corpus-wide, scored against a resume, every card on the 35 display floor. A resume, a legacy name or a stored
  // parse is onboarding WORK; it is not the preferences the feed needs. So this row is a precondition for every leg
  // below, not one more signal beside them.
  let preferencesRow: any = null;
  let preferencesReadFailed = false;
  try {
    const { data, error } = await supabase
      .from("user_preferences")
      .select("user_id, onboarding_completed, roles, deleted_at")
      .eq("user_id", userId)
      .is("deleted_at", null)
      .maybeSingle();
    if (error && isMissingDeletedAtColumn(error)) {
      const legacy = await supabase
        .from("user_preferences")
        .select("user_id, onboarding_completed, roles")
        .eq("user_id", userId)
        .maybeSingle();
      if (legacy.error) preferencesReadFailed = true;
      else preferencesRow = legacy.data && !legacy.data.deleted_at ? legacy.data : null;
    } else if (error) {
      preferencesReadFailed = true;
    } else {
      preferencesRow = data && !data.deleted_at ? data : null;
    }
  } catch (err) {
    log.warn("Error querying user_preferences for onboarding check", { error: err });
    preferencesReadFailed = true;
  }
  if (preferencesReadFailed) uncertain = true;

  // A row is not enough on its own: the completion marker writes one carrying user_id, onboarding_completed and
  // updated_at and nothing else (markAccountOnboardingCompleted), and an account holding only that has no roles for
  // the feed to rank with - the same broken feed by another route.
  const hasFeedPreferences = Boolean(
    preferencesRow && Array.isArray(preferencesRow.roles) && preferencesRow.roles.length > 0
  );
  const preferencesCompleted = preferencesRow?.onboarding_completed === true;

  // 1. public.profiles (no deleted_at column)
  let profileCompleted = false;
  try {
    const { data: profile, error } = await supabase
      .from("profiles")
      .select("user_id, onboarding_completed_at, full_name, target_roles")
      .eq("user_id", userId)
      .maybeSingle();

    if (error) {
      log.warn("Error querying profiles for onboarding check", { code: error.code });
      uncertain = true;
    } else if (profile) {
      const hasSubstantiveProfile = Boolean(
        (profile.full_name && String(profile.full_name).trim().length > 0) ||
          (Array.isArray(profile.target_roles) && profile.target_roles.length > 0)
      );
      profileCompleted = Boolean(profile.onboarding_completed_at) || hasSubstantiveProfile;
    }
  } catch (err) {
    log.warn("Error querying profiles for onboarding check", { error: err });
    uncertain = true;
  }

  // 2. public.candidate_profiles (live rows only)
  let candidateCompleted = false;
  try {
    const candidate = await selectLiveRow(
      supabase,
      "candidate_profiles",
      "user_id, confirmed_at, skills, raw_resume_text, experience_json",
      userId
    );
    if (candidate) {
      candidateCompleted = Boolean(
        candidate.confirmed_at ||
          (Array.isArray(candidate.skills) && candidate.skills.length > 0) ||
          (candidate.raw_resume_text && String(candidate.raw_resume_text).trim().length > 0) ||
          (Array.isArray(candidate.experience_json) && candidate.experience_json.length > 0)
      );
    }
  } catch (err) {
    log.warn("Error querying candidate_profiles for onboarding check", { error: err });
    uncertain = true;
  }

  // 3. Onboarding Step 2 resume (upload pointer or parsed profile). The last kind of onboarding WORK.
  let resumeCompleted = false;
  try {
    const [uploadRes, profileRes] = await Promise.all([
      supabase.from("onboarding_resume_uploads").select("storage_path").eq("user_id", userId).maybeSingle(),
      supabase
        .from("onboarding_resume_profiles")
        .select("parse_status, source_storage_path")
        .eq("user_id", userId)
        .maybeSingle(),
    ]);
    const presence = presenceFromRows(
      uploadRes?.error ? null : uploadRes?.data,
      !uploadRes?.error,
      profileRes?.error ? null : profileRes?.data
    );
    // Owner, 15 Dec: ask whether the resume was actually read, not merely whether a file is on record. Measured live:
    // 11 of the 47 stored profiles were failed parses, and those readers were waved past onboarding into a feed that
    // cannot score them. `usable` is the flag the type already draws this line with - parsed, and belonging to the
    // file that is currently on record - so a failed parse keeps hasUpload (the review screen still names the file)
    // and stops counting as work done here.
    resumeCompleted = presence.usable;
  } catch (err) {
    log.warn("Error querying the onboarding resume for onboarding check", { error: err });
  }

  // The decision lives in onboardingSignals.ts so it can be tested without a database. Same fail-open rule as
  // before: a read that failed answers "unknown", and every gate treats "unknown" as "do not block".
  return onboardingStateFromSignals({
    hasFeedPreferences,
    preferencesCompleted,
    profileCompleted,
    candidateCompleted,
    resumeCompleted,
    readFailed: uncertain,
  });
}

/**
 * Boolean view of the same evaluator: true only when the account is known to be finished.
 * "unknown" reads as not completed here, which is the right answer for routing a signed-in user
 * to onboarding; it is NOT the right answer for gating a page, which is why the gate uses
 * evaluateAccountOnboarding and fails open on "unknown".
 */
export async function checkAccountOnboardingCompleted(
  supabase: SupabaseClient | any,
  userId: string,
  options: { readTombstones?: boolean } = {}
): Promise<boolean> {
  return (await evaluateAccountOnboarding(supabase, userId, options)) === "completed";
}

/**
 * True only when this account pressed Finish: `profiles.onboarding_completed_at` is stamped.
 *
 * Narrower than checkAccountOnboardingCompleted on purpose. That answer also counts a Google name or a stored resume
 * beside one saved role, which a new signup can hold before setup. A read that fails answers false, so the caller keeps
 * the setup form.
 */
export async function hasFinishedOnboarding(supabase: SupabaseClient | any, userId: string): Promise<boolean> {
  try {
    const { data, error } = await supabase
      .from("profiles")
      .select("onboarding_completed_at")
      .eq("user_id", userId)
      .maybeSingle();
    return !error && Boolean(data?.onboarding_completed_at);
  } catch {
    return false;
  }
}

function isMissingTombstoneTable(error: any): boolean {
  const message = String(error?.message || "").toLowerCase();
  return (error?.code === "42P01" || error?.code === "PGRST205") && message.includes("deleted_account_tombstones");
}

/** Onboarding URL that carries an already-validated destination for afterwards. */
/**
 * Where an account that has NOT finished onboarding is sent after signing in or signing up.
 *
 * Owner, 27 Dec 2026 reversed the order these functions were written for: matches setup comes first and payment
 * follows it ("Matches setup pehele"). /start is still the door - it sends an unfinished reader on to the category step
 * and then setup, and the setup screen carries the plans page as its own `next` - so what changed is the route the
 * reader takes, not this function.
 *
 * Owner, 16 Dec 2026: signup, then PAYMENT, then onboarding and resume - "payment ke baad hi unka preference lena abse
 * ... sign up ke baad Nhii". The middleware already applies that rule at the login door and at the auth callback, and
 * /start is where it lands: it sends a paid reader on to onboarding and an unpaid one to the Sign up / View demo
 * choice. This function is the same rule for the one path that never asked - the client-side navigation out of
 * /auth/callback, which is how a brand-new signup arrives. Before this, that path went straight to /onboarding, so a
 * signed-up unpaid reader saw the preferences screen before paying: exactly the report from his own laptop on PC.
 *
 * /start decides between paid and unpaid itself (src/app/start/page.tsx), so this cannot disagree with the middleware,
 * and the reader's destination rides along as `next` so payment and onboarding hand them back where they were going.
 */
export function startRedirectFor(destination: string): string {
  const safeDestination = getValidReturnUrl(destination);
  if (safeDestination === "/start" || safeDestination.startsWith("/start?")) return safeDestination;
  return `/start?next=${encodeURIComponent(safeDestination)}`;
}

export function onboardingRedirectFor(destination: string): string {
  const safeDestination = getValidReturnUrl(destination);
  if (safeDestination === "/onboarding" || safeDestination.startsWith("/onboarding?")) return safeDestination;
  return `/onboarding?next=${encodeURIComponent(safeDestination)}`;
}

/**
 * The one post-sign-in rule for every email and Google path: completed accounts keep their (validated)
 * destination, everyone else goes to onboarding first. Never marks onboarding complete.
 */
export async function resolvePostAuthDestination(
  supabase: SupabaseClient | any,
  userId: string | null | undefined,
  destination: string
): Promise<string> {
  const safeDestination = getValidReturnUrl(destination);
  if (!userId) return startRedirectFor(safeDestination);

  // In browser, use authenticated server-side status contract to inspect deletion markers
  // under server authority and respect tombstone table RLS permissions (42501).
  if (typeof window !== "undefined" && typeof fetch === "function") {
    try {
      const sessionRes = await supabase?.auth?.getSession?.();
      const token = sessionRes?.data?.session?.access_token;
      if (!token) {
        log.warn("No session token available for browser status lookup; failing closed to onboarding");
        return startRedirectFor(safeDestination);
      }
      const res = await fetch("/api/account/status", {
        headers: { Authorization: `Bearer ${token}` },
      });
      if (res.ok) {
        const status = await res.json();
        if (status.deletionPending) {
          return "/settings?tab=privacy&state=deletion_pending";
        }
        // The line a brand-new signup actually takes: /auth/callback calls this in the browser, and until 16 Dec it
        // returned onboarding for every unfinished account without ever asking about payment - which is how the
        // preferences screen rendered before the paywall. /start decides paid vs unpaid from here.
        return status.onboardingCompleted ? safeDestination : startRedirectFor(safeDestination);
      }
      log.warn("Server status check returned non-200 in browser; failing closed to onboarding", { status: res.status });
      return startRedirectFor(safeDestination);
    } catch (err) {
      log.warn("Browser status lookup failed or threw; failing closed to onboarding", { error: err });
      return startRedirectFor(safeDestination);
    }
  }

  const completed = await checkAccountOnboardingCompleted(supabase, userId);
  return completed ? safeDestination : startRedirectFor(safeDestination);
}

/**
 * Persists onboarding completion for an account.
 * Writes to public.profiles.onboarding_completed_at and public.user_preferences.onboarding_completed.
 * Surfaces Supabase write errors instead of swallowing them.
 * Writes nothing when the account has no role: `rolesBeingWritten` counts first, then the live row.
 */
export async function markAccountOnboardingCompleted(
  supabase: SupabaseClient | any,
  userId: string,
  completedAt: string = new Date().toISOString(),
  rolesBeingWritten: readonly string[] = []
): Promise<void> {
  if (!supabase || !userId || typeof userId !== "string") {
    throw new Error("Invalid supabase client or userId for markAccountOnboardingCompleted");
  }

  if (rolesBeingWritten.length === 0) {
    const { data: row, error } = await supabase
      .from("user_preferences").select("roles").eq("user_id", userId).is("deleted_at", null).maybeSingle();
    // A read that failed is not evidence of a missing role, so only a clean answer refuses the marker.
    if (!error && !(Array.isArray(row?.roles) && row.roles.length > 0)) {
      log.warn("Completion marker refused: the account has no saved role");
      return;
    }
  }

  // 1. Persist to profiles
  const { error: profileError } = await supabase.from("profiles").upsert(
    {
      user_id: userId,
      onboarding_completed_at: completedAt,
    },
    { onConflict: "user_id" }
  );

  if (profileError) {
    log.error("Failed to persist onboarding_completed_at to profiles", { error: profileError });
    throw new Error(`Failed to persist onboarding completion to profiles: ${profileError.message || profileError}`);
  }

  // 2. Persist to user_preferences
  const { error: prefsError } = await supabase.from("user_preferences").upsert(
    {
      user_id: userId,
      onboarding_completed: true,
      updated_at: completedAt,
    },
    { onConflict: "user_id" }
  );

  if (prefsError) {
    log.warn("Warning syncing onboarding_completed to user_preferences", { error: prefsError });
  }
}

/**
 * At the commit point, bring the confirmed resume facts up to date with the resume the reader finished onboarding with.
 *
 * Door two (20 Dec): a resume replaced through onboarding Step 2 is written to public.onboarding_resume_profiles and
 * nowhere else, so /profile - which reads public.candidate_profiles - kept serving the PREVIOUS resume's skills after
 * the reader had replaced the file. The earlier fix made the file honest; this closes the facts.
 *
 * Three limits, each deliberate:
 * - An EXISTING row keeps the half a reader curated by hand. It gets the facts a fresh parse can improve (skills,
 *   location, education) and keeps its own name, headline, summary and roles.
 * - A FIRST resume has nothing curated to protect, so it gets the whole fact set the parse carries - the same facts
 *   the Resume page's Confirm & save writes. This is the half that was missing (20 Dec): the sync copied skills and
 *   education but dropped `experience_json`, so /profile drew "Work Experience 0" for a resume that named its roles,
 *   and the scorer - which reads job titles out of `experience_json` - ranked the reader with no titles at all.
 * - Only when the parse is strictly NEWER than the confirmed row. A tie skips: equal timestamps mean the two stores
 *   were written in the same second, there is no evidence which is the newer truth, and picking a side on a coin flip
 *   is how a fix becomes intermittent.
 * - Never at upload. A reader who replaces the file and never finishes has not committed the new facts, so their old
 *   ones stand. Do not move this into the parse route.
 *
 * The parse's timestamp is `parsed_at`, the column the RPC writes with now(). This function used to read `updated_at`
 * from that table, which it has never had - PostgREST answered 42703, the first guard below returned "skipped-no-parse"
 * on every call for every account, and nothing was logged on that path. The confirmed row's `updated_at` is real: it is
 * what the confirming write left (the touch trigger only replaces it when the writer did not set one). So this compares
 * two stored values rather than two client guesses, and only the parse side changed its column name.
 */
/**
 * Does this reader have nothing curated to protect? (SPEC 21, 29 Dec 2026.)
 *
 * One predicate, two ways to be true: no row at all, or a row that carries no confirmation and none of the six fact
 * fields. The second half matters because the onboarding door already creates a CONTACT-ONLY row before any facts
 * exist - `saveOnboardingContact` upserts `user_id, email, phone, updated_at` - so "no row" is false exactly when the
 * question is asked, and a gate built on it would do nothing while every cell passed.
 *
 * It is exported and used by BOTH the upload route's gate and the sync's own branch below. Those two drifting apart is
 * how the defect survived three fixes: the route would call the sync, and the sync would take its "a row exists" branch
 * and copy only skills, leaving the profile saying "No work experience listed yet".
 */
export interface CandidateProfileFactsRow {
  confirmed_at?: string | null;
  skills?: unknown;
  experience_json?: unknown;
  education_json?: unknown;
  name?: string | null;
  headline?: string | null;
  summary?: string | null;
}

export function hasNoCuratedFacts(row: CandidateProfileFactsRow | null | undefined): boolean {
  if (!row) return true;
  if (row.confirmed_at) return false;
  const carries = (value: unknown): boolean => {
    if (Array.isArray(value)) return value.length > 0;
    if (typeof value === "string") return value.trim().length > 0;
    return value != null;
  };
  return !(
    carries(row.skills) || carries(row.experience_json) || carries(row.education_json)
    || carries(row.name) || carries(row.headline) || carries(row.summary)
  );
}

export type ParsedFactsSyncResult =
  | "updated"
  | "skipped-newer-confirmed"
  | "skipped-no-parse"
  | "skipped-write-failed";

export async function syncParsedResumeFactsAtCommit(
  supabase: SupabaseClient | any,
  userId: string
): Promise<ParsedFactsSyncResult> {
  if (!supabase || !userId || typeof userId !== "string") return "skipped-no-parse";

  const { data: parseRow, error: parseError } = await supabase
    .from("onboarding_resume_profiles")
    .select("parse_status, profile, parsed_at")
    .eq("user_id", userId)
    .maybeSingle();
  if (parseError || !parseRow || parseRow.parse_status !== "parsed" || !parseRow.profile) return "skipped-no-parse";

  const parsed: any = parseRow.profile;
  const parseAt = Date.parse(String(parseRow.parsed_at || ""));
  if (!Number.isFinite(parseAt)) return "skipped-no-parse";

  const { data: confirmed, error: confirmedError } = await supabase
    .from("candidate_profiles")
    // SPEC 21: the fact fields are read here so this function decides its own branch with the same predicate the
    // upload route uses. Before that, "confirmed" meant only "a row came back", and the onboarding door creates a
    // contact-only row, so a correctly gated call still copied skills and nothing else.
    .select("confirmed_at, updated_at, skills, experience_json, education_json, name, headline, summary")
    .eq("user_id", userId)
    .maybeSingle();
  if (confirmedError) return "skipped-no-parse";

  // The one predicate, shared with the route's gate.
  const nothingCurated = hasNoCuratedFacts(confirmed as CandidateProfileFactsRow | null);

  if (confirmed && !nothingCurated) {
    const confirmedAt = Date.parse(String(confirmed.updated_at || confirmed.confirmed_at || ""));
    if (Number.isFinite(confirmedAt) && parseAt <= confirmedAt) return "skipped-newer-confirmed";
  }

  const row: Record<string, unknown> = { user_id: userId, updated_at: new Date(parseAt).toISOString() };
  if (Array.isArray(parsed.skills)) row.skills = parsed.skills;
  if (typeof parsed.location === "string" && parsed.location.trim()) row.location = parsed.location.trim();
  if (Array.isArray(parsed.education)) row.education_json = parsed.education;
  if (nothingCurated) {
    // A reader with nothing curated - no row, or a contact-only row the upload door just wrote - gets the whole fact
    // set, and the confirmation stamp the profile read requires. A row that carries curated facts keeps its own stamp:
    // the reader confirmed it once and this is not a second confirmation.
    row.confirmed_at = new Date(parseAt).toISOString();
    // ...and, having nothing curated to protect, the whole fact set the parse carries. `raw_resume_text` stays out on
    // purpose: the onboarding store is built to hold no raw text, and this copies from it.
    if (Array.isArray(parsed.experience)) row.experience_json = parsed.experience;
    for (const key of ["name", "headline", "summary"] as const) {
      const value = parsed[key];
      if (typeof value === "string" && value.trim()) row[key] = value.trim();
    }
  }
  if (Object.keys(row).length <= 2) return "skipped-no-parse";

  const { error: writeError } = await supabase.from("candidate_profiles").upsert(row, { onConflict: "user_id" });
  if (writeError) {
    log.warn("Could not sync parsed resume facts at the onboarding commit point", { code: writeError.code });
    return "skipped-write-failed";
  }
  return "updated";
}
