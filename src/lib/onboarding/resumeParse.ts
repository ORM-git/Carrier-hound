/**
 * src/lib/onboarding/resumeParse.ts
 *
 * Orchestrates "uploaded onboarding resume -> structured profile":
 *   1. extract text server-side (resumeText.ts)
 *   2. deterministic parse (always) + the existing AI resume_extraction operation through
 *      executeAiCore, which applies the existing AI rate limits, quota, entitlement,
 *      kill switch and output validation. Any AI refusal or error falls back to rules.
 *   3. save privately in public.onboarding_resume_profiles (service role; owner-read only)
 *
 * Nothing here throws: every failure becomes a `failed` outcome so the upload still succeeds.
 */

import { executeAiCore } from "@/lib/ai/serviceHandler";
import { createLogger } from "@/lib/observability/logger";
import { extractResumeText, isLineBreakArtifact, repairLineBreakArtifact, type ResumeTextFailure } from "./resumeText";
import {
  EMPTY_RESUME_PROFILE,
  extractResumeContact,
  hasProfileSignal,
  mergeAiProfile,
  normalizeStoredProfile,
  parseResumeProfileRules,
  profileFromCandidateRow,
  type OnboardingResumeProfile,
} from "./resumeProfile";
import type { ResumeKind } from "./step2Resume";

const log = createLogger({ context: { module: "onboarding/resumeParse" } });

export const RESUME_PROFILES_TABLE = "onboarding_resume_profiles";
/** Upper bound on the AI step so a slow provider never stalls the upload response. */
export const AI_PARSE_TIMEOUT_MS = 4000;

export type ResumeParseStatus = "parsed" | "failed";

/**
 * The reason as the database will accept it tonight.
 *
 * onboarding_resume_profiles.failure_reason has CHECK (failure_reason IN ('no_text','scanned_pdf','parse_error')), so
 * the two reasons added on 19 Dec 2026 - not_a_resume and garbled_text - cannot be stored yet: the save RPC writes the
 * reason straight through and an unknown value fails the row, which would tell the reader we could not save what we
 * read. TEMPORARY SHAPE: the outcome object and the API response carry the real reason (that is what the reader is
 * told), and only the stored copy is folded back to parse_error. When the constraint is widened to the five values -
 * written down as owed on 19 Dec 2026 - this function and its one call site are deleted, and nothing else changes,
 * because the internal names are already the final ones.
 */
export function storedFailureReason(reason: ResumeTextFailure): ResumeTextFailure {
  return reason === "not_a_resume" || reason === "garbled_text" ? "parse_error" : reason;
}

export interface ResumeParseOutcome {
  status: ResumeParseStatus;
  source: "ai" | "rules" | null;
  failureReason: ResumeTextFailure | null;
  profile: OnboardingResumeProfile;
  /** The reader's own email and phone from the same parse. Never stored in the ranking row - the one table
   *  that takes them is candidate_profiles, through saveOnboardingContact below. Optional because an outcome built by
   *  hand (a fixture, a failed parse from another caller) has no contact to report, and saveOnboardingContact treats
   *  an absent one as "nothing to write". */
  contact?: { email: string; phone: string };
}

export interface AiContext {
  clientIp: string;
  authHeader: string;
  env?: Record<string, any>;
  supabaseAdmin: any;
}

export interface ResumeParseDeps {
  executeAi?: typeof executeAiCore;
  aiTimeoutMs?: number;
  now?: Date;
}

function failed(reason: ResumeTextFailure): ResumeParseOutcome {
  return { status: "failed", source: null, failureReason: reason, profile: { ...EMPTY_RESUME_PROFILE }, contact: { email: "", phone: "" } };
}

