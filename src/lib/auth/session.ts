import { createClient } from "../supabase/client";
import { awaitWithBound, TERMINAL_BOUND_MS } from "../navigation/hardNavigate";
import { normalizeSkillList } from "../jobs/skillKey";
import { COMPANY_CATEGORY_IDS, normalizeCompanyTypes } from "../preferences/advancedFilters";
import { normalizeIndustryIds } from "@/lib/companies/industryTaxonomy";
import { normalizeRequiredYearsRange } from "../jobs/requiredYears";
import { UserPreferences, emptyUserPreferences } from "./types";
import { COUNTRY_MIGRATION, isMissingCountryColumnError } from "./countryColumns";
import {
  legacyRemotePreference,
  normalizeFeedConstraints,
  normalizeTextList,
  normalizeWorkModels,
  parseDatePosted,
  workModelsFromLegacy,
} from "@/lib/preferences/feedConstraints";
export { getValidReturnUrl } from "./returnTo";
import { markAccountOnboardingCompleted } from "./onboarding";
import { markIntentionalSignOut } from "./sessionLoss";
import { clearDemoCategoryCookies } from "@/lib/demo/demoCategoryCookie";
import { clearOnboardingReplaced } from "./onboardingReplaced";
import { clearCandidateProfileMemoryCache } from "../resume/storage";
import { clearTrackerMemoryState } from "../tracker/storage";
import type { User } from "@supabase/supabase-js";

import { createLogger } from "@/lib/observability/logger";

const log = createLogger({ context: { module: "auth/session" } });

const PREFS_STORAGE_KEY = "careermonke_preferences";
/** Which account the stored copy belongs to. The copy is read back only for that account. */
const PREFS_OWNER_KEY = "careermonke_preferences_owner";
const USER_EMAIL_KEY = "careermonke_user_email";
const USER_PRO_KEY = "careermonke_pro_active";
const CANDIDATE_PROFILE_KEY = "careermonke_candidate_profile";

/**
 * How long "who is this reader" may take, end to end (28 Dec 2026).
 *
 * The old shape stacked its caps: one uncapped `refreshSession()`, then two `getUser()` attempts at 5,000 ms each with a
 * 600 ms sleep between them - 5,000 + 600 + 5,000 of a reader's patience spent deciding nothing, and on a cold phone
 * load that is the front of every authenticated page. One deadline bounds the whole resolution instead, and the
 * individual calls inherit what is left of it.
 */
export const AUTH_RESOLUTION_DEADLINE_MS = 8_000;

/**
 * The answer to "who is this", with the failure kept separate from the absence.
 *
 * `getAuthUser` answers `User | null`, and every caller reads `null` as "signed out" - so a slow network throws a
 * signed-in reader at the login page. That is the same defect as reading a missing embed as "no resume": the absence of
 * an answer is not an answer of absence. `unavailable` is the third outcome, and a page that gets it shows a pending or
 * retry state instead of a sign-out.
 */
export type AuthResolution =
  | { status: "user"; user: User }
  | { status: "signed-out" }
  | { status: "unavailable" };

/**
 * Resolves the reader once, inside one deadline.
 *
 * - a local session that exists wins immediately;
 * - otherwise one `refreshSession()` (now bounded - it was the only uncapped read on the cold path);
 * - otherwise up to two `getUser()` attempts inside what is left of the deadline;
 * - a real rejection from the auth server is `signed-out`; running out of time, or a transport failure, is
 *   `unavailable` - never `signed-out`.
 */
export async function resolveAuthUser(): Promise<AuthResolution> {
  const supabase = createClient();
  const startedAt = Date.now();
  let timedOut = false;

  const remaining = () => AUTH_RESOLUTION_DEADLINE_MS - (Date.now() - startedAt);

  const withinDeadline = async <T,>(p: Promise<T>, fallback: T): Promise<T> => {
    const ms = remaining();
    if (ms <= 0) {
      timedOut = true;
      return fallback;
    }

    let timer: ReturnType<typeof setTimeout> | undefined;
    const deadline = new Promise<T>((resolve) => {
      timer = setTimeout(() => {
        timedOut = true;
        resolve(fallback);
      }, ms);
    });

    try {
      return await Promise.race([p, deadline]);
    } catch {
      return fallback;
    } finally {
      clearTimeout(timer);
    }
  };

  const finish = (user: User | null, rejected: boolean): AuthResolution => {
    if (user) {
      const now = new Date();
      const isBanned = Boolean(user.banned_until && new Date(user.banned_until) > now);
      const isBlocked = user.user_metadata?.is_blocked === true;
      if (isBanned || isBlocked) {
        if (typeof window !== "undefined") localStorage.setItem("careermonke_blocked_notice", "true");
        void signOutUser();
        return { status: "signed-out" };
      }
      if (typeof window !== "undefined" && user.email) localStorage.setItem(USER_EMAIL_KEY, user.email);
      return { status: "user", user };
    }
    return rejected ? { status: "signed-out" } : { status: "unavailable" };
  };

  try {
    const local = await withinDeadline(supabase.auth.getSession(), { data: { session: null } } as any);
    const localUser: User | null = local?.data?.session?.user ?? null;
    if (localUser) return finish(localUser, false);

    // One refresh attempt, bounded like everything else. On timeout the read continues to getUser rather than treating
    // the silence as "no session" - a refresh that hangs must not become a sign-out.
    const refreshed = await withinDeadline(supabase.auth.refreshSession(), { data: { session: null } } as any);
    const refreshedUser: User | null = refreshed?.data?.session?.user ?? null;
    if (refreshedUser) return finish(refreshedUser, false);

    let rejected = false;
    for (let attempt = 0; attempt < 2; attempt++) {
      if (remaining() <= 0) break;
      const res = await withinDeadline(supabase.auth.getUser(), { data: { user: null }, error: null } as any);
      const user: User | null = res?.data?.user ?? null;
      if (user) return finish(user, false);
      // "No such user" is the auth server's final answer; a timeout or a transport failure is not.
      rejected = Boolean(res?.error) && !/timeout|fetch|network|abort|ECONN|socket/i.test(String((res?.error as Error)?.message ?? ""));
      if (rejected || timedOut || remaining() <= 0 || attempt === 1) break;
      await new Promise((resolve) => setTimeout(resolve, Math.min(600, Math.max(0, remaining()))));
    }
    return finish(null, rejected);
  } catch (err) {
    log.warn("Supabase auth resolution failed:", { error: err });
    return { status: "unavailable" };
  }
}

/**
 * Retrieves the current authenticated user session strictly from Supabase.
 */
