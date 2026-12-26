import { CandidateProfile } from "./types";
import { ALLOWED_RESUME_EXTENSIONS, MAX_RESUME_UPLOAD_BYTES } from "./parser";
import { createClient } from "../supabase/client";
import type { TailoredJobResumeResult } from "./atsScorer";
import {
  type TailoredCoverLetterResult,
  computeCandidateFactsHash,
  computeJobHash,
} from "./tailor";

import { educationForRead, educationForStorage, normalizeStoredProfile, placeName, skillsForStorage } from "@/lib/onboarding/resumeProfile";
import { experienceFromTitles, presenceFromRows } from "@/lib/resume/presenceRules";
import { createLogger } from "@/lib/observability/logger";

const log = createLogger({ context: { module: "resume/storage" } });

const PROFILE_STORAGE_KEY = "careermonke_candidate_profile";

/**
 * Default sample profile when a candidate hasn't uploaded a resume yet.
 */
export const DEFAULT_CANDIDATE_PROFILE: CandidateProfile = {
  name: "Software Engineer",
  email: "",
  phone: "",
  location: "Remote / Global",
  headline: "Full-Stack Software Engineer",
  summary: "Results-driven Software Engineer experienced in building resilient web applications, designing backend APIs, and deploying modern cloud systems. Passionate about clean code, high performance, and rapid product delivery.",
  skills: [
    "JavaScript", "TypeScript", "React", "Next.js", "Node.js", "PostgreSQL", "SQL", "Git", "REST API", "Docker", "Tailwind CSS"
  ],
  experience: [
    {
      id: "exp-sample-1",
      company: "Tech Systems",
      role: "Full-Stack Developer",
      startDate: "2022",
      endDate: "Present",
      bullets: [
        "Architected scalable web applications using React, TypeScript, and Node.js microservices.",
        "Optimized database queries and API response times, improving page performance by 35%.",
        "Collaborated with cross-functional product and design teams to deliver weekly releases."
      ],
      needsReview: false
    }
  ],
  education: [
    {
      id: "edu-sample-1",
      degree: "Bachelor of Science in Computer Science",
      institution: "State University",
      year: "2022",
      needsReview: false
    }
  ],
  certifications: ["AWS Certified Cloud Practitioner"],
  updatedAt: new Date().toISOString()
};

export function getCandidateProfileStorageKey(userId?: string | null): string {
  if (userId && userId.trim()) {
    return `careermonke_candidate_profile_${userId.trim()}`;
  }
  return PROFILE_STORAGE_KEY;
}

let memoizedProfile: CandidateProfile | null = null;
let memoizedUserId: string | null = null;
let profileInFlightPromise: Promise<CandidateProfile | null> | null = null;

type ProfileListener = (profile: CandidateProfile | null) => void;
const profileListeners = new Set<ProfileListener>();

export function subscribeCandidateProfile(listener: ProfileListener): () => void {
  profileListeners.add(listener);
  return () => {
    profileListeners.delete(listener);
  };
}

function emitProfileUpdate(profile: CandidateProfile | null) {
  profileListeners.forEach((fn) => {
    try {
      fn(profile);
    } catch (e) {
      log.warn("Profile listener error", { error: e });
    }
  });
}

export function clearCandidateProfileMemoryCache() {
  memoizedProfile = null;
  memoizedUserId = null;
  profileInFlightPromise = null;
}

/**
 * Gets the confirmed candidate profile from local storage and Supabase.
 * Reads are strictly side-effect free: NEVER dispatches careermonke_profile_updated.
 * In-flight calls are deduplicated and in-memory results are memoized by user ID.
 * Returns null if the user has not uploaded and confirmed a resume.
 */
