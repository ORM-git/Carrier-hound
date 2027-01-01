import { NextResponse } from "next/server";
import { getSupabaseAdminClient, getClientIpFromRequest } from "@/lib/ai/serviceHandler";
import { checkSharedRateLimitStrict } from "@/lib/api/sharedRateLimit";
import { decideUploadAdmission } from "@/lib/onboarding/uploadAdmission";
import { UPLOAD_LIMITS, uploadRateLimitOptions } from "@/lib/onboarding/uploadRateLimit";
import {
  BodyTooLargeError,
  MAX_MULTIPART_OVERHEAD_BYTES,
  MAX_RESUME_SIZE_BYTES,
  RESUME_BUCKET,
  RESUME_MIME,
  buildResumeStoragePath,
  readBodyWithLimit,
  sanitizeResumeFileName,
  validateResumeFile,
  hasUnsafeFileNameChars,
  verifyDocxInflation,
} from "@/lib/onboarding/step2Resume";
import { parseOnboardingResume, saveResumeProfile, saveOnboardingContact, summarizeOutcome, type ResumeParseSummary } from "@/lib/onboarding/resumeParse";
import { evaluatePaidGate, hasPaidForPlan } from "@/lib/auth/paidOnboardingGate";
import { invalidateFeedPrepool } from "@/lib/jobs/feedPrepoolCache";
import { isOnboardingStep2EnabledServer } from "@/config/onboarding";
import { hasNoCuratedFacts, syncParsedResumeFactsAtCommit, type CandidateProfileFactsRow } from "@/lib/auth/onboarding";
import { getRequestContext } from "@cloudflare/next-on-pages";
import { createLogger } from "@/lib/observability/logger";

const log = createLogger({ context: { route: "/api/onboarding/resume" } });

export const runtime = "edge";

const NO_STORE = "private, no-cache, no-store, must-revalidate";
const ORPHAN_SWEEP_LIMIT = 20;
const SAVE_FAILED = "Couldn't save your resume. Please try again.";

function json(data: unknown, status = 200): NextResponse {
  return NextResponse.json(data, { status, headers: { "Cache-Control": NO_STORE } });
}

/** Best-effort removal of onboarding objects that have no pointer row (crash leftovers, replaced files). */
async function sweepOrphans(supabaseAdmin: any): Promise<void> {
  const { data, error } = await supabaseAdmin.rpc("list_onboarding_resume_orphans", {
    p_older_than: "1 hour",
    p_limit: ORPHAN_SWEEP_LIMIT,
  });
  if (error) {
    log.warn("Orphan listing failed", { error: error.message });
    return;
  }
  const names = (Array.isArray(data) ? data : []).map((r: any) => r?.object_name).filter(Boolean);
  if (names.length === 0) return;
  const { error: removeError } = await supabaseAdmin.storage.from(RESUME_BUCKET).remove(names);
  if (removeError) {
    log.warn("Orphan removal failed", { count: names.length, error: removeError.message });
  }
}

/** Removes an uploaded blob that never got a committed pointer. Never throws. */
async function removeUncommitted(supabaseAdmin: any, path: string, userId: string): Promise<void> {
  try {
    const { error } = await supabaseAdmin.storage.from(RESUME_BUCKET).remove([path]);
    if (error) {
      log.error("Cleanup of uncommitted resume failed (orphan sweep will retry)", { userId, error: error.message });
    }
  } catch (err: any) {
    log.error("Cleanup of uncommitted resume threw (orphan sweep will retry)", { userId, error: err?.message });
  }
}

/**
 * After a failed upsert: does the user's pointer row reference `path`?
 * "unknown" when the re-read itself fails. Never throws.
 */
async function pointerReferences(supabaseAdmin: any, userId: string, path: string): Promise<"yes" | "no" | "unknown"> {
  try {
    const { data, error } = await supabaseAdmin
      .from("onboarding_resume_uploads")
      .select("storage_path")
      .eq("user_id", userId)
      .maybeSingle();
    if (error) return "unknown";
    return data?.storage_path === path ? "yes" : "no";
  } catch {
    return "unknown";
  }
}

/**
 * Stores an onboarding resume (PDF/DOCX, <= 5 MB, incl. LinkedIn "Save to PDF" exports)
 * privately under <uid>/onboarding/, then extracts its text server-side and saves a parsed
 * profile for ranking (src/lib/onboarding/resumeParse.ts). Parsing happens only after the
 * upload is committed and can never turn a saved upload into an error.
 */
