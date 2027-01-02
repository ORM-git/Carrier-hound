import { NextResponse } from "next/server";
import { getSupabaseAdminClient } from "@/lib/ai/serviceHandler";
import { checkAccountOnboardingCompleted } from "@/lib/auth/onboarding";
import { getRequestContext } from "@cloudflare/next-on-pages";
import { createLogger } from "@/lib/observability/logger";

const log = createLogger({ context: { route: "/api/account/status" } });

export const runtime = "edge";

const CACHE_CONTROL_HEADER = "private, no-cache, no-store, must-revalidate";

function jsonResponse(data: any, status: number = 200): NextResponse {
  return NextResponse.json(data, {
    status,
    headers: {
      "Cache-Control": CACHE_CONTROL_HEADER,
    },
  });
}

function isMissingTombstoneTable(err: any): boolean {
  if (!err) return false;
  const msg = String(err.message || "").toLowerCase();
  return (
    err.code === "42P01" ||
    err.code === "PGRST204" ||
    err.code === "PGRST205" ||
    msg.includes("does not exist") ||
    msg.includes("relation")
  );
}

export async function GET(req: Request) {
  let cfEnv: Record<string, any> | undefined;
  try {
    const ctx = getRequestContext();
    if (ctx?.env) {
      cfEnv = ctx.env as Record<string, any>;
    }
  } catch {}

  const authHeader = req.headers.get("authorization") || req.headers.get("Authorization");
  if (!authHeader || !authHeader.startsWith("Bearer ")) {
    return jsonResponse({ error: "Unauthorized: Missing authentication token" }, 401);
  }

  const token = authHeader.replace("Bearer ", "").trim();
  let supabaseAdmin: any;
  try {
    supabaseAdmin = getSupabaseAdminClient(cfEnv, true);
  } catch (err: any) {
    log.error("Database service unavailable in /api/account/status", {
      error: err?.message || err,
    });
    return jsonResponse({ error: "Database service unavailable" }, 503);
  }

  const {
    data: { user },
    error: authError,
  } = await supabaseAdmin.auth.getUser(token);

  if (authError || !user) {
    return jsonResponse({ error: "Unauthorized: Invalid session" }, 401);
  }

  const userId = user.id;

  // 1. The deletion read, the setup check and the profile date all start here, together (row 434, 2 Jan 2027). They
  // were read one after the other, so /start waited for the sum of three round trips. They answer different questions
  // and none needs another's result, so they run beside each other.
  //
  // The deletion answer still decides first: a tombstone, or a read that failed, answers before either of the other
  // two is looked at, whatever they came back with. Both of them swallow their own failure - nothing reads their
  // result on a deleted account, and an unawaited rejection would be an unhandled error.
  let tombstoneRead: Promise<{ data: any; error: any }>;
  try {
    tombstoneRead = Promise.resolve(
      supabaseAdmin
        .from("deleted_account_tombstones")
        .select("user_id, created_at, deletion_completed_at")
        .eq("user_id", userId)
        .is("purged_at", null)
        .maybeSingle()
    )
      .then((res: any) => ({ data: res?.data ?? null, error: res?.error ?? null }))
      .catch((err: any) => ({ data: null, error: err }));
  } catch (err: any) {
    log.error("Unexpected error verifying tombstone state", { error: err?.message || err });
    tombstoneRead = Promise.resolve({ data: null, error: err });
  }

  let completedRead: Promise<boolean>;
  try {
    completedRead = Promise.resolve(checkAccountOnboardingCompleted(supabaseAdmin, userId))
      .then((value) => Boolean(value))
      .catch((err: any) => {
        log.error("Failed to evaluate onboarding completion", { error: err?.message || err });
        return false;
      });
  } catch (err: any) {
    log.error("Failed to evaluate onboarding completion", { error: err?.message || err });
    completedRead = Promise.resolve(false);
  }

  // WHEN it completed, so the post-onboarding demo can be limited to readers who finish onboarding after it shipped
  // (owner, 15 Dec). Null when the row or the column is missing: the demo then does not run, which is the safe side.
  const onboardingCompletedAtRead: Promise<string | null> = Promise.resolve()
    .then(() =>
      supabaseAdmin
        .from("profiles")
        .select("onboarding_completed_at")
        .eq("user_id", userId)
        .maybeSingle()
    )
    .then(({ data: profile }: any) => {
      const at = profile?.onboarding_completed_at;
      return typeof at === "string" && Number.isFinite(Date.parse(at)) ? at : null;
    })
    .catch((err: any) => {
      log.warn("onboarding_completed_at read failed; the post-onboarding demo will not run", {
        error: err?.message,
      });
      return null;
    });

  const { data: tombstone, error: tombstoneErr } = await tombstoneRead;

  if (tombstoneErr && !isMissingTombstoneTable(tombstoneErr)) {
    log.error("Failed to query deleted_account_tombstones under server authority", {
      code: tombstoneErr.code,
      message: tombstoneErr.message,
    });
    return jsonResponse({ error: "Service temporarily unavailable" }, 503);
  }

  if (tombstone) {
    return jsonResponse({
      onboardingCompleted: false,
      deletionPending: true,
      accountState: "deletion_pending",
    });
  }

  // 2. The two setup answers, which have been running since step 1.
  const completed = await completedRead;
  const onboardingCompletedAt = await onboardingCompletedAtRead;

  return jsonResponse({
    onboardingCompleted: completed,
    onboardingCompletedAt,
    deletionPending: false,
    accountState: "active",
  });
}
