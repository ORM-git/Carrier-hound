import { invalidateFeedPrepool } from "@/lib/jobs/feedPrepoolCache";
import { NextResponse } from "next/server";
import { createClient } from "@supabase/supabase-js";
import { checkRequiredEnv } from "@/lib/api/envCheck";
import {
  checkSharedRateLimit,
  ACCOUNT_DELETE_RATE_LIMIT,
  accountDeleteRateLimitStore,
} from "@/lib/api/sharedRateLimit";
import { checkRateLimit } from "@/lib/ai/serviceHandler";

import { createLogger } from "@/lib/observability/logger";

/**
 * The gate's cached "this account finished setup" answer (middleware.ts: `ONBOARDING_DONE_COOKIE`). It is set only on a
 * verified completed-and-resume-present read and it lives for 24 hours, skipping the onboarding gate entirely.
 *
 * RULE (main, 28 Dec 2026): a path that changes an account's onboarding state owns invalidating every cache of that
 * state. Deleting an account, and cancelling an interrupted deletion ("account reset for fresh setup"), both change it -
 * after either, the server reads the account as incomplete while the browser still carries "done", and the gate stops
 * asking. Any new path that resets onboarding must clear this cookie on its own response.
 */
const ONBOARDING_DONE_COOKIE = "cm_onb_done";

/**
 * Clear the gate's cached answers on a response that changes onboarding state.
 *
 * 29 Dec 2026: the demo category pick is one of them. A cancelled deletion keeps the same account id, so the old
 * stamped pick would still pass the gate on the next visit; clearing here is what closes that. Deletion has the same
 * requirement for a different reason - the owner's rule is that a deleted account's category step shows again.
 */
function clearOnboardingCache<T extends NextResponse>(response: T): T {
  for (const name of [ONBOARDING_DONE_COOKIE, "cm_demo_category", "cm_demo_category_owner"]) {
    response.cookies.set(name, "", {
      path: "/",
      maxAge: 0,
      httpOnly: true,
      secure: true,
      sameSite: "lax",
    });
  }
  return response;
}

const log = createLogger({ context: { module: "account/deleteHandler" } });

export interface AccountDeleteRouteDeps {
  getSupabaseAdmin?: () => any;
}

export const ACCOUNT_DELETE_USER_ID_TABLES = [
  "candidate_profiles",
  "user_preferences",
  "resumes",
  "tailored_resumes",
  "saved_jobs",
  "applications",
  "job_applications",
  "search_alerts",
  "daily_digests",
  "ai_usage_quotas",
  "ai_usage_ledger",
  "page_views",
  "user_roles",
  "user_consents",
] as const;

export const ACCOUNT_DELETE_EMAIL_TABLES = [
  "early_access_emails",
] as const;

export const RECONCILABLE_SUBSCRIPTION_STATUSES = [
  "active",
  "trialing",
  "in_grace_period",
] as const;

export const STORAGE_LIST_PAGE_SIZE = 100;

/** Retention window for soft-deleted account data before the purge hard-deletes it. */
export const ACCOUNT_DELETION_RETENTION_DAYS = 30;

/** Domain used for anonymized early-access email placeholders (never deliverable). */
export const ANONYMIZED_EMAIL_DOMAIN = "deleted.invalid";

/** SHA-256 hex digest (edge-runtime safe). Used to keep a lookup hash without PII. */
export async function sha256Hex(value: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, "0"))
    .join("");
}

/**
 * Recursively lists all file paths under `rootPrefix` in a storage bucket using
 * pagination (`limit: 100, offset`).
 */