/**
 * Deletes the reader's resume outright: the stored document, the pointer row and the parsed facts.
 *
 * The reader pressed "Delete resume". A parse record kept afterwards is not an audit trail, it is a copy of their
 * personal data that the scorer still reads - so all three go. Preferences are NOT touched: those are the reader's
 * filters and they live in their own rows.
 *
 * Every failure is returned, never swallowed: a delete that half-happened and answered 200 is what left a reader
 * being scored from a resume the product said it had deleted.
 */
export async function DELETE(req: Request) {
  let cfEnv: Record<string, any> | undefined;
  try {
    const ctx = getRequestContext();
    if (ctx?.env) cfEnv = ctx.env as Record<string, any>;
  } catch {}

  const authHeader = req.headers.get("authorization") || "";
  if (!authHeader.startsWith("Bearer ")) {
    return json({ error: "Unauthorized: Missing authentication token" }, 401);
  }

  let supabaseAdmin: any;
  try {
    supabaseAdmin = getSupabaseAdminClient(cfEnv);
  } catch (err: any) {
    log.error("Service role client unavailable", { error: err?.message });
    return json({ error: "Service unavailable" }, 503);
  }

  const { data: authData, error: authError } = await supabaseAdmin.auth.getUser(authHeader.slice(7).trim());
  const user = authData?.user;
  if (authError || !user) {
    return json({ error: "Unauthorized: Invalid session" }, 401);
  }
  const userId = user.id;

  // 1. The pointer row names the document. Read it first so the blob is removed by path, not by guess.
  const { data: pointer, error: readError } = await supabaseAdmin
    .from("onboarding_resume_uploads")
    .select("storage_path")
    .eq("user_id", userId)
    .maybeSingle();
  if (readError) {
    log.error("Resume pointer read failed on delete", { userId, error: readError.message });
    return json({ error: "Could not read your resume", code: "RESUME_READ_FAILED" }, 500);
  }

  const storagePath: string | null = pointer?.storage_path ?? null;
  if (storagePath) {
    const { error: removeError } = await supabaseAdmin.storage.from(RESUME_BUCKET).remove([storagePath]);
    if (removeError) {
      log.error("Resume document delete failed", { userId, error: removeError.message });
      return json({ error: "Could not delete the resume file", code: "RESUME_DOCUMENT_DELETE_FAILED" }, 500);
    }
  }

  // 2. The pointer row, then the parsed facts. Both are the reader's resume; neither survives a delete.
  const { error: uploadRowError } = await supabaseAdmin
    .from("onboarding_resume_uploads")
    .delete()
    .eq("user_id", userId);
  if (uploadRowError) {
    log.error("Resume pointer row delete failed", { userId, error: uploadRowError.message });
    return json({ error: "Could not delete the resume record", code: "RESUME_UPLOAD_ROW_DELETE_FAILED" }, 500);
  }

  const { error: parseRowError } = await supabaseAdmin
    .from("onboarding_resume_profiles")
    .delete()
    .eq("user_id", userId);
  if (parseRowError) {
    log.error("Parsed resume delete failed", { userId, error: parseRowError.message });
    return json({ error: "Could not delete the parsed resume", code: "RESUME_PARSE_DELETE_FAILED" }, 500);
  }
  // The reader's cached feed was built from the profile that just went away (30 Dec 2026). The pool is keyed by user and
  // holds for five minutes, so without this a reader who deleted their resume kept a page of jobs scored against it -
  // the same call `deleteHandler.ts:494` already makes when the whole account goes. Best effort: a cache that will not
  // clear must not fail the delete, because the row is already gone and a 500 would tell the reader it is not.
  void invalidateFeedPrepool(userId).catch(() => false);

  // 3. The candidate profile is the SECOND door the ranking read opens (resumeParse.ts:363-380): it answers from
  // `candidate_profiles` whenever `confirmed_at` is set and the signals are non-empty. Without this the row and the file
  // go, the onboarding door closes, and the feed still reports x-cm-resume: present and personalises from a resume the
  // reader deleted - on a cold cache, so no TTL explains it (measured 30 Dec 2026, 35s after the delete).
  // Deleting the row is safe because the onboarding store answers for itself: loadOnboardingProfileForRanking reads
  // `onboarding_resume_profiles` and its pointer (resumeParse.ts:319-349), never this table, so the row is a derived
  // copy rather than the only one. Account delete already deletes the same row (deleteHandler.ts:273-277).
  const { error: candidateRowError } = await supabaseAdmin
    .from("candidate_profiles")
    .delete()
    .eq("user_id", userId);
  if (candidateRowError) {
    log.error("Candidate profile delete failed", { userId, error: candidateRowError.message });
    return json({ error: "Could not delete the resume profile", code: "RESUME_CANDIDATE_PROFILE_DELETE_FAILED" }, 500);
  }

  // 4. Record that the reader removed it on purpose (30 Dec 2026). Without this the gate's three doors are all empty
  // and the middleware sends a completed account to /onboarding?step=2&requireResume=1 - a deliberate delete read as an
  // incomplete account, which locks a paying reader out of the feed instead of leaving them with an unpersonalised one.
  // Behind a capability probe: the column is a staged migration, so a deploy that lands first records nothing here and
  // behaves exactly as it does today, and the delete itself never fails because of it.
  const { error: dismissError } = await supabaseAdmin
    .from("user_preferences")
    .update({ resume_dismissed_at: new Date().toISOString() })
    .eq("user_id", userId);
  if (dismissError) {
    log.warn("Resume dismissal not recorded; the feed gate will read this account as having no resume", {
      userId,
      code: dismissError.code,
      error: dismissError.message,
    });
  }

  log.info("Resume deleted", { userId, document: Boolean(storagePath) });
  return json({ deleted: true, document: Boolean(storagePath) });
}