async function runAi(text: string, ctx: AiContext, deps: ResumeParseDeps): Promise<any | null> {
  const exec = deps.executeAi ?? executeAiCore;
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const timeout = new Promise<null>((resolve) => {
      timer = setTimeout(() => resolve(null), deps.aiTimeoutMs ?? AI_PARSE_TIMEOUT_MS);
    });
    const call = exec(
      ctx.clientIp,
      ctx.authHeader,
      { operation: "resume_extraction", params: { rawText: text } },
      { env: ctx.env, getSupabaseAdmin: () => ctx.supabaseAdmin }
    );
    const res = await Promise.race([call, timeout]);
    if (!res) {
      log.warn("AI resume parse timed out; using rules");
      return null;
    }
    if (res.statusCode !== 200) {
      // 403 PRO_REQUIRED, 429, 503 (kill switch / budget) ... are expected: rules take over.
      log.info("AI resume parse unavailable; using rules", { status: res.statusCode, code: res.body?.code });
      return null;
    }
    const result = res.body?.result;
    return result && typeof result === "object" && !Array.isArray(result) ? result : null;
  } catch (err: any) {
    log.warn("AI resume parse threw; using rules", { error: err?.message });
    return null;
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Extract + parse. `ai` null skips the AI step (rules only). Never throws. */
export async function parseOnboardingResume(
  bytes: Uint8Array,
  kind: ResumeKind,
  ai: AiContext | null,
  deps: ResumeParseDeps = {}
): Promise<ResumeParseOutcome> {
  try {
    const extracted = await extractResumeText(bytes, kind);
    if (extracted.failure || !extracted.text) return failed(extracted.failure ?? "no_text");

    const now = deps.now ?? new Date();
    /* A text that came out one glyph per line is an encoding artifact, not a document. Repair it first - joining the
       lines is the only reading of that shape there is - and only if the repaired text still carries no CV signal does
       the file get a reason of its own. The measured file (14 Dec 2026) is the second case: 5,385 characters of
       mojibake that no join can turn into words. */
    let text = extracted.text;
    const artifact = isLineBreakArtifact(text);
    if (artifact) {
      text = repairLineBreakArtifact(text);
      log.info("Resume text came out one glyph per line; repaired before parsing", { chars: text.length });
    }
    const rules = parseResumeProfileRules(text, now);
    if (artifact && !hasProfileSignal(rules)) {
      return failed("garbled_text");
    }
    const aiResult = ai ? await runAi(text, ai, deps) : null;
    const profile = aiResult ? mergeAiProfile(aiResult, rules, now) : rules;

    /* Readable and empty of resume content: an application form, a cover letter, a template. This used to be reported
       as "parse_error", which blames the parser for a file it read perfectly and tells the reader nothing they can act
       on. The reason now says what was found - no titles, no skills, no dates - and the message offers the one thing
       that could change it: if this is a resume, re-export it and upload it again. */
    if (!hasProfileSignal(profile)) return failed("not_a_resume");
    return { status: "parsed", source: aiResult ? "ai" : "rules", failureReason: null, profile, contact: extractResumeContact(extracted.text) };
  } catch (err: any) {
    log.warn("Resume parse failed", { error: err?.message });
    return failed("parse_error");
  }
}

function isMissingTable(error: any): boolean {
  const code = String(error?.code || "");
  return code === "42P01" || code === "PGRST205" || /does not exist|could not find the table/i.test(String(error?.message || ""));
}

export const CANDIDATE_PROFILES_TABLE = "candidate_profiles";

/**
 * The reader's email and phone, written where the Resume page door already keeps them.
 *
 * Main's decision, 21 Dec: two doors take the same resume and produced different profiles - upload on the
 * Resume page and contact lands in candidate_profiles; upload in onboarding and it existed only inside the
 * file. A reader who came through the door we now push everyone through ended up with blank contact fields
 * on the page that is supposed to hold them, and nothing told them. So onboarding writes them too.
 *
 * The rules, all of them deliberate:
 *  - only email and phone; nothing else is stored, and the ranking row stays contact-free exactly as
 *    resumeProfile.ts says it must;
 *  - never overwrite: a row that already holds contact, or that has been confirmed, is left alone, because a
 *    later resume must not silently replace details the reader may have edited;
 *  - never throws and never fails the upload: an error here is a missing nicety, not a broken upload.
 */
export async function saveOnboardingContact(
  supabaseAdmin: any,
  userId: string,
  contact: { email?: string; phone?: string } | null | undefined,
): Promise<boolean> {
  const email = String(contact?.email || "").trim();
  const phone = String(contact?.phone || "").trim();
  if (!email && !phone) return false;
  try {
    const { data, error } = await supabaseAdmin
      .from(CANDIDATE_PROFILES_TABLE)
      .select("email, phone, confirmed_at")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) return false;
    if (data) {
      const hasContact = Boolean(String(data.email || "").trim() || String(data.phone || "").trim());
      if (data.confirmed_at || hasContact) return false;
    }
    // Written as an inline literal with named keys, not a variable (21 Dec 2026): the mass-assignment guard flags any
    // .insert/.update/.upsert whose first argument is a variable, and it is right to - a variable is the shape a request
    // body takes when it reaches a write. This payload is built here from the parse, so it says so in the call itself:
    // exactly user_id, email, phone and updated_at, and nothing a caller can add.
    const { error: upsertError } = await supabaseAdmin.from(CANDIDATE_PROFILES_TABLE).upsert({
      user_id: userId,
      updated_at: new Date().toISOString(),
      ...(email ? { email } : {}),
      ...(phone ? { phone } : {}),
    });
    return !upsertError;
  } catch {
    return false;
  }
}