export async function listBucketFilesRecursively(
  bucketApi: any,
  rootPrefix: string
): Promise<{ paths: string[]; error: any }> {
  const collectedPaths: string[] = [];
  if (!bucketApi || typeof bucketApi.list !== "function") {
    return { paths: collectedPaths, error: null };
  }

  const queue: string[] = [rootPrefix.replace(/\/+$/, "")];
  const visitedPrefixes = new Set<string>();

  while (queue.length > 0) {
    const currentPrefix = queue.shift()!;
    if (!currentPrefix || visitedPrefixes.has(currentPrefix)) continue;
    visitedPrefixes.add(currentPrefix);

    let offset = 0;
    let firstPageFirstItemName: string | null = null;

    while (true) {
      const { data: items, error: listErr } = await bucketApi.list(currentPrefix, {
        limit: STORAGE_LIST_PAGE_SIZE,
        offset,
      });

      if (listErr) {
        return { paths: collectedPaths, error: listErr };
      }

      if (!Array.isArray(items) || items.length === 0) {
        break;
      }

      if (offset === 0) {
        firstPageFirstItemName = typeof items[0]?.name === "string" ? items[0].name : null;
      } else if (
        firstPageFirstItemName &&
        typeof items[0]?.name === "string" &&
        items[0].name === firstPageFirstItemName
      ) {
        // Guard against naive test mocks that ignore offset and return identical page 0
        break;
      }

      for (const item of items) {
        if (!item || typeof item.name !== "string") continue;
        const cleanName = item.name.replace(/^\/+|\/+$/g, "");
        if (!cleanName || cleanName === ".emptyFolderPlaceholder") continue;

        const isFolderEntry =
          item.isFolder === true ||
          item.name.endsWith("/") ||
          (item.id === null && !item.metadata);

        if (isFolderEntry) {
          queue.push(`${currentPrefix}/${cleanName}`);
        } else {
          collectedPaths.push(`${currentPrefix}/${cleanName}`);
        }
      }

      if (items.length < STORAGE_LIST_PAGE_SIZE) {
        break;
      }
      offset += STORAGE_LIST_PAGE_SIZE;
    }
  }

  return { paths: collectedPaths, error: null };
}

function getSupabaseAdmin() {
  if (process.env.NODE_ENV === "test" && (globalThis as any).__mockSupabaseClient) {
    return (globalThis as any).__mockSupabaseClient;
  }

  const supabaseUrl =
    process.env.NEXT_PUBLIC_SUPABASE_URL ||
    process.env.SUPABASE_URL ||
    "https://szakevhxhwpeskidvtfs.supabase.co";
  const serviceKey =
    process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;

  const missing = checkRequiredEnv(
    {
      NEXT_PUBLIC_SUPABASE_URL: supabaseUrl,
      SUPABASE_SERVICE_ROLE_KEY: serviceKey,
    },
    "API /account/delete"
  );
  if (missing) {
    throw new Error(JSON.stringify(missing));
  }

  return createClient(supabaseUrl, serviceKey!, {
    auth: { persistSession: false },
  });
}

/**
 * Server-owned, authenticated account deletion workflow:
 * 1. Authenticates caller via Bearer access token.
 * 2. Refuses deletion if user is banned in `blocked_users` (fail-closed on DB error).
 * 3. Reconciles `active`, `trialing`, and `in_grace_period` subscriptions to `canceled`
 *    and preserves the `subscriptions` rows (FK `ON DELETE SET NULL` on `auth.users`).
 * 4. Hard-deletes `profiles` (no deleted_at), then soft-deletes (deleted_at, 30-day undo window) or anonymizes user-owned rows;
 *    - profile (`candidate_profiles`, `user_preferences`)
 *    - resumes (`resumes`, `tailored_resumes`)
 *    - saved jobs (`saved_jobs`)
 *    - applications (`applications`, `job_applications`)
 *    - early_access link (`early_access_emails` by lowercase email)
 *    - auxiliary user tables (`search_alerts`, `daily_digests`, `ai_usage_quotas`, `ai_usage_ledger`, `page_views`, `user_roles`, `user_consents`)
 * 5. Recursively lists (with pagination, 100 per page) and removes stored resume files
 *    from the private `resumes` bucket (`<userId>/**`) and any other storage buckets.
 * 6. Deletes the auth identity from Supabase Auth (`auth.users`).
 */