/**
 * May this account have its resume facts copied to its profile? They are part of what a plan sells (owner's side, 31 Dec
 * 2026). A buyer can be here before the plan row is, because the webhook writes it, so a checkout that is still settling
 * counts as setup counts it. A plan that could not be read is "unknown", never a Free verdict.
 */
async function planForFacts(supabaseAdmin: any, userId: string, cfEnv?: Record<string, any>): Promise<"paid" | "unpaid" | "unknown"> {
  const plan = await evaluatePaidGate(supabaseAdmin, userId);
  if (plan === "paid") return "paid";
  if (plan !== "unpaid") return "unknown";
  const env = (key: string) => cfEnv?.[key] || process.env[key];
  const gateway = { keyId: env("NEXT_PUBLIC_RAZORPAY_KEY_ID") || env("RAZORPAY_KEY_ID"), keySecret: env("RAZORPAY_KEY_SECRET") };
  return (await hasPaidForPlan(supabaseAdmin, userId, gateway, { settlingOnly: true })) ? "paid" : "unpaid";
}

/**
 * The end of setup: copies the facts this server read from the reader's own file to their profile. The browser did this
 * itself until 31 Dec 2026; it no longer has the right to write candidate_profiles (20261231c). The request carries no
 * profile data: the only input is the session. An account with no plan is refused and nothing is copied.
 */
export async function PATCH(req: Request) {
  let cfEnv: Record<string, any> | undefined;
  try {
    const ctx = getRequestContext();
    if (ctx?.env) cfEnv = ctx.env as Record<string, any>;
  } catch {}

  const authHeader = req.headers.get("authorization") || "";
  if (!authHeader.startsWith("Bearer ")) {
    return json({ error: "Unauthorized: Missing authentication token" }, 401);
  }
  try {
    const supabaseAdmin: any = getSupabaseAdminClient(cfEnv);
    const { data, error } = await supabaseAdmin.auth.getUser(authHeader.slice(7).trim());
    if (error || !data?.user) return json({ error: "Unauthorized: Invalid session" }, 401);
    const plan = await planForFacts(supabaseAdmin, data.user.id, cfEnv);
    if (plan === "unpaid") return json({ error: "Pro plan required", code: "PRO_REQUIRED" }, 403);
    if (plan !== "paid") {
      return json({ error: "We could not check your plan just now. Please try again.", code: "PLAN_CHECK_UNAVAILABLE" }, 503);
    }
    const result = await syncParsedResumeFactsAtCommit(supabaseAdmin, data.user.id);
    return json({ result }, result === "skipped-write-failed" ? 500 : 200);
  } catch (err: any) {
    log.error("Resume facts sync at the end of setup failed", { error: err?.message });
    return json({ error: "Service unavailable" }, 503);
  }
}