export const SAVE_PROFILE_RPC_TIMEOUT_MS = 3000;

/**
 * Saves the outcome for `userId` atomically via save_onboarding_resume_profile RPC,
 * which takes a row lock on the user's upload pointer row. If a newer upload arrives,
 * the RPC detects the pointer mismatch and returns false. Fails closed on every RPC error,
 * timeout, or unexpected response shape (the upload still succeeds, but the profile is not saved).
 * Returns false on any failure. Never throws.
 */
export async function saveResumeProfile(
  supabaseAdmin: any,
  userId: string,
  storagePath: string,
  outcome: ResumeParseOutcome,
  timeoutMs = SAVE_PROFILE_RPC_TIMEOUT_MS
): Promise<boolean> {
  try {
    if (typeof supabaseAdmin?.rpc !== "function") {
      log.warn("RPC client unavailable; parse result not saved", { userId });
      return false;
    }
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeoutPromise = new Promise<{ data: null; error: { message: string; code: string } }>((resolve) => {
      timer = setTimeout(
        () => resolve({ data: null, error: { message: "save_onboarding_resume_profile RPC timed out", code: "57014" } }),
        timeoutMs
      );
    });
    const rpcPromise = supabaseAdmin.rpc("save_onboarding_resume_profile", {
      p_user_id: userId,
      p_storage_path: storagePath,
      p_parse_status: outcome.status,
      p_parse_source: outcome.status === "parsed" ? outcome.source : null,
      p_failure_reason: outcome.status === "failed" ? storedFailureReason(outcome.failureReason ?? "parse_error") : null,
      p_profile: outcome.profile ?? {},
    });
    const res = await Promise.race([rpcPromise, timeoutPromise]);
    if (timer) clearTimeout(timer);

    if (res?.error) {
      if (isMissingTable(res.error) || res.error.code === "42883") {
        log.warn("onboarding_resume_profiles not migrated yet; parse result not saved", { userId });
      } else {
        log.error("save_onboarding_resume_profile RPC error", { userId, error: res.error.message, code: res.error.code });
      }
      return false;
    }
    if (typeof res?.data === "boolean") {
      return res.data;
    }
    log.warn("Unexpected RPC response shape; parse result not saved", { userId, data: res?.data });
    return false;
  } catch (err: any) {
    log.error("Saving parsed resume profile threw", { userId, error: err?.message });
    return false;
  }
}

/**
 * The onboarding door: the parsed profile for the user's current upload, or null when there is none, when it
 * failed to parse, when it belongs to an older upload, or on any error.
 */
/**
 * A deployment whose schema cannot embed the pointer answers PGRST200 here once, and the two-read path below keeps the
 * old answer for the rest of the isolate's life (28 Dec 2026). Remembered because it is a fact about the schema, not
 * about the reader - and because a read failure must never become "no resume" for everyone on that deployment.
 */
let pointerEmbedUnsupported = false;
export function _resetPointerEmbedUnsupportedForTests() {
  pointerEmbedUnsupported = false;
}

/**
 * The profile row and the pointer row in ONE read (28 Dec 2026). `onboarding_resume_profiles.user_id` references
 * `onboarding_resume_uploads(user_id)` (migrations 20261118 and 20261119), so PostgREST embeds the pointer as a
 * many-to-one object. Measured before this: the two reads sat in the same Promise.all block and the pointer was the
 * slowest member on two of three reads (179, 51, 349 ms), so the block's cost was that call.
 *
 * Returns null when the embed is not available, and the caller falls back to the two reads unchanged.
 */