export async function getAuthUser(): Promise<User | null> {
  const supabase = createClient();
  /** Set only when the auth server answered that this session is not valid. A timeout or a network
   *  failure is not that answer, and must not be treated as one. */
  let sessionRejected = false;
  try {
    // Check local session first for instantaneous response
    let { data: { session } } = await supabase.auth.getSession();
    if (!session) {
      // A cold hard navigation can reach here before the cookie session has been restored, and a token
      // refresh in flight reads the same way: no session, no error. One refresh attempt is what separates
      // "this reader is not signed in" from "this client has not finished reading the session yet".
      // Without it the page renders a signed-in reader as a guest and never recovers (see /jobs).
      try {
        const refreshed = await supabase.auth.refreshSession();
        session = refreshed?.data?.session ?? null;
      } catch {
        session = null;
      }
    }
    if (session?.user) {
      const now = new Date();
      const isBanned = Boolean(session.user.banned_until && new Date(session.user.banned_until) > now);
      const isBlocked = session.user.user_metadata?.is_blocked === true;
      if (isBanned || isBlocked) {
        if (typeof window !== "undefined") {
          localStorage.setItem("careermonke_blocked_notice", "true");
        }
        await signOutUser();
        return null;
      }

      if (typeof window !== "undefined" && session.user.email) {
        localStorage.setItem(USER_EMAIL_KEY, session.user.email);
      }
      return session.user;
    }

    // Network validation with timeout, retried once: on a cold phone load the first getUser is the
    // slowest read on the page and a 5s miss used to end as "guest" with a valid session on disk.
    for (let attempt = 0; attempt < 2; attempt++) {
      const userPromise = supabase.auth.getUser();
      const timeoutPromise = new Promise<{ data: { user: null }; error: Error }>((resolve) =>
        setTimeout(() => resolve({ data: { user: null }, error: new Error("Auth timeout") }), 5000)
      );

      const { data: { user }, error } = await Promise.race([userPromise, timeoutPromise]);
      if (user && !error) {
        const now = new Date();
        const isBanned = Boolean(user.banned_until && new Date(user.banned_until) > now);
        const isBlocked = user.user_metadata?.is_blocked === true;
        if (isBanned || isBlocked) {
          if (typeof window !== "undefined") {
            localStorage.setItem("careermonke_blocked_notice", "true");
          }
          await signOutUser();
          return null;
        }

        if (typeof window !== "undefined" && user.email) {
          localStorage.setItem(USER_EMAIL_KEY, user.email);
        }
        return user;
      }
      // "No such user" is the auth server's final answer; a timeout or a transport failure is not.
      sessionRejected = Boolean(error) && !/timeout|fetch|network|abort|ECONN|socket/i.test(String((error as Error)?.message ?? ""));
      if (sessionRejected || attempt === 1) break;
      await new Promise((resolve) => setTimeout(resolve, 600));
    }
  } catch (err) {
    log.warn("Supabase auth check failed:", { error: err });
  }

  // Clear the cached identity only when the auth server said the session is not valid. A transient
  // failure keeps it: the reader is still signed in, this client just could not prove it this second,
  // and the page it renders must not look like a signed-out one.
  if (typeof window !== "undefined" && sessionRejected) {
    localStorage.removeItem(USER_EMAIL_KEY);
  }

  return null;
}

/**
 * Server-validated variant of getAuthUser for entry points that must never trust a stale
 * local session. Security-tester repro, 6 Dec: an expired sb auth cookie still held a
 * locally readable session, so getSession() returned a user and /login bounced straight
 * to /jobs, making the sign-in form unreachable. This variant skips the local fast path
 * and always validates with the auth server: getUser() refreshes a tired session, and on
 * an invalid one the SDK clears the stored session so the login form renders.
 */
export async function getValidatedAuthUser(): Promise<User | null> {
  const supabase = createClient();
  try {
    const userPromise = supabase.auth.getUser();
    const timeoutPromise = new Promise<{ data: { user: null }; error: Error }>((resolve) =>
      setTimeout(() => resolve({ data: { user: null }, error: new Error("Auth timeout") }), 5000)
    );
    const { data: { user }, error } = await Promise.race([userPromise, timeoutPromise]);
    if (user && !error) {
      const now = new Date();
      const isBanned = Boolean(user.banned_until && new Date(user.banned_until) > now);
      const isBlocked = user.user_metadata?.is_blocked === true;
      if (isBanned || isBlocked) {
        if (typeof window !== "undefined") {
          localStorage.setItem("careermonke_blocked_notice", "true");
        }
        await signOutUser();
        return null;
      }

      if (typeof window !== "undefined" && user.email) {
        localStorage.setItem(USER_EMAIL_KEY, user.email);
      }
      return user;
    }
  } catch (err) {
    log.warn("Supabase validated auth check failed:", { error: err });
  }

  if (typeof window !== "undefined") {
    localStorage.removeItem(USER_EMAIL_KEY);
  }

  return null;
}

/** Columns that exist before migration 20261117 (country columns excluded). */
const PREFS_COLUMNS_WITHOUT_COUNTRY =
  "roles, categories, experience_level, employment_types, locations, remote_preference, work_auth, min_salary, salary_currency, daily_digest_opt_in, onboarding_completed, eligibility_filter, updated_at";
const PREFS_COLUMNS_WITH_COUNTRY = `${PREFS_COLUMNS_WITHOUT_COUNTRY}, country, country_code`;
/** The columns the one read asks for: the base row plus every slice's columns (see PREFERENCE_ONE_READ_COLUMNS). */
const PREFERENCE_BASE_COLUMNS = `${PREFS_COLUMNS_WITH_COUNTRY}, deleted_at`;

/** The base row's own fields. Shared by the one read and by the column-by-column fallback. */
function mapBasePreferenceRow(data: any): UserPreferences {
  return {
    roles: data.roles || [],
    categories: data.categories || [],
    experienceLevel: data.experience_level || undefined,
    employmentTypes: data.employment_types || [],
    locations: data.locations || [],
    remotePreference: data.remote_preference || "any",
    workAuth: data.work_auth || undefined,
    country: data.country || undefined,
    countryCode: data.country_code || undefined,
    minSalary: data.min_salary ?? undefined,
    salaryCurrency: data.salary_currency || undefined,
    dailyDigestOptIn: data.daily_digest_opt_in ?? false,
    onboardingCompleted: Boolean(data.onboarding_completed),
    eligibilityFilter: data.eligibility_filter ?? true,
    updatedAt: data.updated_at || new Date().toISOString(),
  };
}

/**
 * Write the browser copy of a reader's preferences, tagged with the account it belongs to.
 *
 * The copy is a cache of the row, and the tag is what makes reading it back safe: the feed sends these values to the
 * server to rank against, so serving another account's copy would rank a reader against someone else's roles. This is
 * the only writer of the copy, setup included: a write past it left the previous account's tag on the new answers.
 */