export async function getCandidateProfile(userId?: string, clientOverride?: any): Promise<CandidateProfile | null> {
  // 1. Return in-memory memoized profile immediately if available for this specific user
  if (userId && memoizedUserId === userId && memoizedProfile && memoizedProfile.confirmedAt) {
    return memoizedProfile;
  }

  // 2. If a fetch is already in-flight, reuse it so concurrent calls coalesce into 1 request
  if (profileInFlightPromise) {
    return profileInFlightPromise;
  }

  profileInFlightPromise = (async () => {
    let resolvedUserId = userId;
    let userEmail: string | undefined = undefined;

    const getSupabase = () => clientOverride || createClient();

    // Resolve active session user if userId was not provided
    try {
      if (!resolvedUserId) {
        const supabase = getSupabase();
        const { data: { session } } = await supabase.auth.getSession();
        if (session?.user) {
          resolvedUserId = session.user.id;
          userEmail = session.user.email;
        } else {
          const { data: { user } } = await supabase.auth.getUser();
          resolvedUserId = user?.id;
          userEmail = user?.email;
        }
      }
    } catch {
      // Unauthenticated or test context
    }

    // 3. Check in-memory memoized profile for the resolved user
    if (resolvedUserId && memoizedUserId === resolvedUserId && memoizedProfile?.confirmedAt) {
      return memoizedProfile;
    }

    // Guest / unauthenticated users have no confirmed candidate profile
    if (!resolvedUserId) {
      memoizedProfile = null;
      memoizedUserId = null;
      return null;
    }

    const scopedKey = getCandidateProfileStorageKey(resolvedUserId);

    // 4. Try fetching from Supabase for this specific user. A read that answers with no row at all is the source of
    // truth: only that answer, or a read that fails, decides the local copy below. A flaky network must never erase
    // a reader's profile, and a stale copy must never resurrect a deleted one.
    let serverAnsweredWithoutRow = false;
    try {
      const supabase = getSupabase();
      const queryPromise = supabase
        .from("candidate_profiles")
        .select("*")
        .eq("user_id", resolvedUserId)
        .maybeSingle();

      const timeoutPromise = new Promise<{ data: null; error: Error }>((resolve) =>
        setTimeout(() => resolve({ data: null, error: new Error("Profile query timeout") }), 4000)
      );

      const { data, error } = await Promise.race([queryPromise, timeoutPromise]);

      if (!error && !data) serverAnsweredWithoutRow = true;

      if (!error && data && data.confirmed_at) {
        const remoteProfile: CandidateProfile = {
          name: data.name || "",
          email: data.email || userEmail || "",
          phone: data.phone || "",
          // The profile page and the resume review panel read the row through here, not through the onboarding
          // parse, so a stored non-place has to be dropped at this door too (row 34, 20 Dec): a row carrying
          // "Python, SQL" was shown on /profile as the reader's location and fed location scoring. Same check the
          // write side uses; a null costs the reader the location fit, a wrong one costs them jobs they never see.
          location: placeName(data.location) || "",
          headline: data.headline || "",
          summary: data.summary || "",
          skills: data.skills || [],
          experience: data.experience_json || [],
          // The reader is the last path that applied this rule (row 215, 20 Dec): the ranker has always cleaned
          // education through finalize and the writers clean since educationForStorage landed, so a legacy row showed
          // a person "University / College" as their school in the one place they are most likely to check. Same rule
          // here; the entry's own id and any field of study the reader typed survive it.
          education: educationForRead(data.education_json),
          certifications: data.certifications || [],
          rawText: data.raw_resume_text || "",
          confirmedAt: data.confirmed_at,
          updatedAt: data.updated_at,
        };
        // CRITICAL: Silent local write only (reads are side-effect free, NEVER dispatch profile_updated)
        saveCandidateProfileLocally(remoteProfile, false, resolvedUserId);
        memoizedProfile = remoteProfile;
        memoizedUserId = resolvedUserId;
        return remoteProfile;
      }
    } catch (err) {
      log.warn("Could not fetch remote candidate profile from Supabase:", { error: err });
    }

    // 4b. The server answered and holds no row at all for this user, so that answer wins: the local copy is a
    // mirror of a resume that no longer exists. Serving it is how a deleted resume came back on the next load
    // (measured 15 Dec on the QA Pro account: candidate_profiles held no row and the card still drew from here).
    // A row that exists but is not confirmed yet is deliberately NOT this case: that is a resume mid-parse, and
    // dropping the local copy there would blank a profile that is about to be confirmed. It falls through to the
    // local copy like a failed read does.
    if (serverAnsweredWithoutRow) {
      if (typeof window !== "undefined") {
        try {
          localStorage.removeItem(PROFILE_STORAGE_KEY);
          localStorage.removeItem(scopedKey);
        } catch (e) {
          log.warn("Could not drop the stale local candidate profile", { error: e });
        }
      }
      memoizedProfile = null;
      memoizedUserId = resolvedUserId;
      return null;
    }

    // 5. If the Supabase read failed, or the server holds a row that is still unconfirmed, check strictly
    // user-scoped localStorage
    if (typeof window !== "undefined") {
      try {
        // Clean up legacy un-scoped key if present to prevent cross-account leak
        if (localStorage.getItem(PROFILE_STORAGE_KEY)) {
          localStorage.removeItem(PROFILE_STORAGE_KEY);
        }

        const stored = localStorage.getItem(scopedKey);
        if (stored) {
          const parsed = JSON.parse(stored);
          if (parsed && parsed.confirmedAt) {
            memoizedProfile = parsed;
            memoizedUserId = resolvedUserId;
            return parsed;
          }
        }
      } catch (e) {
        log.warn("Could not read local candidate profile", { error: e });
      }
    }

    // Fresh accounts start completely empty
    memoizedProfile = null;
    memoizedUserId = resolvedUserId;
    return null;
  })().finally(() => {
    profileInFlightPromise = null;
  });

  return profileInFlightPromise;
}

/**
 * What onboarding read from the current resume file, for a reader with no confirmed profile. Null when no parse is usable:
 * the rule is presenceFromRows, the one the feed and /resume ask, so the surfaces cannot disagree about one file.
 * Not cached: Finish, or an edit on /profile, writes the confirmed row that replaces it.
 */