async function readProfileWithEmbeddedPointer(
  supabaseAdmin: any,
  userId: string
): Promise<{ row: any; pointerPath: string | null } | null> {
  if (pointerEmbedUnsupported) return null;
  const res = await supabaseAdmin
    .from(RESUME_PROFILES_TABLE)
    .select("profile, parse_status, source_storage_path, onboarding_resume_uploads(storage_path)")
    .eq("user_id", userId)
    .maybeSingle();
  if (res?.error) {
    pointerEmbedUnsupported = true;
    return null;
  }
  const row = res?.data;
  // No profile row at all: there is no resume, and the pointer cannot change that, so the answer needs no second read.
  if (!row) return { row: null, pointerPath: null };
  const embedded = row.onboarding_resume_uploads;
  const pointer = Array.isArray(embedded) ? embedded[0] : embedded;
  const pointerPath = pointer?.storage_path ?? null;
  // A row that arrived without its pointer is not an answer. Reading the absence as "this reader has no resume" is the
  // one outcome that must never happen by accident, so the two reads below answer instead - they are the same two reads
  // that answered before this change. A schema that cannot embed answers an error above and lands here too.
  if (!pointerPath) return null;
  return { row, pointerPath };
}

async function loadOnboardingProfileForRanking(
  supabaseAdmin: any,
  userId: string
): Promise<ResumeDoorAnswer> {
  try {
    const embedded = await readProfileWithEmbeddedPointer(supabaseAdmin, userId);
    if (embedded) {
      // The SAME rule as the two-read path below, on the same two values: the pointer must name the upload the profile
      // was parsed from, or the reader has no resume. A mismatch is still "no resume", never a stale profile.
      const row = embedded.row;
      if (!row || row.parse_status !== "parsed") return { profile: null, failed: false };
      if (!embedded.pointerPath || embedded.pointerPath !== row.source_storage_path) {
        return { profile: null, failed: false };
      }
      const profile = normalizeStoredProfile(row.profile);
      return { profile: hasProfileSignal(profile) ? profile : null, failed: false };
    }
    const [profileRes, pointerRes] = await Promise.all([
      supabaseAdmin
        .from(RESUME_PROFILES_TABLE)
        .select("profile, parse_status, source_storage_path")
        .eq("user_id", userId)
        .maybeSingle(),
      supabaseAdmin.from("onboarding_resume_uploads").select("storage_path").eq("user_id", userId).maybeSingle(),
    ]);
    // A read that errored is not a reader without a resume (#3659): the door says so instead of answering null.
    if (profileRes?.error || pointerRes?.error) return { profile: null, failed: true };
    const row = profileRes?.data;
    if (!row || row.parse_status !== "parsed") return { profile: null, failed: false };
    if (!pointerRes?.data?.storage_path || pointerRes.data.storage_path !== row.source_storage_path) {
      return { profile: null, failed: false };
    }
    const profile = normalizeStoredProfile(row.profile);
    return { profile: hasProfileSignal(profile) ? profile : null, failed: false };
  } catch {
    return { profile: null, failed: true };
  }
}

/**
 * The other door: a resume confirmed on the Resume page lives in candidate_profiles, not in the onboarding
 * tables, and until now ranking never saw it. Mapped to the same signals, confirmed rows only, any error or a
 * missing table reading as "no resume".
 */
async function loadCandidateProfileForRanking(
  supabaseAdmin: any,
  userId: string
): Promise<ResumeDoorAnswer> {
  try {
    const { data, error } = await supabaseAdmin
      .from("candidate_profiles")
      .select("skills, headline, location, experience_json, education_json, confirmed_at")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) return { profile: null, failed: true };
    if (!data || !data.confirmed_at) return { profile: null, failed: false };
    const profile = profileFromCandidateRow(data);
    return { profile: hasProfileSignal(profile) ? profile : null, failed: false };
  } catch {
    return { profile: null, failed: true };
  }
}