export function writePrefsCache(prefs: UserPreferences, userId?: string | null): void {
  if (typeof window === "undefined") return;
  try {
    // The old tag goes first (31 Dec 2026): if a write below is refused, or there is no account to name, the copy is
    // left with no tag and no account gets it, instead of standing under the account that was here before.
    localStorage.removeItem(PREFS_OWNER_KEY);
    localStorage.setItem(PREFS_STORAGE_KEY, JSON.stringify(prefs));
    if (userId) localStorage.setItem(PREFS_OWNER_KEY, userId);
  } catch {
    /* storage full or blocked: the row stays the source of truth, and nothing here may throw into a page load */
  }
}

/** The copy written for THIS account, or null - never another account's, and never a half-parsed guess. */
function readPrefsCacheFor(userId: string): UserPreferences | null {
  if (typeof window === "undefined") return null;
  try {
    if (localStorage.getItem(PREFS_OWNER_KEY) !== userId) return null;
    const raw = localStorage.getItem(PREFS_STORAGE_KEY);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as UserPreferences;
    if (!parsed || typeof parsed !== "object") return null;
    // Shape, not schema: the feed reads roles, locations, level, employment types, country and the constraint lists
    // off this object. An object missing the two arrays is not a preferences answer.
    if (!Array.isArray(parsed.roles) || !Array.isArray(parsed.locations)) return null;
    return parsed;
  } catch {
    return null;
  }
}

function clearPrefsCache(): void {
  if (typeof window === "undefined") return;
  try {
    localStorage.removeItem(PREFS_STORAGE_KEY);
    localStorage.removeItem(PREFS_OWNER_KEY);
  } catch {
    /* nothing to do: a stale copy is never read without a matching owner tag */
  }
}

/**
 * Whether this account's row exists but is a tombstone - the reader deleted their profile.
 *
 * The main read filters `deleted_at` out, so "no row" and "a cleared row" are the same answer there. They must not be
 * the same here: a cleared profile must never be repopulated from the browser copy, because that would resurrect
 * preferences the reader deliberately removed.
 */
async function prefsRowIsCleared(supabase: any, userId: string): Promise<boolean> {
  try {
    const { data } = await supabase
      .from("user_preferences")
      .select("deleted_at")
      .eq("user_id", userId)
      .not("deleted_at", "is", null)
      .limit(1)
      .maybeSingle();
    return Boolean(data && data.deleted_at);
  } catch {
    return false;
  }
}

/**
 * The one place the browser copy may be answered from, for every branch that reaches "no row".
 *
 * It exists as one function because a guard on one path is a guard on one path: the tombstone check was written into
 * the main no-row branch and the two later branches - a failing wide select, and a failed read - read the copy without
 * it, so a reader who cleared their profile got it back exactly when the database was unwell (reviewer, #2050).
 * Every caller now gets the same three answers: cleared means blank and the copy is dropped; this account's copy
 * means that copy; anything else means blank.
 */
async function fallbackToPrefsCache(
  supabase: any,
  userId: string,
  reason: "no-row" | "read-failed"
): Promise<UserPreferences> {
  if (await prefsRowIsCleared(supabase, userId)) {
    clearPrefsCache();
    return emptyUserPreferences();
  }
  const cached = readPrefsCacheFor(userId);
  if (!cached) return emptyUserPreferences();
  if (reason === "no-row") {
    log.info("no user_preferences row; ranking against the copy stored in this browser for this account");
  } else {
    log.warn("user_preferences read failed; ranking against the copy stored in this browser for this account");
  }
  return cached;
}

/**
 * Retrieves user preferences from Supabase with fallback to local storage.
 * A missing row means the user has saved nothing yet: return blank preferences
 * and write NOTHING (no seeded roles, experience level, salary or work auth).
 */