export async function getOnboardingResumeFacts(userId: string, clientOverride?: any): Promise<CandidateProfile | null> {
  try {
    const supabase = clientOverride || createClient();
    const read = (table: string, columns: string) => supabase.from(table).select(columns).eq("user_id", userId).maybeSingle();
    const [upload, parse, row] = await Promise.all([
      read("onboarding_resume_uploads", "storage_path"),
      read("onboarding_resume_profiles", "profile, parse_status, source_storage_path, parsed_at"),
      read("candidate_profiles", "email, phone, confirmed_at"),
    ]);
    // A confirmed profile that failed to load is not missing: an edit over these facts would replace it.
    if (row.error || row.data?.confirmed_at) return null;
    const usable = presenceFromRows(upload.error ? null : upload.data, !upload.error, parse.error ? null : parse.data).usable;
    const facts = usable ? normalizeStoredProfile(parse.data.profile) : null;
    if (!facts) return null;
    return {
      name: "",
      email: row.data?.email || "",
      phone: row.data?.phone || "",
      location: facts.location || "",
      headline: "",
      summary: "",
      skills: facts.skills,
      experience: experienceFromTitles(facts.jobTitles),
      education: facts.education.map((entry, i) => ({ id: `edu-onboarding-${i + 1}`, ...entry })),
      certifications: [],
      updatedAt: parse.data.parsed_at,
    };
  } catch (error) {
    log.warn("Could not read the onboarding resume", { error });
    return null;
  }
}

/**
 * Saves candidate profile to local storage. Only user-initiated actions dispatch profile_updated.
 */
export function saveCandidateProfileLocally(
  profile: CandidateProfile,
  dispatchEvent = true,
  userId?: string
) {
  if (typeof window !== "undefined") {
    try {
      const targetUserId = userId || memoizedUserId;
      const storageKey = getCandidateProfileStorageKey(targetUserId);
      localStorage.setItem(storageKey, JSON.stringify(profile));
      if (targetUserId && storageKey !== PROFILE_STORAGE_KEY) {
        localStorage.removeItem(PROFILE_STORAGE_KEY);
      }
      memoizedProfile = profile;
      if (targetUserId) {
        memoizedUserId = targetUserId;
      }
      if (dispatchEvent) {
        window.dispatchEvent(new Event("careermonke_profile_updated"));
        emitProfileUpdate(profile);
      }
    } catch (e) {
      log.warn("Could not save candidate profile locally", { error: e });
    }
  }
}

/**
 * Saves confirmed candidate profile to both local storage and Supabase
 */