/**
 * Reads the user's resume signals for ranking, whichever door the resume came through. Onboarding wins when
 * both exist: it is the store parsed for this purpose, and the one the Step 2 summary describes.
 *
 * Both doors are read TOGETHER (owner, 16 Dec, measured): walked one after the other, a reader whose resume came
 * through the Resume page paid two sequential round trips for this read - the onboarding pair, then the candidate
 * row - and it was the slowest read in the feed's pre-pool group every time (81-135ms against 41-66ms for the
 * entitlement read on the same samples). Read together, the read costs a maximum instead of a sum. The answer is
 * identical by construction: `??` picks the onboarding profile whenever there is one, so which query resolves first
 * cannot change the result, and the cost is one primary-key lookup that the minority of readers with an onboarding
 * profile no longer needed to wait for.
 */
export async function loadResumeProfileForRanking(
  supabaseAdmin: any,
  userId: string,
  /** Per-door durations, so a caller can tell what each door cost (owner, 16 Dec). Durations only, nothing about the user. */
  onDoor?: (door: "onboarding" | "candidate", ms: number) => void,
  /** Called once, before the answer: true when a null profile means a read failed, false when the doors answered. */
  onOutcome?: (failed: boolean) => void
): Promise<OnboardingResumeProfile | null> {
  const { profile, failed } = await loadResumeProfileForRankingWithOutcome(supabaseAdmin, userId, onDoor);
  onOutcome?.(failed);
  return profile;
}

/** One door's answer: the profile it found, and whether the read itself failed. */
type ResumeDoorAnswer = { profile: OnboardingResumeProfile | null; failed: boolean };

/**
 * The same read, keeping the difference between "this reader has no resume" and "the read did not answer" (#3659).
 *
 * Both doors used to answer `null` for a reader with no resume, a read that errored and a missing table, so a caller
 * could not tell them apart and a null score read as a product fact about the reader. `failed` is true only when no
 * profile was found AND at least one door errored: a door that errored while the other answered a profile is still an
 * answer, and a door that answered "no row" is not a failure at all.
 */
export async function loadResumeProfileForRankingWithOutcome(
  supabaseAdmin: any,
  userId: string,
  onDoor?: (door: "onboarding" | "candidate", ms: number) => void
): Promise<ResumeDoorAnswer> {
  const timed = async <T>(door: "onboarding" | "candidate", work: Promise<T>): Promise<T> => {
    const started = Date.now();
    try {
      return await work;
    } finally {
      onDoor?.(door, Date.now() - started);
    }
  };
  const [fromOnboarding, fromCandidate] = await Promise.all([
    timed("onboarding", loadOnboardingProfileForRanking(supabaseAdmin, userId)),
    timed("candidate", loadCandidateProfileForRanking(supabaseAdmin, userId)),
  ]);
  // Order is the rule, not timing: the onboarding store wins whenever it has an answer.
  const profile = fromOnboarding.profile ?? fromCandidate.profile;
  const failed = profile == null && (fromOnboarding.failed || fromCandidate.failed);
  return { profile, failed };
}

/**
 * Why a saved resume will not reach the ranking path. `not_stored`: the file is stored but the structured profile
 * is not, so the feed ranks on preferences alone. The client must say this out loud; silence here reads to the user
 * as "my resume was used", which is the one thing that is not true.
 */
export type ResumeSummaryReason = ResumeTextFailure | "not_stored";

/** What Step 2 renders. `unavailable` without a reason is the parse step itself not finishing. */
export type ResumeParseSummary =
  | {
      status: "parsed";
      source: "ai" | "rules" | null;
      jobTitle: string | null;
      skillsCount: number;
      topSkills: string[];
      yearsOfExperience: number | null;
    }
  | { status: "failed"; reason: ResumeTextFailure | null }
  | { status: "unavailable"; reason?: ResumeSummaryReason | null };

/** Small, user-facing summary returned to Step 2 (the user's own data only). */
export function summarizeOutcome(outcome: ResumeParseOutcome, saved: boolean): ResumeParseSummary {
  // An unreadable resume is the same answer whether or not a row was written for it: the user needs to know the
  // file could not be read, not that a database write failed.
  if (outcome.status === "failed") return { status: "failed" as const, reason: outcome.failureReason };
  if (!saved) return { status: "unavailable" as const, reason: "not_stored" as const };
  const p = outcome.profile;
  return {
    status: "parsed" as const,
    source: outcome.source,
    jobTitle: p.preferredRoles[0] || p.jobTitles[0] || null,
    skillsCount: p.skills.length,
    topSkills: p.skills.slice(0, 3),
    yearsOfExperience: p.yearsOfExperience,
  };
}