export async function getUserPreferences(userId?: string, clientOverride?: any): Promise<UserPreferences> {
  const supabase = clientOverride || createClient();
  if (userId && userId !== "local-user") {
    try {
      // One read for the whole row. Owner, 11 Dec: this used to be five sequential reads of the same table on
      // every load - the base row, then the feed constraints, the advanced columns, the industries and the
      // exclusions - and the feed sat behind all four extra round trips. The slice readers below are still
      // here as the fallback for a schema that has not been migrated: there, one missing column must degrade
      // only its own slice instead of blanking every preference.
      //
      // A refused slice is dropped and the same read is asked once more, at most once per slice: the retry is what
      // keeps a missing column from costing the whole fallback chain (see refusedSlicesFor).
      const refusedSlices = refusedSlicesFor(userId);
      // The slices this account was already refused are read on their own from here, beside the one read rather than
      // after it: their readers need only the user id, and measured on build 3a1b9941 the slice read sat third in
      // line at 252-316 ms per load. Only the slices known BEFORE the row arrives can start here; one refused during
      // this call is read below, and the feed-constraint slice always waits for the row because its reader needs the
      // row's remote_preference for the legacy work-model fallback.
      const slicesStartedEarly = new Set<PreferenceSlice>(refusedSlices);
      const earlySliceReads = readRefusedSlicesBesideTheRow(supabase, userId, refusedSlices);
      let oneRead = await supabase
        .from("user_preferences")
        .select(oneReadColumns(refusedSlices))
        .eq("user_id", userId)
        .is("deleted_at", null)
        .maybeSingle();
      for (let attempt = 0; oneRead.error && attempt < 3; attempt++) {
        const refused = refusedSliceFrom(oneRead.error);
        if (!refused || refusedSlices.has(refused)) break;
        refusedSlices.add(refused);
        // Remembered for this account across page loads: the in-memory set dies with the page, and the measurement on
        // 3a1b9941 showed the failed read coming back on every full load.
        writeStoredRefusals(userId, refusedSlices);
        log.warn("user_preferences slice missing; reading it on its own", { slice: refused });
        oneRead = await supabase
          .from("user_preferences")
          .select(oneReadColumns(refusedSlices))
          .eq("user_id", userId)
          .is("deleted_at", null)
          .maybeSingle();
      }
      let { data, error } = oneRead;

      if (!error && data) {
        if (data.deleted_at) return emptyUserPreferences();
        const remotePreference = data.remote_preference || "any";
        // A refused slice is not in the row, so it is not mapped from it: mapping absent columns would report an
        // empty preference where the slice reader reports "unavailable", and the next save would write the empty
        // list over a value the schema is only temporarily unable to return.
        const prefs: UserPreferences = {
          ...mapBasePreferenceRow(data),
          ...(refusedSlices.has("feed") ? {} : mapFeedConstraintColumns(data, remotePreference)),
          ...(refusedSlices.has("advanced") ? {} : mapAdvancedColumns(data)),
          ...(refusedSlices.has("industry") ? {} : mapIndustryColumns(data)),
          ...(refusedSlices.has("exclusions") ? {} : mapPreferenceExclusionColumns(data)),
        };
        // Anything refused during this call, and anything whose reader needs the row, is read now; the rest was
        // already in flight beside the one read above.
        const stillToRead = new Set([...refusedSlices].filter((slice) => !slicesStartedEarly.has(slice)));
        if (stillToRead.size > 0) {
          for (const slice of await readRefusedSlices(supabase, userId, remotePreference, stillToRead)) Object.assign(prefs, slice);
        }
        if (earlySliceReads) for (const slice of await Promise.all(earlySliceReads)) Object.assign(prefs, slice);
        writePrefsCache(prefs, userId);
        return prefs;
      }
      if (!error && !data) {
        // No row for this account. Owner, 13 Dec: the browser copy was written and never read, so a reader whose
        // preferences exist only in the browser was ranked against nothing - they set their roles, the feed sent a
        // request with no roles on it, and the product ignored them. The fallback owns the tombstone check, so every
        // branch that reaches "no row" gets it.
        return fallbackToPrefsCache(supabase, userId, "no-row");
      }

      // Unmigrated schema (or any failed read of the wide select): fall back to the base row and then each
      // slice on its own, which is exactly the old path.
      ({ data, error } = await supabase
        .from("user_preferences")
        .select(PREFERENCE_BASE_COLUMNS)
        .eq("user_id", userId)
        .is("deleted_at", null)
        .maybeSingle());

      if (error && (isMissingCountryColumnError(error) || isMissingDeletedAtColumnError(error))) {
        const missingCountry = isMissingCountryColumnError(error);
        const missingDeletedAt = isMissingDeletedAtColumnError(error);

        if (missingCountry && missingDeletedAt) {
          // Neither column exists (legacy schema before both migrations)
          ({ data, error } = await supabase
            .from("user_preferences")
            .select(PREFS_COLUMNS_WITHOUT_COUNTRY)
            .eq("user_id", userId)
            .maybeSingle());
        } else if (missingDeletedAt) {
          // Country columns present, deleted_at absent: preserve country!
          ({ data, error } = await supabase
            .from("user_preferences")
            .select(PREFS_COLUMNS_WITH_COUNTRY)
            .eq("user_id", userId)
            .maybeSingle());
        } else if (missingCountry) {
          // Country absent, deleted_at present: filter deleted_at
          log.warn("user_preferences country columns missing; reading without them", { migration: COUNTRY_MIGRATION });
          ({ data, error } = await supabase
            .from("user_preferences")
            .select(`${PREFS_COLUMNS_WITHOUT_COUNTRY}, deleted_at`)
            .eq("user_id", userId)
            .is("deleted_at", null)
            .maybeSingle());
        }
      }

      if (data && !error) {
        if (data.deleted_at) return emptyUserPreferences();
        const prefs: UserPreferences = mapBasePreferenceRow(data);
        // The four slices are independent reads of the same row: in series they cost their sum, and measured live
        // on 14 Dec the same four answered in 666 ms together against 2328 ms one after another.
        const slices = await Promise.all([
          readFeedConstraintColumns(supabase, userId, prefs.remotePreference),
          readAdvancedColumns(supabase, userId),
          readIndustryColumns(supabase, userId),
          readPreferenceExclusionColumns(supabase, userId),
        ]);
        for (const slice of slices) Object.assign(prefs, slice);
        writePrefsCache(prefs, userId);
        return prefs;
      }

      // No row yet or a failed read: never the shared, unscoped cache, and never a cleared profile's copy back.
      if (!error && !data) return fallbackToPrefsCache(supabase, userId, "no-row");
      if (error) return fallbackToPrefsCache(supabase, userId, "read-failed");
    } catch (_) {
      // Authenticated reads never use the shared, unscoped cache as an error fallback.
      return emptyUserPreferences();
    }
  }

  if (typeof window !== "undefined") {
    const saved = localStorage.getItem(PREFS_STORAGE_KEY);
    if (saved) {
      try {
        return JSON.parse(saved);
      } catch (_) {
        // ignore parse error
      }
    }
  }

  return emptyUserPreferences();
}

const FEED_CONSTRAINT_COLUMNS = "work_models, date_posted, excluded_titles, included_companies, excluded_companies";
export const FEED_CONSTRAINTS_MIGRATION = "20261125a_user_preferences_feed_constraints.sql";

function isMissingFeedConstraintColumnError(error: any): boolean {
  const message = String(error?.message || "");
  return (error?.code === "42703" || error?.code === "PGRST204") &&
    /work_models|date_posted|excluded_titles|included_companies|excluded_companies/.test(message);
}

/**
 * Separate read so an unmigrated schema degrades to "constraints unavailable" instead of
 * blanking every other preference. NULL columns (legacy rows) read as never saved; work models
 * then come from the legacy single remote_preference.
 */
function mapFeedConstraintColumns(row: any, remotePreference: string): Partial<UserPreferences> {
  const legacyWorkModels = workModelsFromLegacy(remotePreference);
  const c = normalizeFeedConstraints({
    excludedTitles: row?.excluded_titles,
    includedCompanies: row?.included_companies,
    excludedCompanies: row?.excluded_companies,
    datePosted: row?.date_posted,
  });
  return {
    workModels: Array.isArray(row?.work_models) ? normalizeWorkModels(row.work_models) : legacyWorkModels,
    datePosted: c.datePosted,
    excludedTitles: c.excludedTitles,
    includedCompanies: normalizeTextList(row?.included_companies), // stored as saved; conflict settled at query time
    excludedCompanies: c.excludedCompanies,
    feedConstraintsAvailable: true,
  };
}

async function readFeedConstraintColumns(supabase: any, userId: string, remotePreference: string): Promise<Partial<UserPreferences>> {
  const legacy: Partial<UserPreferences> = { workModels: workModelsFromLegacy(remotePreference) };
  try {
    const { data: row, error } = await supabase
      .from("user_preferences")
      .select(FEED_CONSTRAINT_COLUMNS)
      .eq("user_id", userId)
      .maybeSingle();
    if (error) {
      if (isMissingFeedConstraintColumnError(error)) {
        log.warn("user_preferences feed constraint columns missing", { migration: FEED_CONSTRAINTS_MIGRATION });
      }
      return { ...legacy, feedConstraintsAvailable: false };
    }
    return mapFeedConstraintColumns(row, remotePreference);
  } catch {
    return { ...legacy, feedConstraintsAvailable: false };
  }
}

const ADVANCED_COLUMNS = "required_years_min, required_years_max, preferred_skills, excluded_skills";
export const ADVANCED_PREFERENCES_MIGRATION = "20261126b_advanced_preferences_slice1.sql";