export async function POST(req: Request) {
  let cfEnv: Record<string, any> | undefined;
  let waitUntil: ((p: Promise<unknown>) => void) | undefined;
  try {
    const ctx = getRequestContext();
    if (ctx?.env) cfEnv = ctx.env as Record<string, any>;
    if (ctx?.ctx?.waitUntil) waitUntil = ctx.ctx.waitUntil.bind(ctx.ctx);
  } catch {}

  if (!isOnboardingStep2EnabledServer(cfEnv)) {
    return json({ error: "Feature is coming soon", code: "FEATURE_COMING_SOON" }, 503);
  }

  const authHeader = req.headers.get("authorization") || "";
  if (!authHeader.startsWith("Bearer ")) {
    return json({ error: "Unauthorized: Missing authentication token" }, 401);
  }

  // Service role only: no anon-key fallback. Missing key => 503.
  let supabaseAdmin: any;
  try {
    supabaseAdmin = getSupabaseAdminClient(cfEnv);
  } catch (err: any) {
    log.error("Service role client unavailable", { error: err?.message });
    return json({ error: "Service unavailable" }, 503);
  }

  // Tracks the blob written in this request and whether its pointer row committed, so any
  // failure after the upload (returned or thrown) removes the blob in `finally` — unless
  // a failed upsert left it unclear whether the row references the blob.
  let uploadedPath: string | null = null;
  let pointerCommitted = false;
  let keepUploadedBlob = false;
  let userId = "unknown";

  try {
    const { data: authData, error: authError } = await supabaseAdmin.auth.getUser(authHeader.slice(7).trim());
    const user = authData?.user;
    if (authError || !user) {
      return json({ error: "Unauthorized: Invalid session" }, 401);
    }
    userId = user.id;

    // Rate limit before reading the body: per user and per IP, fail closed if the store is down.
    //
    // The IP ceiling can no longer refuse an account's FIRST upload in the window (#3680): on a shared egress address
    // 30 uploads an hour is ordinary traffic, and the refusal read as the reader's own file failing. First uploads are
    // bounded instead by a separate, larger per-IP budget, so one address still cannot farm accounts without limit.
    const ip = getClientIpFromRequest(req);
    // Each of the three opts in to this isolate's counter while the store cannot answer (28 Dec 2026). They used to be
    // strict with no budget and no fallback, so an outage was read by `decideUploadAdmission` as the account's own
    // ceiling - a first-ever upload answered "Too many uploads. Please try again later."
    const userKey = `onboarding_resume:user:${user.id}`;
    const userLimit = await checkSharedRateLimitStrict(
      userKey,
      UPLOAD_LIMITS.user.maxRequests,
      UPLOAD_LIMITS.user.windowSeconds,
      uploadRateLimitOptions(cfEnv, "user", userKey)
    );
    let ipLimit: Awaited<ReturnType<typeof checkSharedRateLimitStrict>> | null = null;
    let firstUploadLimit: Awaited<ReturnType<typeof checkSharedRateLimitStrict>> | null = null;
    if (userLimit.allowed) {
      const ipKey = `onboarding_resume:ip:${ip}`;
      ipLimit = await checkSharedRateLimitStrict(
        ipKey,
        UPLOAD_LIMITS.ip.maxRequests,
        UPLOAD_LIMITS.ip.windowSeconds,
        uploadRateLimitOptions(cfEnv, "ip", ipKey)
      );
      if (!ipLimit.allowed && userLimit.currentCount <= 1) {
        const firstKey = `onboarding_resume:ip-first:${ip}`;
        firstUploadLimit = await checkSharedRateLimitStrict(
          firstKey,
          UPLOAD_LIMITS.ipFirst.maxRequests,
          UPLOAD_LIMITS.ipFirst.windowSeconds,
          uploadRateLimitOptions(cfEnv, "ipFirst", firstKey)
        );
      }
    }
    const admission = decideUploadAdmission({
      user: userLimit,
      // Fail closed: `ipLimit` is null only if the IP check never ran, which cannot happen today because it is
      // assigned whenever the user counter allowed. A future edit that skips it should refuse, not admit, on the
      // signup path.
      ip: ipLimit ?? { allowed: false, retryAfter: 0, currentCount: 0 },
      firstUploads: firstUploadLimit,
    });
    if (!admission.allowed) {
      // An outage is not a verdict on the reader: the same 503 this route already answers when its own storage is
      // unavailable, never "Too many uploads" (28 Dec 2026).
      if (admission.reason === "store") {
        log.warn("[onboarding/resume] upload refused: rate limit store unavailable");
        return json({ error: "Service unavailable" }, 503);
      }
      log.warn("[onboarding/resume] upload refused by a rate limit", {
        reason: admission.reason,
        userCount: userLimit.currentCount,
        ipCount: ipLimit?.currentCount ?? 0,
      });
      const res = json({ error: "Too many uploads. Please try again later." }, 429);
      res.headers.set("Retry-After", String(Math.max(admission.retryAfter, 1)));
      return res;
    }

    const contentType = req.headers.get("content-type") || "";
    if (!contentType.toLowerCase().startsWith("multipart/form-data")) {
      return json({ error: "Upload must be multipart/form-data." }, 415);
    }

    // Size cap before buffering: the stream is cut off past 5 MB + multipart framing.
    let raw: Uint8Array;
    try {
      raw = await readBodyWithLimit(req, MAX_RESUME_SIZE_BYTES + MAX_MULTIPART_OVERHEAD_BYTES);
    } catch (err) {
      if (err instanceof BodyTooLargeError) {
        return json({ error: "Resume must be 5 MB or smaller." }, 413);
      }
      return json({ error: "Couldn't read the upload. Please try again." }, 400);
    }

    let file: FormDataEntryValue | null;
    try {
      const form = await new Response(raw as unknown as BodyInit, { headers: { "content-type": contentType } }).formData();
      file = form.get("file");
    } catch {
      return json({ error: "Invalid upload. Please choose a PDF or DOCX file." }, 400);
    }
    if (!file || typeof file === "string") {
      return json({ error: "Please choose a PDF or DOCX file." }, 400);
    }

    const bytes = new Uint8Array(await file.arrayBuffer());
    // Validate the name as the client sent it: sanitizing first would turn a NUL or bidi override into "_" and hide it.
    const rawName = file.name || "resume";
    const fileName = sanitizeResumeFileName(rawName);
    const check = hasUnsafeFileNameChars(rawName)
      ? { ok: false, kind: undefined, error: "That file name isn't allowed." }
      : validateResumeFile(bytes, file.type, fileName);
    if (!check.ok || !check.kind) {
      return json({ error: check.error || "Please upload a PDF or DOCX file." }, 400);
    }
    const kind = check.kind;
    // Declared sizes in a ZIP can lie: count the real inflated bytes (capped, never buffered) before any parser sees it.
    if (kind === "docx" && !(await verifyDocxInflation(bytes))) {
      return json({ error: "That file's contents don't match a PDF or DOCX." }, 400);
    }

    // Read the current pointer first so we know which object to retire on success.
    const { data: previous, error: readError } = await supabaseAdmin
      .from("onboarding_resume_uploads")
      .select("storage_path")
      .eq("user_id", user.id)
      .maybeSingle();
    if (readError) {
      log.error("Failed to read onboarding_resume_uploads", { userId, error: readError.message });
      return json({ error: SAVE_FAILED }, 500);
    }

    const storagePath = buildResumeStoragePath(user.id, kind);
    // Mark before the call: a thrown/timeout upload may still have written the object.
    uploadedPath = storagePath;
    const { error: uploadError } = await supabaseAdmin.storage
      .from(RESUME_BUCKET)
      .upload(storagePath, new Blob([bytes], { type: RESUME_MIME[kind] }), {
        contentType: RESUME_MIME[kind],
        upsert: false,
      });
    if (uploadError) {
      log.error("Resume storage upload failed", { userId, error: uploadError.message });
      return json({ error: SAVE_FAILED }, 500);
    }

    let upsertFailure: string | null = null;
    try {
      const { error: upsertError } = await supabaseAdmin.from("onboarding_resume_uploads").upsert(
        {
          user_id: user.id,
          storage_path: storagePath,
          file_name: fileName,
          mime_type: RESUME_MIME[kind],
          size_bytes: bytes.byteLength,
          uploaded_at: new Date().toISOString(),
        },
        { onConflict: "user_id" }
      );
      if (upsertError) upsertFailure = upsertError.message || "upsert error";
    } catch (err: any) {
      upsertFailure = err?.message || String(err);
    }
    if (upsertFailure !== null) {
      // The write may have committed even though the call failed (e.g. a reset after commit).
      // Re-read the pointer before touching the blob.
      const ref = await pointerReferences(supabaseAdmin, user.id, storagePath);
      if (ref === "yes") {
        log.warn("Resume pointer upsert reported failure but the row references the new object; keeping it", {
          userId,
          error: upsertFailure,
        });
      } else {
        if (ref === "unknown") {
          // Can't prove the row doesn't reference the blob: leave it for the orphan sweep.
          keepUploadedBlob = true;
        }
        log.error("Resume pointer upsert failed", { userId, error: upsertFailure, pointerCheck: ref });
        return json({ error: SAVE_FAILED }, 500);
      }
    }
    pointerCommitted = true;

    // Post-commit housekeeping must never turn a saved upload into an error.
    if (previous?.storage_path && previous.storage_path !== storagePath) {
      try {
        const { error: removeOldError } = await supabaseAdmin.storage.from(RESUME_BUCKET).remove([previous.storage_path]);
        if (removeOldError) {
          log.warn("Removing replaced resume failed (orphan sweep will retry)", { userId, error: removeOldError.message });
        }
      } catch (err: any) {
        log.warn("Removing replaced resume threw (orphan sweep will retry)", { userId, error: err?.message });
      }
    }
    const sweep = sweepOrphans(supabaseAdmin).catch((err) => log.warn("Orphan sweep threw", { error: err?.message }));
    if (waitUntil) waitUntil(sweep);
    else await sweep;

    // Post-commit parse and profile save: parser CPU/memory is hard-bounded per document,
    // AI has an internal timeout, and saveResumeProfile bounds the RPC with a timeout so
    // a slow or hanging database/parse can never delay the upload response.
    let parse: ResumeParseSummary = { status: "unavailable" };
    try {
      const outcome = await parseOnboardingResume(bytes, kind, {
        clientIp: getClientIpFromRequest(req),
        authHeader,
        env: cfEnv,
        supabaseAdmin,
      });
      const saved = await saveResumeProfile(supabaseAdmin, user.id, storagePath, outcome);
      parse = summarizeOutcome(outcome, saved);
      // Main's decision, 21 Dec: the onboarding door writes the same email and phone the Resume page door
      // writes, so one resume does not produce two different profiles. Never overwrites contact a reader
      // already has, never stores anything beyond email and phone, and never fails the upload.
      if (outcome.status === "parsed") {
        await saveOnboardingContact(supabaseAdmin, user.id, outcome.contact);
        // SPEC 21 (29 Dec 2026): the same argument as the contact write above, for the facts. A reader who uploads at
        // Step 2 and clicks nothing else ends with a contact-only row while /resume reads the parse - one screen says
        // "your resume is read", the other says 0%. Gated on the shared predicate, so a reader who curated facts by
        // hand (or confirmed a resume) is never touched here, and "Never at upload" still holds for the replace case.
        // Its own catch, for the same reason: a missing nicety never fails an upload that already committed.
        try {
          const { data: factsRow, error: factsError } = await supabaseAdmin
            .from("candidate_profiles")
            .select("confirmed_at, skills, experience_json, education_json, name, headline, summary")
            .eq("user_id", user.id)
            .maybeSingle();
          // The upload itself stays open to every account; the copy does not. The end of setup copies again, so a plan
          // that could not be read here loses nothing.
          if (!factsError && hasNoCuratedFacts(factsRow as CandidateProfileFactsRow | null)
            && await planForFacts(supabaseAdmin, user.id, cfEnv) === "paid") {
            await syncParsedResumeFactsAtCommit(supabaseAdmin, user.id);
          }
        } catch (factsErr: any) {
          log.warn("Resume facts sync at upload threw", { userId: user.id, error: factsErr?.message });
        }
      }
    } catch (err: any) {
      log.warn("Resume parse step threw after a committed upload", { userId, error: err?.message });
    }

    return json({ ok: true, fileName, sizeBytes: bytes.byteLength, kind, parse });
  } catch (err: any) {
    log.error("Unhandled error in resume upload", { userId, error: err?.message || String(err) });
    return json({ error: SAVE_FAILED }, 500);
  } finally {
    if (uploadedPath && !pointerCommitted && !keepUploadedBlob) {
      await removeUncommitted(supabaseAdmin, uploadedPath, userId);
    }
  }
}