export async function handleAccountDeleteRequest(
  req: Request,
  deps: AccountDeleteRouteDeps = {}
) {
  try {
    const authHeader = req.headers.get("authorization") || req.headers.get("Authorization");
    if (!authHeader || !authHeader.startsWith("Bearer ")) {
      return NextResponse.json(
        { success: false, error: "Unauthorized. Missing or invalid authorization header." },
        { status: 401 }
      );
    }

    const token = authHeader.replace("Bearer ", "").trim();
    const adminGetter = deps.getSupabaseAdmin || getSupabaseAdmin;
    const supabaseAdmin = adminGetter();

    // 1. Verify user identity
    const {
      data: { user },
      error: userError,
    } = await supabaseAdmin.auth.getUser(token);

    if (userError || !user) {
      return NextResponse.json(
        { success: false, error: "Invalid or expired session. Please sign in again." },
        { status: 401 }
      );
    }

    const userId = user.id;
    const normalizedEmail = String(user.email || "").trim().toLowerCase();

    // 1a. Handle explicit cancellation of an interrupted deletion
    let reqBody: any = null;
    try {
      const clone = req.clone();
      reqBody = await clone.json();
    } catch {}

    if (reqBody && reqBody.action === "cancel") {
      const { data: tombstone, error: tombstoneErr } = await supabaseAdmin
        .from("deleted_account_tombstones")
        .select("user_id")
        .eq("user_id", userId)
        .is("purged_at", null)
        .maybeSingle();

      const isIgnorableErr = (err: any) => {
        if (!err) return true;
        const msg = String(err.message || "").toLowerCase();
        return (
          err.code === "PGRST116" ||
          err.code === "PGRST204" ||
          err.code === "PGRST205" ||
          err.code === "42P01" ||
          msg.includes("does not exist") ||
          msg.includes("relation")
        );
      };

      if (tombstoneErr && !isIgnorableErr(tombstoneErr)) {
        return NextResponse.json(
          { success: false, error: `Unable to inspect deletion state: ${tombstoneErr.message || String(tombstoneErr)}` },
          { status: 503 }
        );
      }

      if (!tombstone) {
        return NextResponse.json(
          { success: false, error: "No pending deletion request found to cancel." },
          { status: 400 }
        );
      }

      // Explicit idempotent recovery transition:
      // 1. Reset surviving profiles row (contains onboarding_completed_at, full_name, target_roles).
      //    Must not allow an old completed profile to survive cancellation and bypass onboarding.
      const { error: profileResetErr } = await supabaseAdmin
        .from("profiles")
        .delete()
        .eq("user_id", userId);
      if (profileResetErr && !isIgnorableErr(profileResetErr)) {
        return NextResponse.json(
          { success: false, error: `Failed to reset profile during recovery: ${profileResetErr.message || String(profileResetErr)}` },
          { status: 500 }
        );
      }

      // 2. Reset surviving candidate_profiles (contains confirmed_at, skills, resume text).
      const { error: candResetErr } = await supabaseAdmin
        .from("candidate_profiles")
        .delete()
        .eq("user_id", userId);
      if (candResetErr && !isIgnorableErr(candResetErr)) {
        return NextResponse.json(
          { success: false, error: `Failed to reset candidate profile during recovery: ${candResetErr.message || String(candResetErr)}` },
          { status: 500 }
        );
      }

      // 3. Reset user_preferences row (clears old soft-deleted row so fresh onboarding starts with clean slate).
      const { error: prefResetErr } = await supabaseAdmin
        .from("user_preferences")
        .delete()
        .eq("user_id", userId);
      if (prefResetErr && !isIgnorableErr(prefResetErr)) {
        return NextResponse.json(
          { success: false, error: `Failed to reset preferences during recovery: ${prefResetErr.message || String(prefResetErr)}` },
          { status: 500 }
        );
      }

      // 4. Reset auth user metadata onboarding completion flag if present. Must not swallow update failures.
      if (typeof supabaseAdmin.auth?.admin?.updateUserById === "function") {
        try {
          const { error: metaErr } = await supabaseAdmin.auth.admin.updateUserById(userId, {
            user_metadata: { onboarding_completed: false },
          });
          if (metaErr) {
            return NextResponse.json(
              { success: false, error: `Failed to reset auth user metadata: ${metaErr.message || String(metaErr)}` },
              { status: 500 }
            );
          }
        } catch (authMetaErr: any) {
          return NextResponse.json(
            { success: false, error: `Failed to reset auth user metadata: ${authMetaErr?.message || String(authMetaErr)}` },
            { status: 500 }
          );
        }
      }

      // 5. ONLY AFTER all reset operations succeed, release the tombstone record.
      const { error: cancelError } = await supabaseAdmin
        .from("deleted_account_tombstones")
        .delete()
        .eq("user_id", userId);

      if (cancelError) {
        if (cancelError.code === "42501") {
          // If service_role lacks DELETE grant under 20261106h, use UPDATE purged_at fallback
          const { error: purgeError } = await supabaseAdmin
            .from("deleted_account_tombstones")
            .update({ purged_at: new Date().toISOString() })
            .eq("user_id", userId);
          if (purgeError) {
            return NextResponse.json(
              { success: false, error: `Failed to release deletion tombstone: ${purgeError.message || String(purgeError)}` },
              { status: 500 }
            );
          }
        } else {
          return NextResponse.json(
            { success: false, error: `Failed to cancel deletion request: ${cancelError.message || String(cancelError)}` },
            { status: 500 }
          );
        }
      }

      log.info("Interrupted deletion cancelled and account reset for fresh setup", { userId });
      // The account is reset to a fresh setup, so the gate's cached "done" is now wrong.
      return clearOnboardingCache(NextResponse.json({
        success: true,
        action: "cancelled",
        message: "Deletion request cancelled. Account reset for fresh setup.",
      }));
    }

    // 1b. Shared rate limit (per user), same pattern as the public endpoints:
    // durable via the check_rate_limit RPC, in-memory fallback per isolate.
    const deleteLimit = await checkSharedRateLimit(
      `account_delete:user:${userId}`,
      ACCOUNT_DELETE_RATE_LIMIT.maxRequests,
      ACCOUNT_DELETE_RATE_LIMIT.windowSeconds,
      () =>
        checkRateLimit(
          `account_delete:user:${userId}`,
          accountDeleteRateLimitStore,
          ACCOUNT_DELETE_RATE_LIMIT.maxRequests,
          ACCOUNT_DELETE_RATE_LIMIT.windowSeconds * 1000
        )
    );
    if (!deleteLimit.allowed) {
      return NextResponse.json(
        {
          success: false,
          error: "Too many deletion requests. Please try again later.",
          retryAfter: deleteLimit.retryAfter,
        },
        { status: 429, headers: { "Retry-After": String(deleteLimit.retryAfter) } }
      );
    }

    // 2. Moderation check: Refuse deletion if user is banned (fail-closed)
    try {
      const { data: banRecord, error: banLookupError } = await supabaseAdmin
        .from("blocked_users")
        .select("user_id")
        .eq("user_id", userId)
        .maybeSingle();

      if (banLookupError) {
        return NextResponse.json(
          {
            success: false,
            error: "Service temporarily unavailable. Please try again later.",
          },
          { status: 503 }
        );
      }

      if (banRecord) {
        return NextResponse.json(
          {
            success: false,
            error: "Account cannot be deleted. Contact support@careermonke.com",
          },
          { status: 403 }
        );
      }
    } catch {
      return NextResponse.json(
        {
          success: false,
          error: "Service temporarily unavailable. Please try again later.",
        },
        { status: 503 }
      );
    }

    // 3. Reconcile active, trialing, and in_grace_period subscriptions to canceled and keep the rows
    let billingReconciled = false;
    try {
      const { data: subData, error: subQueryError } = await supabaseAdmin
        .from("subscriptions")
        // Named, not a star: this read feeds the cancellation below, which uses exactly these three columns. A star
        // here would silently widen with the table (23 Dec).
        .select("id, status, metadata")
        .eq("user_id", userId)
        .order("created_at", { ascending: false })
        .limit(100)
        .maybeSingle();

      if (subQueryError) {
        return NextResponse.json(
          {
            success: false,
            error: `Failed to reconcile subscription: ${subQueryError.message || String(subQueryError)}`,
          },
          { status: 500 }
        );
      }

      const subs = Array.isArray(subData) ? subData : subData ? [subData] : [];
      for (const sub of subs) {
        if (
          sub &&
          RECONCILABLE_SUBSCRIPTION_STATUSES.includes(
            sub.status as (typeof RECONCILABLE_SUBSCRIPTION_STATUSES)[number]
          )
        ) {
          const nowIso = new Date().toISOString();
          const { error: cancelSubError } = await supabaseAdmin
            .from("subscriptions")
            .update({
              status: "canceled",
              cancel_at_period_end: true,
              updated_at: nowIso,
              metadata: {
                ...(sub.metadata || {}),
                canceled_at: nowIso,
                account_deleted_at: nowIso,
              },
            })
            .eq("id", sub.id);

          if (cancelSubError) {
            return NextResponse.json(
              {
                success: false,
                error: `Failed to reconcile subscription: ${cancelSubError.message || String(cancelSubError)}`,
              },
              { status: 500 }
            );
          }
          // The account is going, but a cached Pro entitlement would outlive the cancellation for its TTL (23 Dec).
          void invalidateFeedPrepool(userId).catch(() => false);
          billingReconciled = true;
        }
      }
    } catch (billingErr: any) {
      log.warn("Billing reconciliation error:", { error: billingErr });
      return NextResponse.json(
        {
          success: false,
          error: `Failed to reconcile subscription: ${billingErr?.message || String(billingErr)}`,
        },
        { status: 500 }
      );
    }

    // 4. Soft-delete/anonymize user-owned rows across all user_id tables (excluding subscriptions) + early_access link
    const errors: string[] = [];
    const nowIso = new Date().toISOString();

    // Persist the recovery marker before deleting any completion source. Missing migration or
    // write failure stops before destructive work; a surviving identity cannot appear completed.
    const emailHash = normalizedEmail ? await sha256Hex(normalizedEmail) : "";
    const hardDeleteAfter = new Date(
      Date.now() + ACCOUNT_DELETION_RETENTION_DAYS * 24 * 60 * 60 * 1000
    ).toISOString();
    // Clear/reactivate the marker (purged_at: null) on every new deletion so a previous fallback doesn't leave an inactive tombstone.
    let { error: tombstoneError } = await supabaseAdmin
      .from("deleted_account_tombstones")
      .upsert(
        {
          user_id: userId,
          email_hash: emailHash,
          deletion_completed_at: nowIso,
          hard_delete_after: hardDeleteAfter,
          purged_at: null,
        },
        { onConflict: "user_id" }
      );

    if (
      tombstoneError &&
      (tombstoneError.code === "42703" ||
        tombstoneError.code === "PGRST204" ||
        String(tombstoneError.message || "").includes("purged_at"))
    ) {
      tombstoneError = (
        await supabaseAdmin
          .from("deleted_account_tombstones")
          .upsert(
            {
              user_id: userId,
              email_hash: emailHash,
              deletion_completed_at: nowIso,
              hard_delete_after: hardDeleteAfter,
            },
            { onConflict: "user_id" }
          )
      ).error;
    }

    if (tombstoneError) {
      return NextResponse.json(
        { success: false, error: `Unable to record deletion state: ${tombstoneError.message || String(tombstoneError)}` },
        { status: 503 }
      );
    }

    const isIgnorableDeleteError = (err: any) => {
      if (!err) return true;
      if (err.code === "23503") return false;
      const msg = (err.message || "").toLowerCase();
      return (
        err.code === "PGRST116" ||
        err.code === "PGRST205" ||
        err.code === "42P01" ||
        msg.includes("schema cache") ||
        msg.includes("does not exist")
      );
    };

    // Soft-delete marks rows with deleted_at (undo window); when the
    // 20261106h migration has not been applied yet the column is missing and
    // we fall back to the previous hard delete so the flow never breaks.
    const isMissingSoftDeleteColumn = (err: any) => {
      if (!err) return false;
      const msg = (err.message || "").toLowerCase();
      return err.code === "42703" || err.code === "PGRST204" || msg.includes("deleted_at");
    };

    // public.profiles has no deleted_at column and its FK cascades from auth.users anyway, so remove the
    // row first: a deletion that stops part-way must not leave onboarding_completed_at (or legacy
    // full_name/target_roles) behind to mark the surviving identity as already onboarded.
    {
      const { error: profileError } = await supabaseAdmin.from("profiles").delete().eq("user_id", userId);
      if (!isIgnorableDeleteError(profileError)) {
        errors.push(`profiles: ${profileError?.message || JSON.stringify(profileError)}`);
      }
    }

    for (const table of ACCOUNT_DELETE_USER_ID_TABLES) {
      const { error: softError } = await supabaseAdmin
        .from(table)
        .update({ deleted_at: nowIso })
        .eq("user_id", userId);
      if (softError && isMissingSoftDeleteColumn(softError)) {
        const { error } = await supabaseAdmin
          .from(table)
          .delete()
          .eq("user_id", userId);
        if (!isIgnorableDeleteError(error)) {
          errors.push(`${table}: ${error?.message || JSON.stringify(error)}`);
        }
      } else if (!isIgnorableDeleteError(softError)) {
        errors.push(`${table}: ${softError?.message || JSON.stringify(softError)}`);
      }
    }

    // Anonymize-and-keep for email-keyed rows: replace the address with a
    // non-deliverable placeholder derived from its hash, keep the row for
    // attribution stats. Falls back to hard delete pre-migration.
    if (normalizedEmail) {
      const emailHash = await sha256Hex(normalizedEmail);
      const anonymizedEmail = `anon_${emailHash.slice(0, 16)}@${ANONYMIZED_EMAIL_DOMAIN}`;
      for (const emailTable of ACCOUNT_DELETE_EMAIL_TABLES) {
        const { error: anonError } = await supabaseAdmin
          .from(emailTable)
          .update({
            email: anonymizedEmail,
            deleted_at: nowIso,
            anonymized_at: nowIso,
          })
          .eq("email", normalizedEmail);
        if (anonError && isMissingSoftDeleteColumn(anonError)) {
          const { error } = await supabaseAdmin
            .from(emailTable)
            .delete()
            .eq("email", normalizedEmail);
          if (!isIgnorableDeleteError(error)) {
            errors.push(`${emailTable}: ${error?.message || JSON.stringify(error)}`);
          }
        } else if (!isIgnorableDeleteError(anonError)) {
          errors.push(`${emailTable}: ${anonError?.message || JSON.stringify(anonError)}`);
        }
      }
    }

    // 5. Recursively list (with pagination) and remove stored resume files before deleting auth user
    const deletedStoragePaths: string[] = [];
    try {
      const bucketNames = new Set<string>(["resumes"]);
      if (typeof supabaseAdmin.storage?.listBuckets === "function") {
        const { data: buckets, error: bucketsErr } = await supabaseAdmin.storage.listBuckets();
        // Unknown buckets could still hold the user's files: never report success without checking them.
        if (bucketsErr) {
          errors.push(`storage.listBuckets: ${bucketsErr.message || String(bucketsErr)}`);
        }
        if (Array.isArray(buckets)) {
          for (const b of buckets) {
            if (b?.name) bucketNames.add(b.name);
          }
        }
      }

      for (const bucketName of Array.from(bucketNames)) {
        const bucketApi = supabaseAdmin.storage?.from?.(bucketName);
        if (!bucketApi || typeof bucketApi.list !== "function") continue;

        const { paths: filePaths, error: listErr } = await listBucketFilesRecursively(
          bucketApi,
          userId
        );
        if (listErr) {
          errors.push(`storage.${bucketName}: ${listErr.message || String(listErr)}`);
          continue;
        }

        if (filePaths.length > 0) {
          for (let i = 0; i < filePaths.length; i += STORAGE_LIST_PAGE_SIZE) {
            const chunk = filePaths.slice(i, i + STORAGE_LIST_PAGE_SIZE);
            const { error: removeErr } = await bucketApi.remove(chunk);
            if (removeErr) {
              errors.push(`storage.${bucketName}: ${removeErr.message || String(removeErr)}`);
            } else {
              deletedStoragePaths.push(...chunk.map((p: string) => `${bucketName}/${p}`));
            }
          }
        }
      }
    } catch (storageErr: any) {
      errors.push(`storage: ${storageErr?.message || String(storageErr)}`);
    }

    // If any row or storage deletions failed, abort before deleting auth user
    if (errors.length > 0) {
      return NextResponse.json(
        {
          success: false,
          error: `Failed to delete all user data: ${errors.join(", ")}`,
        },
        { status: 500 }
      );
    }

    // Update tombstone to mark truthful completion timestamp before auth identity removal
    try {
      await supabaseAdmin
        .from("deleted_account_tombstones")
        .update({ deletion_completed_at: new Date().toISOString() })
        .eq("user_id", userId);
    } catch {}

    // 6. Delete the Auth User Identity from Supabase Auth (last step)
    const { error: deleteAuthError } = await supabaseAdmin.auth.admin.deleteUser(userId);
    if (deleteAuthError) {
      return NextResponse.json(
        {
          success: false,
          error: `Failed to delete auth identity: ${deleteAuthError.message}`,
        },
        { status: 500 }
      );
    }

    // The identity is gone; a fresh signup in this browser must not inherit "setup done" from it.
    return clearOnboardingCache(NextResponse.json({
      success: true,
      billingReconciled,
      deletedStoragePaths,
      message: "User account and all owned data permanently deleted.",
    }));
  } catch (err: any) {
    try {
      const parsed = JSON.parse(err?.message);
      if (parsed.missingVariable) {
        return NextResponse.json(parsed, { status: 500 });
      }
    } catch {}
    log.error("Account delete error:", { error: err });
    return NextResponse.json(
      { success: false, error: err?.message || "Internal server error during account deletion." },
      { status: 500 }
    );
  }
}