function isMissingAdvancedColumnError(error: any): boolean {
  const message = String(error?.message || "");
  return (error?.code === "42703" || error?.code === "PGRST204") &&
    /required_years_min|required_years_max|preferred_skills|excluded_skills/.test(message);
}

/**
 * Separate read, like the feed constraints: an unmigrated schema degrades to "advanced preferences
 * unavailable" and never blanks any other preference. NULL columns read as never saved.
 */
function mapAdvancedColumns(row: any): Partial<UserPreferences> {
  const range = normalizeRequiredYearsRange({ min: row?.required_years_min, max: row?.required_years_max });
  return {
    requiredYearsMin: range.min,
    requiredYearsMax: range.max,
    preferredSkills: normalizeSkillList(row?.preferred_skills),
    excludedSkills: normalizeSkillList(row?.excluded_skills),
    advancedPreferencesAvailable: true,
  };
}

async function readAdvancedColumns(supabase: any, userId: string): Promise<Partial<UserPreferences>> {
  try {
    const { data: row, error } = await supabase.from("user_preferences").select(ADVANCED_COLUMNS).eq("user_id", userId).maybeSingle();
    if (error) {
      if (isMissingAdvancedColumnError(error)) {
        log.warn("user_preferences advanced columns missing", { migration: ADVANCED_PREFERENCES_MIGRATION });
      }
      return { advancedPreferencesAvailable: false };
    }
    return mapAdvancedColumns(row);
  } catch {
    return { advancedPreferencesAvailable: false };
  }
}

/**
 * Industry lists live in their own columns and their own read/write, so an unmigrated schema can never
 * break skills, years or any other preference: missing columns read as "none saved" and a failed write is logged.
 */
export const INDUSTRY_PREFERENCES_MIGRATION = "20261214a_company_industry.sql";
// Four columns, one read: the sector axis and the four-bucket company type axis. A schema without them reads as
// "none saved" (the same defence the rest of this file uses), so an unapplied migration cannot break a page.
const INDUSTRY_COLUMNS = "preferred_industries, excluded_industries, preferred_company_types, excluded_company_types";
const stringArray = (value: unknown): string[] =>
  Array.isArray(value) ? value.filter((v): v is string => typeof v === "string") : [];
const isCompanyTypeId = (value: string): boolean => (COMPANY_CATEGORY_IDS as readonly string[]).includes(value);

function mapIndustryColumns(row: any): Partial<UserPreferences> {
  const rawIndustries = stringArray(row?.preferred_industries);
  const rawExcluded = stringArray(row?.excluded_industries);
  return {
    // Preserved exactly as stored: the read layer never drops a value a reader saved. Normalising happens where the
    // value is USED (appendIndustryParams drops unknown ids before a request), not here - a mapper that silently
    // returns [] for a column that has a value is how a saved filter disappears without anyone seeing it.
    preferredIndustries: rawIndustries,
    excludedIndustries: rawExcluded,
    // The 2026-12-08 draft stored four-bucket company-type ids in these same columns. Those are migrated to the axis
    // they describe, so the next save keeps them instead of dropping them as unknown industry ids.
    preferredCompanyTypes: normalizeCompanyTypes([
      ...stringArray(row?.preferred_company_types),
      ...rawIndustries.filter(isCompanyTypeId),
    ]),
    excludedCompanyTypes: normalizeCompanyTypes([
      ...stringArray(row?.excluded_company_types),
      ...rawExcluded.filter(isCompanyTypeId),
    ]),
  };
}
async function readIndustryColumns(supabase: any, userId: string): Promise<Partial<UserPreferences>> {
  try {
    const { data: row, error } = await supabase.from("user_preferences").select(INDUSTRY_COLUMNS).eq("user_id", userId).maybeSingle();
    if (error) return {};
    return mapIndustryColumns(row);
  } catch {
    return {};
  }
}

async function writeIndustryColumns(supabase: any, userId: string, p: UserPreferences): Promise<void> {
  if (p.advancedPreferencesAvailable === false) return;
  if (
    p.preferredIndustries === undefined &&
    p.excludedIndustries === undefined &&
    p.preferredCompanyTypes === undefined &&
    p.excludedCompanyTypes === undefined
  ) return;
  // Inline literal keys so the mass-assignment guard sees a reviewed shape; undefined keys are dropped on send.
  try {
    const { error } = await supabase
      .from("user_preferences")
      .update({
        preferred_industries: p.preferredIndustries !== undefined ? normalizeIndustryIds(p.preferredIndustries) : undefined,
        excluded_industries: p.excludedIndustries !== undefined ? normalizeIndustryIds(p.excludedIndustries) : undefined,
        preferred_company_types: p.preferredCompanyTypes !== undefined ? normalizeCompanyTypes(p.preferredCompanyTypes) : undefined,
        excluded_company_types: p.excludedCompanyTypes !== undefined ? normalizeCompanyTypes(p.excludedCompanyTypes) : undefined,
      })
      .eq("user_id", userId);
    if (error) log.warn("user_preferences industry columns not saved", { migration: INDUSTRY_PREFERENCES_MIGRATION, code: error.code });
  } catch {
    log.warn("user_preferences industry columns not saved", { migration: INDUSTRY_PREFERENCES_MIGRATION });
  }
}

/** Owner 9 Dec exclusions: one jsonb column with its own read/write, so an unmigrated schema never breaks skills, years or any other preference. */
export const PREFERENCE_EXCLUSIONS_MIGRATION = "20261209a_preference_exclusions.sql";
function normalizePreferenceExclusionsValue(v: any): UserPreferences["preferenceExclusions"] | undefined {
  if (!v || typeof v !== "object") return undefined;
  return {
    excludeClearance: v.excludeClearance === true,
    excludeCitizenOnly: v.excludeCitizenOnly === true,
    roleTrack: v.roleTrack === "ic" || v.roleTrack === "manager" ? v.roleTrack : null,
    excludeStaffingAgencies: v.excludeStaffingAgencies === true,
  };
}
const PREFERENCE_EXCLUSION_COLUMNS = "preference_exclusions";
function mapPreferenceExclusionColumns(row: any): Partial<UserPreferences> {
  return { preferenceExclusions: normalizePreferenceExclusionsValue(row?.preference_exclusions), preferenceExclusionsAvailable: true };
}
async function readPreferenceExclusionColumns(supabase: any, userId: string): Promise<Partial<UserPreferences>> {
  try {
    const { data: row, error } = await supabase.from("user_preferences").select(PREFERENCE_EXCLUSION_COLUMNS).eq("user_id", userId).maybeSingle();
    if (error) return {}; // unmigrated schema: no keys, same as the industry columns; the sheet treats !== true as unavailable
    return mapPreferenceExclusionColumns(row);
  } catch {
    return {};
  }
}