export async function saveConfirmedCandidateProfile(profile: CandidateProfile): Promise<void> {
  const updatedProfile: CandidateProfile = {
    ...profile,
    // Cleaned before it is saved anywhere, so local storage and the row agree: candidate_profiles is scored as
    // stored by the ranker's second door, which trims and dedupes but does not clean.
    skills: skillsForStorage(profile.skills),
    confirmedAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const supabase = createClient();
  const { data: { session } } = await supabase.auth.getSession();
  const user = session?.user || (await supabase.auth.getUser()).data.user;

  saveCandidateProfileLocally(updatedProfile, true, user?.id);

  // A save with no session used to fall through this whole block and resolve as if it had written the row: the
  // profile was in localStorage only, the page looked empty on the next load, and nothing said why. A save that
  // cannot reach the server is a failure, not a no-op.
  if (!user) {
    throw new Error(
      "Your session expired before your resume could be saved. Sign in again and press Confirm & save."
    );
  }

  {
    const payload: any = {
      user_id: user.id,
      name: updatedProfile.name,
      email: updatedProfile.email || user.email,
      phone: updatedProfile.phone,
      headline: updatedProfile.headline,
      summary: updatedProfile.summary,
      skills: updatedProfile.skills,
      experience_json: updatedProfile.experience,
      // Cleaned the way the parse cleans it (divergence cell, 20 Dec): a placeholder degree, a free-text year and an
      // over-long list were stored here exactly as given, while the onboarding parse stored the cleaned shape.
      education_json: educationForStorage(updatedProfile.education),
      certifications: updatedProfile.certifications,
      raw_resume_text: updatedProfile.rawText,
      confirmed_at: updatedProfile.confirmedAt,
      updated_at: updatedProfile.updatedAt,
    };

    // The write door (row 34, 20 Dec): whatever the client holds is stored here, and the profile page then shows it
    // and the ranker scores it. A resume with no place in it had "Python, SQL" stored this way. Only a value that
    // names a place is written; the parse path already checks, this closes the door a client object can carry past it.
    const cleanedLocation = placeName(updatedProfile.location);
    if (cleanedLocation) {
      payload.location = cleanedLocation;
    }

    let { error } = await supabase.from("candidate_profiles").upsert(payload);

    // If live table doesn't have location column yet, retry without location
    if (error && (error.message?.includes("location") || error.code === "42703")) {
      delete payload.location;
      const retry = await supabase.from("candidate_profiles").upsert(payload);
      error = retry.error;
    }

    if (error) {
      log.error("Failed to sync candidate profile to Supabase:", { error: error });
      // Owner report 11 Dec: the browser write failed for a signed-in user and the only trace was this
      // log line, so the page went back to its empty state with the file already in storage and no error
      // on screen. Retry once through the server route, which writes with the service role from the
      // verified session: a policy or column the deployed schema does not carry can no longer swallow the
      // save, and when the route also fails its message is the one the user is shown.
      const serverError = await saveCandidateProfileViaServer(
        payload,
        session?.access_token
      );
      if (serverError) {
        throw new Error(serverError);
      }
    }
  }
}

/**
 * Server-side fallback for the confirmed-profile write.
 *
 * The browser upsert runs under the caller's own JWT and RLS. When that fails, this posts the same row to
 * /api/resume/profile, which re-reads the session server-side and writes with the service role. Returns null
 * on success, or the message to show the user on failure.
 */
async function saveCandidateProfileViaServer(
  payload: Record<string, unknown>,
  accessToken?: string
): Promise<string | null> {
  if (!accessToken) {
    return "Your session expired before your resume could be saved. Sign in again and press Confirm & save.";
  }
  try {
    const res = await fetch("/api/resume/profile", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${accessToken}`,
      },
      body: JSON.stringify({ profile: payload }),
    });
    if (res.ok) return null;
    let message = "";
    try {
      const body = await res.json();
      message = typeof body?.error === "string" ? body.error : "";
    } catch {
      message = "";
    }
    return message || `Your resume could not be saved (HTTP ${res.status}).`;
  } catch (err: any) {
    return err?.message
      ? `Your resume could not be saved: ${err.message}`
      : "Your resume could not be saved. Check your connection and try again.";
  }
}

/**
 * Newest resume FILE already in the private bucket for this user, or null. A subfolder is not a file: see the
 * filter below, which is what keeps an onboarding-only account from being read as "file saved, details unconfirmed".
 *
 * Upload writes the bytes before any profile row exists, so a user whose save failed has a file and no row.
 * The page uses this to tell those two states apart instead of painting the empty card over a stored resume.
 * Never throws: a storage read failure means "unknown", which reads as no file.
 */
export async function getLatestResumeFile(userId?: string): Promise<string | null> {
  try {
    const supabase = createClient();
    let resolvedUserId = userId;
    if (!resolvedUserId) {
      const { data: { session } } = await supabase.auth.getSession();
      resolvedUserId = session?.user?.id;
    }
    if (!resolvedUserId) return null;
    const { data, error } = await supabase.storage
      .from(RESUME_STORAGE_BUCKET)
      .list(resolvedUserId, { limit: 10, sortBy: { column: "created_at", order: "desc" } });
    if (error || !Array.isArray(data) || data.length === 0) return null;
    /* Only objects are files. list() also returns a subfolder as an entry, and an onboarding upload lives at
       <uid>/onboarding/<file> (buildResumeStoragePath) while a Resume-page upload lives at <uid>/<ts>_<name>. So for
       an account that has only ever uploaded at onboarding Step 2, the first entry is the folder "onboarding", and
       taking it blindly returned "<uid>/onboarding" as though it were the file. /resume then believed a stored file
       existed, skipped the onboarding read entirely (`if (!latest)`), and told a reader whose resume had been parsed
       and was being ranked with that "its details were not confirmed... Upload it again". Folder entries carry no id;
       objects do. */
    const newest = data.find((entry: any) => Boolean(entry) && Boolean(entry.id) && Boolean(entry.name));
    return newest?.name ? `${resolvedUserId}/${newest.name}` : null;
  } catch {
    return null;
  }
}

export const saveCandidateProfileToSupabase = saveConfirmedCandidateProfile;

/**
 * Deletes candidate profile from local storage and Supabase
 */
export async function deleteCandidateProfile(): Promise<void> {
  // The delete has to be able to fail loudly. It used to skip when the session read came back empty, swallow a
  // thrown error, and ignore the response - so a delete that removed nothing still ended in a success toast
  // (measured 15 Dec on the QA Pro account). Every one of those paths now throws, and the caller reports it.
  const supabase = createClient();
  const { data: { user }, error: userError } = await supabase.auth.getUser();
  if (userError || !user) {
    throw new Error("Your session expired before your resume could be deleted. Sign in again and try once more.");
  }

  // Server first, in both stores. candidate_profiles holds the facts the profile page and the scorer read;
  // onboarding_resume_uploads and onboarding_resume_profiles hold the document and the parse, and only the
  // service-role route can remove those. A delete that covers one store is what left a reader being scored from a
  // resume the product said it had deleted.
  const { error: profileError } = await supabase.from("candidate_profiles").delete().eq("user_id", user.id);
  if (profileError) {
    throw new Error(`Your resume facts were not deleted: ${profileError.message}`);
  }

  const { data: { session } } = await supabase.auth.getSession();
  const token = session?.access_token;
  if (!token) {
    throw new Error("Your session expired before your resume could be deleted. Sign in again and try once more.");
  }
  const res = await fetch("/api/onboarding/resume", {
    method: "DELETE",
    headers: { Authorization: `Bearer ${token}` },
  });
  if (!res.ok) {
    const body = await res.json().catch(() => ({}));
    throw new Error(
      `Your resume facts were deleted, but the stored resume could not be removed${body?.code ? ` (${body.code})` : ""}. Try again, or contact support if it keeps failing.`
    );
  }

  // Local state goes last, and only once the server has nothing left. The page reloads the profile when this
  // module says it changed, and that reload re-caches whatever the server still returns - doing this before the
  // server deletes put the deleted profile straight back into the cache, so the next load drew the reader's
  // "deleted" resume out of it (measured 15 Dec: candidate_profiles was empty and the card still showed the
  // resume). The key comes from the session user, not from the memoized one, which is not set on every page.
  clearCandidateProfileMemoryCache();
  if (typeof window !== "undefined") {
    try {
      localStorage.removeItem(PROFILE_STORAGE_KEY);
      localStorage.removeItem(getCandidateProfileStorageKey(user.id));
      window.dispatchEvent(new Event("careermonke_profile_updated"));
      emitProfileUpdate(null);
    } catch (e) {
      log.warn("Could not remove local candidate profile", { error: e });
    }
  }
}

export const TAILORED_RESUME_PREFIX = "careermonke_tailored_resume_";
export const TAILORED_COVER_LETTER_PREFIX = "careermonke_tailored_cover_letter_";
export const COVER_LETTER_CACHE_VERSION = 2;

export function getScopedTailoredResumeKey(jobId: string, ownerId?: string | null): string | null {
  const resolvedOwner = ownerId?.trim() || null;
  if (!resolvedOwner) return null;
  if (resolvedOwner === "guest") {
    return `${TAILORED_RESUME_PREFIX}guest_${jobId}`;
  }
  return `${TAILORED_RESUME_PREFIX}${resolvedOwner}_${jobId}`;
}

export function getScopedTailoredCoverLetterKey(jobId: string, ownerId?: string | null): string | null {
  const resolvedOwner = ownerId?.trim() || null;
  if (!resolvedOwner) return null;
  if (resolvedOwner === "guest") {
    return `${TAILORED_COVER_LETTER_PREFIX}guest_${jobId}`;
  }
  return `${TAILORED_COVER_LETTER_PREFIX}${resolvedOwner}_${jobId}`;
}

/**
 * Gets cached job-specific tailored resume from localStorage (synchronous).
 * Scoped by verified authenticated Supabase user ID to prevent cross-account contamination.
 * Unowned legacy keys are never attached or read by signed-in accounts.
 */
export function getCachedTailoredResume(
  jobId: string,
  expectedHash?: string,
  ownerId?: string | null
): TailoredJobResumeResult | null {
  if (typeof window === "undefined" || !jobId) return null;
  try {
    const storageKey = getScopedTailoredResumeKey(jobId, ownerId);
    if (!storageKey) return null;
    const raw = localStorage.getItem(storageKey);
    if (raw) {
      const parsed = JSON.parse(raw) as TailoredJobResumeResult;
      if (parsed.tailoringSource === "ai") {
        if (expectedHash && parsed.sourceHash && parsed.sourceHash !== expectedHash) {
          localStorage.removeItem(storageKey);
          return null;
        }
        if (parsed.operationVersion && parsed.operationVersion !== "1.0") {
          localStorage.removeItem(storageKey);
          return null;
        }
      }
      return parsed;
    }
  } catch (e) {
    log.warn(`Could not read cached tailored resume for ${jobId}`, { error: e });
  }
  return null;
}

/**
 * Persists job-specific tailored resume into scoped localStorage and Supabase.
 */
export function saveCachedTailoredResume(
  jobId: string,
  data: TailoredJobResumeResult,
  ownerId?: string | null
): void {
  if (typeof window === "undefined" || !jobId) return;
  const resolvedOwner = ownerId?.trim() || null;
  const storageKey = getScopedTailoredResumeKey(jobId, resolvedOwner);
  if (!storageKey) {
    log.warn(`[TailoredCache] Refusing to persist tailored resume for ${jobId}: explicit verified owner or "guest" required; missing owner will not be saved as guest work.`);
    return;
  }
  try {
    localStorage.setItem(storageKey, JSON.stringify(data));
  } catch (e) {
    log.warn(`Could not save cached tailored resume for ${jobId}`, { error: e });
  }

  // Asynchronously persist to Supabase for multi-device / multi-user persistence if authenticated
  if (resolvedOwner && resolvedOwner !== "guest") {
    saveTailoredResumeToSupabase(jobId, data, resolvedOwner).catch((err) => {
      log.warn(`Could not sync tailored resume to Supabase for ${jobId}:`, { error: err });
    });
  }
}

/**
 * Persists tailored resume directly to Supabase table `tailored_resumes`.
 */
export async function saveTailoredResumeToSupabase(
  jobId: string,
  data: TailoredJobResumeResult,
  ownerId?: string | null
): Promise<void> {
  const resolvedOwner = ownerId?.trim() || null;
  if (!resolvedOwner || resolvedOwner === "guest") return; // Guests never persist to Supabase user tables

  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user || user.id !== resolvedOwner) return;

    await supabase.from("tailored_resumes").upsert(
      {
        user_id: user.id,
        job_id: jobId,
        job_title: data.jobTitle,
        company: data.company,
        ats_score: data.atsScore,
        tailored_data: data,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id, job_id" }
    );
  } catch (err) {
    // Graceful fallback if table is not yet migrated or user is offline
  }
}

/**
 * Fetches tailored resume from Supabase if not found locally.
 */
export async function getTailoredResumeAsync(
  jobId: string,
  expectedHash?: string,
  ownerId?: string | null
): Promise<TailoredJobResumeResult | null> {
  const resolvedOwner = ownerId?.trim() || null;
  const local = getCachedTailoredResume(jobId, expectedHash, resolvedOwner);
  if (local) return local;

  if (!resolvedOwner) return null; // Guests do not have Supabase remote storage

  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user || user.id !== resolvedOwner) return null;

    const { data, error } = await supabase
      .from("tailored_resumes")
      .select("tailored_data")
      .eq("user_id", user.id)
      .eq("job_id", jobId)
      .maybeSingle();

    if (!error && data?.tailored_data) {
      const parsed = data.tailored_data as TailoredJobResumeResult;
      if (parsed.tailoringSource === "ai") {
        if (expectedHash && parsed.sourceHash && parsed.sourceHash !== expectedHash) {
          return null;
        }
        if (parsed.operationVersion && parsed.operationVersion !== "1.0") {
          return null;
        }
      }
      if (typeof window !== "undefined") {
        const storageKey = getScopedTailoredResumeKey(jobId, resolvedOwner);
        if (storageKey) {
          localStorage.setItem(storageKey, JSON.stringify(parsed));
        }
      }
      return parsed;
    }
  } catch (err) {}

  return null;
}

export interface CoverLetterCacheValidationContext {
  candidateFactsHash?: string;
  jobHash?: string;
  candidate?: CandidateProfile | null;
  job?: { id?: string; title?: string; company?: string; description?: string } | null;
}

/**
 * Gets cached job-specific cover letter from localStorage (synchronous).
 * Scoped by verified authenticated Supabase user ID.
 *
 * Enforces Audit F03 invalidation:
 * - Rejects and purges unversioned legacy entries (cacheVersion missing or != COVER_LETTER_CACHE_VERSION).
 * - Rejects and purges entries missing candidateFactsHash or jobHash.
 * - Rejects and purges entries where candidateFactsHash or jobHash mismatch current candidate/job facts.
 */
export function getCachedTailoredCoverLetter(
  jobId: string,
  ownerId?: string | null,
  validationContext?: CoverLetterCacheValidationContext
): TailoredCoverLetterResult | null {
  if (typeof window === "undefined" || !jobId) return null;
  try {
    const storageKey = getScopedTailoredCoverLetterKey(jobId, ownerId);
    if (!storageKey) return null;
    const raw = localStorage.getItem(storageKey);
    if (!raw) return null;

    let parsed: TailoredCoverLetterResult | null = null;
    try {
      parsed = JSON.parse(raw);
    } catch {
      localStorage.removeItem(storageKey);
      return null;
    }

    // 1. Version check: Every unversioned legacy entry is rejected and purged (F03 fix)
    if (!parsed || parsed.cacheVersion !== COVER_LETTER_CACHE_VERSION) {
      localStorage.removeItem(storageKey);
      return null;
    }

    // 2. Hash presence check
    if (!parsed.candidateFactsHash || !parsed.jobHash) {
      localStorage.removeItem(storageKey);
      return null;
    }

    // 3. Hash mismatch check against current candidate/job facts
    const expectedCandidateHash =
      validationContext?.candidateFactsHash ||
      (validationContext?.candidate ? computeCandidateFactsHash(validationContext.candidate) : undefined);
    const expectedJobHash =
      validationContext?.jobHash ||
      (validationContext?.job ? computeJobHash(validationContext.job) : undefined);

    if (expectedCandidateHash && parsed.candidateFactsHash !== expectedCandidateHash) {
      localStorage.removeItem(storageKey);
      return null;
    }

    if (expectedJobHash && parsed.jobHash !== expectedJobHash) {
      localStorage.removeItem(storageKey);
      return null;
    }

    return parsed;
  } catch (e) {
    log.warn(`Could not read cached tailored cover letter for ${jobId}`, { error: e });
  }
  return null;
}

/**
 * Purges tailored cover letter from localStorage and Supabase.
 */
export function purgeTailoredCoverLetter(jobId: string, ownerId?: string | null): void {
  if (typeof window === "undefined" || !jobId) return;
  const resolvedOwner = ownerId?.trim() || null;
  const storageKey = getScopedTailoredCoverLetterKey(jobId, resolvedOwner);
  if (storageKey) {
    try {
      localStorage.removeItem(storageKey);
    } catch (e) {
      log.warn(`Could not purge local cover letter cache for ${jobId}`, { error: e });
    }
  }
  if (resolvedOwner && resolvedOwner !== "guest") {
    try {
      const supabase = createClient();
      supabase.auth.getUser().then((res: any) => {
        const user = res?.data?.user;
        if (user && user.id === resolvedOwner) {
          supabase
            .from("tailored_resumes")
            .update({ cover_letter_data: null, updated_at: new Date().toISOString() })
            .eq("user_id", user.id)
            .eq("job_id", jobId)
            .then(() => {})
            .catch(() => {});
        }
      }).catch(() => {});
    } catch (err) {}
  }
}

/**
 * Persists job-specific cover letter into scoped localStorage and Supabase.
 */
export function saveCachedTailoredCoverLetter(
  jobId: string,
  data: TailoredCoverLetterResult,
  ownerId?: string | null
): void {
  if (typeof window === "undefined" || !jobId) return;
  const resolvedOwner = ownerId?.trim() || null;
  const storageKey = getScopedTailoredCoverLetterKey(jobId, resolvedOwner);
  if (!storageKey) {
    log.warn(`[TailoredCache] Refusing to persist tailored cover letter for ${jobId}: explicit verified owner or "guest" required; missing owner will not be saved as guest work.`);
    return;
  }

  // Ensure current cacheVersion and generatorId are always written
  const versionedData: TailoredCoverLetterResult = {
    ...data,
    cacheVersion: data.cacheVersion ?? COVER_LETTER_CACHE_VERSION,
    generatorId: data.generatorId ?? "rules-v2",
  };

  try {
    localStorage.setItem(storageKey, JSON.stringify(versionedData));
  } catch (e) {
    log.warn(`Could not save cached tailored cover letter for ${jobId}`, { error: e });
  }

  // Asynchronously persist to Supabase for multi-device / multi-user persistence if authenticated
  if (resolvedOwner && resolvedOwner !== "guest") {
    saveTailoredCoverLetterToSupabase(jobId, versionedData, resolvedOwner).catch((err) => {
      log.warn(`Could not sync tailored cover letter to Supabase for ${jobId}:`, { error: err });
    });
  }
}

/**
 * Persists tailored cover letter directly to Supabase table `tailored_resumes`.
 */
export async function saveTailoredCoverLetterToSupabase(
  jobId: string,
  data: TailoredCoverLetterResult,
  ownerId?: string | null
): Promise<void> {
  const resolvedOwner = ownerId?.trim() || null;
  if (!resolvedOwner || resolvedOwner === "guest") return;

  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user || user.id !== resolvedOwner) return;

    await supabase.from("tailored_resumes").upsert(
      {
        user_id: user.id,
        job_id: jobId,
        job_title: data.jobTitle,
        company: data.company,
        cover_letter_data: data,
        updated_at: new Date().toISOString(),
      },
      { onConflict: "user_id, job_id" }
    );
  } catch (err) {
    // Graceful fallback if table is not yet migrated or offline
  }
}

/**
 * Fetches tailored cover letter from Supabase if not found locally.
 *
 * Enforces Audit F03 invalidation:
 * - Skips unversioned legacy remote rows without writing them back to localStorage.
 * - Skips remote rows missing candidateFactsHash or jobHash without writing to localStorage.
 * - Skips remote rows with mismatched hashes without writing to localStorage.
 */
export async function getTailoredCoverLetterAsync(
  jobId: string,
  ownerId?: string | null,
  validationContext?: CoverLetterCacheValidationContext
): Promise<TailoredCoverLetterResult | null> {
  const resolvedOwner = ownerId?.trim() || null;
  const local = getCachedTailoredCoverLetter(jobId, resolvedOwner, validationContext);
  if (local) return local;

  if (!resolvedOwner || resolvedOwner === "guest") return null;

  try {
    const supabase = createClient();
    const { data: { user } } = await supabase.auth.getUser();
    if (!user || user.id !== resolvedOwner) return null;

    const { data, error } = await supabase
      .from("tailored_resumes")
      .select("cover_letter_data")
      .eq("user_id", user.id)
      .eq("job_id", jobId)
      .maybeSingle();

    if (!error && data?.cover_letter_data) {
      const parsed = data.cover_letter_data as TailoredCoverLetterResult;

      // 1. Version check: Unversioned legacy remote entries are skipped and NOT written back to localStorage
      if (!parsed || parsed.cacheVersion !== COVER_LETTER_CACHE_VERSION) {
        return null;
      }

      // 2. Hash presence check
      if (!parsed.candidateFactsHash || !parsed.jobHash) {
        return null;
      }

      // 3. Hash mismatch check against current candidate/job facts
      const expectedCandidateHash =
        validationContext?.candidateFactsHash ||
        (validationContext?.candidate ? computeCandidateFactsHash(validationContext.candidate) : undefined);
      const expectedJobHash =
        validationContext?.jobHash ||
        (validationContext?.job ? computeJobHash(validationContext.job) : undefined);

      if (expectedCandidateHash && parsed.candidateFactsHash !== expectedCandidateHash) {
        return null;
      }

      if (expectedJobHash && parsed.jobHash !== expectedJobHash) {
        return null;
      }

      // Valid and version-current: sync to localStorage
      if (typeof window !== "undefined") {
        const storageKey = getScopedTailoredCoverLetterKey(jobId, resolvedOwner);
        if (storageKey) {
          localStorage.setItem(storageKey, JSON.stringify(parsed));
        }
      }
      return parsed;
    }
  } catch (err) {}

  return null;
}

export const RESUME_STORAGE_BUCKET = "resumes";
export const RESUME_BUCKET_CONFIG = {
  id: RESUME_STORAGE_BUCKET,
  public: false,
} as const;

export function isOwnerScopedResumePath(objectPath: string, userId: string): boolean {
  if (!objectPath || !userId) return false;
  const trimmedPath = objectPath.trim();
  const trimmedUserId = userId.trim();
  if (!trimmedPath || !trimmedUserId) return false;
  if (trimmedPath.includes("..") || trimmedPath.startsWith("/")) return false;
  return trimmedPath.startsWith(`${trimmedUserId}/`) && trimmedPath.length > trimmedUserId.length + 1;
}

/**
 * Uploads a resume file to the private `resumes` storage bucket under `${user.id}/${sanitizedFileName}`.
 * Never creates or returns a public URL.
 */
export async function uploadResumeFile(
  file: Blob | File | ArrayBuffer | Uint8Array,
  fileName: string,
  clientOverride?: any
): Promise<{ path: string; signedUrl: string }> {
  const supabase = clientOverride || createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user?.id) {
    throw new Error("Unauthorized: signed-in user required to upload resume file.");
  }

  const safeName = (fileName || "resume.pdf").replace(/[^a-zA-Z0-9._-]/g, "_");
  const objectPath = `${user.id}/${Date.now()}_${safeName}`;
  if (!isOwnerScopedResumePath(objectPath, user.id)) {
    throw new Error("Forbidden: invalid resume storage path.");
  }

  // Server-side enforcement of the same type/size rules the client applies
  // (Backend sheet rank 70). Uploads that bypass client validation are
  // rejected here too; error strings mirror the client validator exactly.
  const safeExtParts = safeName.split(".");
  const safeExt = safeExtParts.length > 1 ? safeExtParts.pop()!.toLowerCase().trim() : "";
  if (!safeExt || !ALLOWED_RESUME_EXTENSIONS.has(safeExt)) {
    throw new Error("Unsupported file format. Please upload a PDF, DOCX, TXT, or MD document.");
  }
  const byteSize =
    typeof (file as { size?: unknown })?.size === "number"
      ? (file as { size: number }).size
      : file instanceof ArrayBuffer
        ? file.byteLength
        : file instanceof Uint8Array
          ? file.byteLength
          : null;
  if (byteSize !== null && (byteSize <= 0 || byteSize > MAX_RESUME_UPLOAD_BYTES)) {
    throw new Error("File size exceeds 10MB limit. Please upload a smaller document.");
  }

  const bucket = supabase.storage.from(RESUME_STORAGE_BUCKET);
  const { error: uploadError } = await bucket.upload(objectPath, file, {
    upsert: true,
  });
  if (uploadError) {
    throw new Error(`Failed to upload resume file: ${uploadError.message}`);
  }

  const signedUrl = await getResumeSignedUrl(objectPath, 300, supabase);
  return { path: objectPath, signedUrl };
}

/**
 * Generates a short-lived signed URL for a resume file in the private `resumes` bucket.
 * Strictly enforces owner-only access (`${user.id}/...`) and never uses public URLs.
 */
export async function getResumeSignedUrl(
  objectPath: string,
  expiresInSeconds = 300,
  clientOverride?: any
): Promise<string> {
  const supabase = clientOverride || createClient();
  const { data: { user }, error: authError } = await supabase.auth.getUser();
  if (authError || !user?.id) {
    throw new Error("Unauthorized: signed-in user required to access resume file.");
  }

  if (!isOwnerScopedResumePath(objectPath, user.id)) {
    throw new Error("Forbidden: resume file access is restricted to its owner.");
  }

  const boundedExpiry = Math.max(30, Math.min(3600, Math.floor(expiresInSeconds)));
  const bucket = supabase.storage.from(RESUME_STORAGE_BUCKET);
  const { data, error } = await bucket.createSignedUrl(objectPath, boundedExpiry);
  if (error || !data?.signedUrl) {
    throw new Error(error?.message || "Failed to create signed URL for resume file.");
  }

  return data.signedUrl;
}

export {
  calculateProfileCompletion,
  type ProfileCompletionInput,
  type ProfileCompletionResult,
  type ProfileCompletionPreferences,
} from "./completion";