/**
 * The one read: the base row plus every slice's columns. A column added to a slice above belongs here too,
 * and a test pins that this list is exactly the union of the constants it is built from.
 */
const PREFERENCE_ONE_READ_COLUMNS = `${PREFERENCE_BASE_COLUMNS}, ${FEED_CONSTRAINT_COLUMNS}, ${ADVANCED_COLUMNS}, ${INDUSTRY_COLUMNS}, ${PREFERENCE_EXCLUSION_COLUMNS}`;

/** The slices the one read is built from, so a refusal can drop exactly one of them. */
const PREFERENCE_SLICES = {
  feed: FEED_CONSTRAINT_COLUMNS,
  advanced: ADVANCED_COLUMNS,
  industry: INDUSTRY_COLUMNS,
  exclusions: PREFERENCE_EXCLUSION_COLUMNS,
} as const;
type PreferenceSlice = keyof typeof PREFERENCE_SLICES;

/**
 * Slices this browser has been told the schema does not have.
 *
 * A missing column answers 42703 and fails the WHOLE select, not just that column. Production on 14 Dec was missing
 * preferred_company_types / excluded_company_types (migration 20261214a not yet applied), so the one read failed on
 * every load and every load paid the six-read fallback in series - measured live that day: 2328 ms of chain against
 * 239-269 ms for the one read. The refused slice's columns now leave the one read and that slice is read on its own, in
 * parallel, so a missing column costs one extra round trip instead of five. Module-scoped because a column does not
 * disappear and come back inside one page session; a fresh load re-learns it in one failed read.
 */
const refusedPreferenceSlicesByUser = new Map<string, Set<PreferenceSlice>>();

/** How many accounts' refusals are remembered before the oldest is dropped. */
const REFUSED_SLICE_USERS_MAX = 500;

/**
 * How long this browser remembers a refusal, in milliseconds.
 *
 * The in-memory set above dies with the page: a full load is a fresh JS context, and measured on build 3a1b9941 the
 * failed read was paid on every full load, not once per cold start. Remembering it in sessionStorage is what turns
 * that into a per-session cost.
 *
 * Six hours, chosen from how fast this schema actually moves: a column migration here waits for the owner to run it,
 * and this one has been waiting since 8 Dec (drafted then, still unapplied on 14 Dec), so the realistic landing time is
 * days, not minutes. A refusal that outlives its migration is cheap - one extra slice read of a few hundred ms - while
 * a TTL short enough to expire inside a working session would put the failed read back on every load it covers. Six
 * hours bounds the staleness to one working day and still re-learns twice a day, and a new tab starts clean.
 */
const REFUSED_SLICE_TTL_MS = 6 * 60 * 60 * 1000;
const REFUSED_SLICE_STORAGE_PREFIX = "careermonke_prefs_refused_slices:";

/** Per-slice timestamps: a later refusal must not extend an earlier one's staleness. */
type StoredRefusals = Partial<Record<PreferenceSlice, number>>;

function refusalStorage(): Storage | null {
  if (typeof window === "undefined") return null;
  try {
    return window.sessionStorage;
  } catch {
    // Storage blocked (private mode, a policy, a full quota): the in-memory set still covers this page.
    return null;
  }
}

/**
 * The stored refusals that are still inside the TTL, with the timestamp each slice was FIRST refused at.
 *
 * The timestamp is per slice and is never refreshed: a later refusal must not extend an earlier one's staleness, or a
 * slice could stay out of the one read forever as long as some other slice kept being refused.
 */
function storedRefusalTimestamps(userId: string): StoredRefusals {
  const store = refusalStorage();
  if (!store) return {};
  try {
    const raw = store.getItem(REFUSED_SLICE_STORAGE_PREFIX + userId);
    if (!raw) return {};
    const parsed = JSON.parse(raw) as StoredRefusals;
    if (!parsed || typeof parsed !== "object") return {};
    const now = Date.now();
    const kept: StoredRefusals = {};
    for (const slice of Object.keys(PREFERENCE_SLICES) as PreferenceSlice[]) {
      const at = parsed[slice];
      if (typeof at === "number" && now - at <= REFUSED_SLICE_TTL_MS) kept[slice] = at;
    }
    return kept;
  } catch {
    return {};
  }
}

/** The slices this account was already refused in this browser session and that are still inside the TTL. */
function readStoredRefusals(userId: string): PreferenceSlice[] {
  return Object.keys(storedRefusalTimestamps(userId)) as PreferenceSlice[];
}

/**
 * Merge the set into what this browser already stored.
 *
 * Merged, not overwritten: the stored timestamp of a slice that was already there is kept as it is, and only a slice
 * being refused for the first time gets `now`. Stamping every slice on every write would push an earlier slice's expiry
 * forward each time another slice was refused, which is the one thing this memory must not do. Entries whose own
 * timestamp is past the TTL are dropped rather than carried along.
 */
function writeStoredRefusals(userId: string, slices: Set<PreferenceSlice>): void {
  const store = refusalStorage();
  if (!store) return;
  try {
    const now = Date.now();
    const existing = storedRefusalTimestamps(userId);
    const payload: StoredRefusals = {};
    for (const slice of slices) {
      const firstRefusedAt = existing[slice];
      payload[slice] = typeof firstRefusedAt === "number" ? firstRefusedAt : now;
    }
    store.setItem(REFUSED_SLICE_STORAGE_PREFIX + userId, JSON.stringify(payload));
  } catch {
    // A refused write is not a failed read: the in-memory set still covers this page.
  }
}

/**
 * The slices this account's reads have been refused.
 *
 * Keyed by user, not process-wide: the refusal belongs to the row the schema could not answer, and a process-wide set
 * meant one transient "column does not exist" answer disabled that slice for every reader on the instance until the
 * next cold start - a preference would simply stop being read, silently. The map is bounded so a long-lived instance
 * cannot grow it without limit; the oldest account is dropped first, and a dropped account re-learns in one failed read.
 * A new set is seeded from what this browser already paid for, so a page load does not re-learn it.
 */
function refusedSlicesFor(userId: string): Set<PreferenceSlice> {
  const existing = refusedPreferenceSlicesByUser.get(userId);
  if (existing) return existing;
  if (refusedPreferenceSlicesByUser.size >= REFUSED_SLICE_USERS_MAX) {
    const oldest = refusedPreferenceSlicesByUser.keys().next().value;
    if (oldest !== undefined) refusedPreferenceSlicesByUser.delete(oldest);
  }
  const created = new Set<PreferenceSlice>(readStoredRefusals(userId));
  refusedPreferenceSlicesByUser.set(userId, created);
  return created;
}

function columnsOf(list: string): string[] {
  return list.split(",").map((c) => c.trim()).filter(Boolean);
}

/** The one read's column list, without the slices this schema has refused. */
function oneReadColumns(refusedSlices: Set<PreferenceSlice>): string {
  const refused = new Set<string>();
  for (const slice of refusedSlices) for (const c of columnsOf(PREFERENCE_SLICES[slice])) refused.add(c);
  return columnsOf(PREFERENCE_ONE_READ_COLUMNS).filter((c) => !refused.has(c)).join(", ");
}

/**
 * The slice a 42703 names, or null when the column is not one this file owns.
 *
 * Only our own slices are droppable: a column this file does not read failing means something else is wrong, and
 * retrying without it would hide that behind an empty preference.
 */
function refusedSliceFrom(error: any): PreferenceSlice | null {
  if (!(error?.code === "42703" || error?.code === "PGRST204")) return null;
  const named = /column\s+(?:user_preferences\.)?([a-z_]+)\s+does not exist/i.exec(String(error?.message || ""));
  const column = named?.[1];
  if (!column) return null;
  for (const slice of Object.keys(PREFERENCE_SLICES) as PreferenceSlice[]) {
    if (columnsOf(PREFERENCE_SLICES[slice]).includes(column)) return slice;
  }
  return null;
}

/**
 * The refused slices whose reader needs nothing but the user id, started beside the one read.
 *
 * The feed-constraint slice is left out on purpose: readFeedConstraintColumns needs the row's remote_preference for the
 * legacy work-model fallback, so it cannot start before the row. Every reader here swallows its own failure and
 * resolves to a partial, so an abandoned one (no row, a failed read) cannot surface as an unhandled rejection.
 */
function readRefusedSlicesBesideTheRow(
  supabase: any,
  userId: string,
  refusedSlices: Set<PreferenceSlice>
): Promise<Partial<UserPreferences>>[] | null {
  const reads: Promise<Partial<UserPreferences>>[] = [];
  if (refusedSlices.has("advanced")) reads.push(readAdvancedColumns(supabase, userId));
  if (refusedSlices.has("industry")) reads.push(readIndustryColumns(supabase, userId));
  if (refusedSlices.has("exclusions")) reads.push(readPreferenceExclusionColumns(supabase, userId));
  return reads.length ? reads : null;
}

/** The refused slices, read on their own and together: one round trip, not one per slice. */
async function readRefusedSlices(
  supabase: any,
  userId: string,
  remotePreference: string,
  refusedSlices: Set<PreferenceSlice>
): Promise<Partial<UserPreferences>[]> {
  const reads: Promise<Partial<UserPreferences>>[] = [];
  if (refusedSlices.has("feed")) reads.push(readFeedConstraintColumns(supabase, userId, remotePreference));
  if (refusedSlices.has("advanced")) reads.push(readAdvancedColumns(supabase, userId));
  if (refusedSlices.has("industry")) reads.push(readIndustryColumns(supabase, userId));
  if (refusedSlices.has("exclusions")) reads.push(readPreferenceExclusionColumns(supabase, userId));
  return Promise.all(reads);
}

async function writePreferenceExclusionColumns(supabase: any, userId: string, p: UserPreferences): Promise<void> {
  if (p.advancedPreferencesAvailable === false) return;
  if (p.preferenceExclusionsAvailable === false) return;
  if (p.preferenceExclusions === undefined) return;
  // Inline literal keys so the mass-assignment guard sees a reviewed shape.
  try {
    const { error } = await supabase
      .from("user_preferences")
      .update({ preference_exclusions: normalizePreferenceExclusionsValue(p.preferenceExclusions) })
      .eq("user_id", userId);
    if (error) log.warn("user_preferences preference_exclusions not saved", { migration: PREFERENCE_EXCLUSIONS_MIGRATION, code: error.code });
  } catch {
    log.warn("user_preferences preference_exclusions not saved", { migration: PREFERENCE_EXCLUSIONS_MIGRATION });
  }
}

/** Columns for the advanced fields the caller set (undefined leaves the saved value alone). */
function advancedColumns(p: UserPreferences): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  if (p.advancedPreferencesAvailable === false) return out;
  if (p.requiredYearsMin !== undefined || p.requiredYearsMax !== undefined) {
    const r = normalizeRequiredYearsRange({ min: p.requiredYearsMin, max: p.requiredYearsMax });
    out.required_years_min = r.min;
    out.required_years_max = r.max;
  }
  if (p.preferredSkills !== undefined) out.preferred_skills = normalizeSkillList(p.preferredSkills);
  if (p.excludedSkills !== undefined) out.excluded_skills = normalizeSkillList(p.excludedSkills);
  return out;
}

/** Columns for the constraint fields the caller set (undefined leaves the saved value alone). */
function feedConstraintColumns(p: UserPreferences): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  // Read from a schema without the columns: write none of them, so other preferences still save.
  if (p.feedConstraintsAvailable === false) return out;
  if (p.workModels !== undefined) out.work_models = normalizeWorkModels(p.workModels);
  if (p.datePosted !== undefined) out.date_posted = parseDatePosted(p.datePosted);
  if (p.excludedTitles !== undefined) out.excluded_titles = normalizeTextList(p.excludedTitles);
  if (p.includedCompanies !== undefined) out.included_companies = normalizeTextList(p.includedCompanies);
  if (p.excludedCompanies !== undefined) out.excluded_companies = normalizeTextList(p.excludedCompanies);
  return out;
}

/** remote_preference stays the legacy single value: derived from workModels when the caller set them. */
function remotePreferenceToWrite(p: UserPreferences): string {
  if (p.workModels !== undefined) return legacyRemotePreference(normalizeWorkModels(p.workModels));
  return p.remotePreference || "any";
}

function isMissingDeletedAtColumnError(error: any): boolean {
  const message = String(error?.message || "").toLowerCase();
  return (error?.code === "42703" || error?.code === "PGRST204") && message.includes("deleted_at");
}

/**
 * Saves user preferences to Supabase and syncs with local storage.
 *
 * country / country_code are first-class columns: they are written whenever the
 * caller sets them (undefined means "not touched" and leaves the saved value
 * alone). If the columns do not exist yet (migration 20261117 not applied) the
 * save fails loudly instead of dropping the country and reporting success.
 */
export async function saveUserPreferences(prefs: UserPreferences, userId?: string, clientOverride?: any): Promise<void> {
  const updatedPrefs: UserPreferences = {
    ...prefs,
    updatedAt: new Date().toISOString(),
  };

  const supabase = clientOverride || createClient();
  if (userId && userId !== "local-user") {
    // Explicit column list (object literal). country / country_code are only written when the
    // caller set them, so a save without a country never blanks a stored one.
    // deleted_at: null ensures active preferences writes clear any soft-delete tombstone.
    let { error: upsertError } = await supabase.from("user_preferences").upsert({
      user_id: userId,
      roles: updatedPrefs.roles || [],
      categories: updatedPrefs.categories || [],
      experience_level: updatedPrefs.experienceLevel || null,
      employment_types: updatedPrefs.employmentTypes || [],
      locations: updatedPrefs.locations || [],
      remote_preference: remotePreferenceToWrite(updatedPrefs),
      work_auth: updatedPrefs.workAuth || null,
      min_salary: updatedPrefs.minSalary ?? null,
      salary_currency: updatedPrefs.salaryCurrency || null,
      daily_digest_opt_in: updatedPrefs.dailyDigestOptIn ?? false,
      onboarding_completed: updatedPrefs.onboardingCompleted ?? false,
      eligibility_filter: updatedPrefs.eligibilityFilter ?? true,
      deleted_at: null,
      updated_at: updatedPrefs.updatedAt,
      ...feedConstraintColumns(updatedPrefs),
        ...advancedColumns(updatedPrefs),
      ...(updatedPrefs.country !== undefined ? { country: updatedPrefs.country || null } : {}),
      ...(updatedPrefs.countryCode !== undefined
        ? { country_code: updatedPrefs.countryCode ? updatedPrefs.countryCode.toUpperCase() : null }
        : {}),
    });
    if (upsertError && isMissingDeletedAtColumnError(upsertError)) {
      upsertError = (await supabase.from("user_preferences").upsert({
        user_id: userId,
        roles: updatedPrefs.roles || [],
        categories: updatedPrefs.categories || [],
        experience_level: updatedPrefs.experienceLevel || null,
        employment_types: updatedPrefs.employmentTypes || [],
        locations: updatedPrefs.locations || [],
        remote_preference: remotePreferenceToWrite(updatedPrefs),
        work_auth: updatedPrefs.workAuth || null,
        min_salary: updatedPrefs.minSalary ?? null,
        salary_currency: updatedPrefs.salaryCurrency || null,
        daily_digest_opt_in: updatedPrefs.dailyDigestOptIn ?? false,
        onboarding_completed: updatedPrefs.onboardingCompleted ?? false,
        eligibility_filter: updatedPrefs.eligibilityFilter ?? true,
        updated_at: updatedPrefs.updatedAt,
        ...feedConstraintColumns(updatedPrefs),
        ...advancedColumns(updatedPrefs),
        ...(updatedPrefs.country !== undefined ? { country: updatedPrefs.country || null } : {}),
        ...(updatedPrefs.countryCode !== undefined
          ? { country_code: updatedPrefs.countryCode ? updatedPrefs.countryCode.toUpperCase() : null }
          : {}),
      })).error;
    }

    if (upsertError) {
      if (isMissingAdvancedColumnError(upsertError)) {
        log.error("user_preferences advanced columns missing; refusing to save without them", { migration: ADVANCED_PREFERENCES_MIGRATION });
        throw new Error("Failed to save preferences: this preference storage is not available yet. Please try again later.");
      }
      if (isMissingFeedConstraintColumnError(upsertError)) {
        log.error("user_preferences feed constraint columns missing; refusing to save without them", {
          migration: FEED_CONSTRAINTS_MIGRATION,
        });
        throw new Error("Failed to save preferences: this preference storage is not available yet. Please try again later.");
      }
      if (isMissingCountryColumnError(upsertError)) {
        log.error("user_preferences country columns missing; refusing to save without them", {
          migration: COUNTRY_MIGRATION,
        });
        throw new Error("Failed to save preferences: country storage is not available yet. Please try again later.");
      }
      log.error("Failed to save user_preferences", { error: upsertError });
      throw new Error(`Failed to save preferences: ${upsertError.message || upsertError}`);
    }

    await writeIndustryColumns(supabase, userId, updatedPrefs);
    await writePreferenceExclusionColumns(supabase, userId, updatedPrefs);

  }

  // Cache only after the DB accepted the write, so the local cache never runs ahead of the DB.
  if (typeof window !== "undefined") {
    writePrefsCache(updatedPrefs, userId);
    window.dispatchEvent(new Event("careermonke_preferences_updated"));
  }

  if (userId && userId !== "local-user" && updatedPrefs.onboardingCompleted) {
    await markAccountOnboardingCompleted(supabase, userId, undefined, updatedPrefs.roles);
  }
}

/**
 * Full Sign-Out with clean private cache purge.
 */
export async function signOutUser(): Promise<void> {
  // Announce it first: the SIGNED_OUT listener records an unexpected session loss unless this flag is set, and a
  // reader who chose to sign out must not be told their session expired.
  markIntentionalSignOut();
  const supabase = createClient();
  try {
    /* Bounded, because everything after this - the local purge and the exit - is what the reader needs and none of it
       depends on the server's reply. Four terminal exits await this, and a sign-out that never answers used to leave
       the reader on a page whose session was already gone. */
    await awaitWithBound(supabase.auth.signOut(), TERMINAL_BOUND_MS, "Sign out");
  } catch (e) {
    log.warn("Supabase sign out error:", { error: e });
  }

  if (typeof window !== "undefined") {
    localStorage.removeItem(USER_EMAIL_KEY);
    localStorage.removeItem(USER_PRO_KEY);
    localStorage.removeItem(PREFS_STORAGE_KEY);
    localStorage.removeItem(CANDIDATE_PROFILE_KEY);

    // Purge candidate profile and preferences keys; user-scoped offline work (applications, tailored assets)
    // is preserved under its owner-scoped key and strictly isolated from subsequent users.
    const toRemove: string[] = [];
    for (let i = 0; i < localStorage.length; i++) {
      const k = localStorage.key(i);
      if (
        k &&
        (k.startsWith("careermonke_candidate_profile") ||
          k.startsWith("careermonke_preferences") ||
          k.startsWith("careermonke:profile-draft:"))
      ) {
        toRemove.push(k);
      }
    }
    toRemove.forEach((k) => localStorage.removeItem(k));

    document.cookie = `${USER_EMAIL_KEY}=; path=/; expires=Thu, 01 Jan 1970 00:00:00 GMT`;
    // Row 578: the demo category, its owner stamp, the arrival marker and the onboarding-replaced mark are the
    // reader's own state, and sign-out is where they stop being that reader's device. Leaving them set meant the
    // next person on a shared browser arrived at a device still carrying someone else's pick.
    clearDemoCategoryCookies();
    clearOnboardingReplaced();
    clearCandidateProfileMemoryCache();
    clearTrackerMemoryState();
    window.dispatchEvent(new Event("careermonke_auth_updated"));
    window.dispatchEvent(new Event("careermonke_pro_updated"));
    window.dispatchEvent(new Event("careermonke_profile_updated"));
    window.dispatchEvent(new Event("careermonke_preferences_updated"));
    window.dispatchEvent(new Event("careermonke_tracker_updated"));
  }
}
