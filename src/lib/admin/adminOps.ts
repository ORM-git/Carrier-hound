// Server-side admin operations: audit-log viewer, billing overview, scraper health, AI usage, force logout, admin delete.
// Pure functions over a Supabase admin client so they can be tested with a fake. Callers must already have passed verifyAdminSession.
import { evaluateSourceHealth, type IngestRunSnapshot } from "@/lib/observability/sourceHealth";
import { USER_ID_RE, missingColumnFrom } from "@/lib/admin/userDetail";
import {
  ACCOUNT_DELETE_EMAIL_TABLES,
  ACCOUNT_DELETE_USER_ID_TABLES,
  listBucketFilesRecursively,
} from "@/lib/account/deleteHandler";

const DAY_MS = 86_400_000;

export function clampInt(raw: string | null | undefined, def: number, min: number, max: number): number {
  const n = parseInt(String(raw ?? ""), 10);
  if (!Number.isFinite(n)) return def;
  return Math.min(max, Math.max(min, n));
}

const missingTable = (err: any) => {
  const msg = String(err?.message || "").toLowerCase();
  return err?.code === "PGRST205" || err?.code === "42P01" || msg.includes("does not exist") || msg.includes("schema cache");
};

// ---------- audit log (read-only viewer) ----------
export interface AuditQuery { limit?: number; before?: string | null; action?: string | null; adminUserId?: string | null; targetId?: string | null }

export async function listAuditLog(admin: any, q: AuditQuery = {}) {
  const limit = clampInt(String(q.limit ?? ""), 100, 1, 500);
  let query = admin
    .from("admin_audit_log")
    .select("id, created_at, admin_user_id, action, target_type, target_id, metadata, ip_hash")
    .order("created_at", { ascending: false })
    .limit(limit);
  if (q.before && !Number.isNaN(Date.parse(q.before))) query = query.lt("created_at", q.before);
  if (q.action) query = query.eq("action", q.action);
  if (q.adminUserId && USER_ID_RE.test(q.adminUserId)) query = query.eq("admin_user_id", q.adminUserId);
  if (q.targetId) query = query.eq("target_id", q.targetId);
  const { data, error } = await query;
  if (error) throw new Error(missingTable(error) ? "admin_audit_log table is missing" : error.message);
  const rows = (data || []) as any[];
  return { rows, nextBefore: rows.length === limit ? rows[rows.length - 1].created_at : null };
}

// ---------- billing overview ----------
export async function getBillingOverview(admin: any, days = 30, now = Date.now()) {
  const since = new Date(now - days * DAY_MS).toISOString();
  const { data: orders, error } = await admin
    .from("payment_orders")
    .select("id, user_id, plan_code, addon_code, amount_paise, currency, status, created_at, paid_at")
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(2000);
  if (error) throw new Error(missingTable(error) ? "payment_orders table is missing" : error.message);
  const rows = (orders || []) as any[];
  const byStatus: Record<string, { count: number; amountPaise: number }> = {};
  const byPlan: Record<string, { paidCount: number; paidPaise: number }> = {};
  for (const o of rows) {
    const s = String(o.status || "unknown");
    (byStatus[s] ||= { count: 0, amountPaise: 0 });
    byStatus[s].count++;
    byStatus[s].amountPaise += Number(o.amount_paise) || 0;
    if (s === "paid") {
      const key = String(o.plan_code || (o.addon_code ? `addon:${o.addon_code}` : "other"));
      (byPlan[key] ||= { paidCount: 0, paidPaise: 0 });
      byPlan[key].paidCount++;
      byPlan[key].paidPaise += Number(o.amount_paise) || 0;
    }
  }
  let activeSubscriptions: number | null = null;
  const nowIso = new Date(now).toISOString();
  const subs = await admin
    .from("subscriptions")
    .select("id", { count: "exact", head: true })
    .eq("status", "active")
    .gt("current_period_end", nowIso);
  if (!subs.error) activeSubscriptions = subs.count ?? 0;
  return {
    windowDays: days,
    truncated: rows.length >= 2000,
    byStatus,
    byPlan,
    paidPaise: byStatus.paid?.amountPaise ?? 0,
    failedCount: (byStatus.failed?.count ?? 0) + (byStatus.expired?.count ?? 0),
    activeSubscriptions,
    recent: rows.slice(0, 100),
  };
}

// ---------- scraper health ----------
export async function getScraperHealth(admin: any, now = Date.now()) {
  const { data, error } = await admin
    .from("ingest_runs")
    .select("id, started_at, finished_at, duration_seconds, companies_processed, total_active, total_verified, status, error, per_source_counts")
    .order("started_at", { ascending: false })
    .limit(60);
  if (error) throw new Error(missingTable(error) ? "ingest_runs table is missing" : error.message);
  const runs = (data || []) as any[];
  const snapshots: IngestRunSnapshot[] = runs.map((r) => ({
    started_at: r.started_at, finished_at: r.finished_at, status: r.status, per_source_counts: r.per_source_counts,
  }));
  const health = evaluateSourceHealth(snapshots, { maxFailuresInWindow: 3, staleAfterHours: 30 }, new Date(now).toISOString());
  // The newest row may be the run in flight (status "running", finished_at null). Per-source display wants the newest
  // row that actually finished, or the admin page shows an empty source list for the length of every run.
  const latest = runs.find((r) => r && r.finished_at) || null;
  const perSource = latest && latest.per_source_counts && typeof latest.per_source_counts === "object" ? latest.per_source_counts : {};
  return {
    health,
    latest: latest && { ...latest, per_source_counts: undefined },
    perSourceLatest: perSource,
    recentRuns: runs.slice(0, 30).map((r) => ({ ...r, per_source_counts: undefined })),
  };
}

// ---------- AI usage and cost controls (read-only) ----------
export async function getAiUsage(admin: any, days = 7, now = Date.now()) {
  const since = new Date(now - days * DAY_MS).toISOString();
  const { data, error } = await admin
    .from("ai_generations")
    .select("user_id, feature, model, total_tokens, status, created_at")
    .gte("created_at", since)
    .is("deleted_at", null)
    .order("created_at", { ascending: false })
    .limit(10000);
  if (error) throw new Error(missingTable(error) ? "ai_generations table is missing" : error.message);
  const rows = (data || []) as any[];
  const byDay: Record<string, { calls: number; tokens: number; failed: number }> = {};
  const byFeature: Record<string, { calls: number; tokens: number }> = {};
  const byUser: Record<string, { calls: number; tokens: number }> = {};
  for (const r of rows) {
    const day = String(r.created_at).slice(0, 10);
    const t = Number(r.total_tokens) || 0;
    (byDay[day] ||= { calls: 0, tokens: 0, failed: 0 });
    byDay[day].calls++; byDay[day].tokens += t;
    if (r.status && r.status !== "completed") byDay[day].failed++;
    (byFeature[r.feature] ||= { calls: 0, tokens: 0 }); byFeature[r.feature].calls++; byFeature[r.feature].tokens += t;
    (byUser[r.user_id] ||= { calls: 0, tokens: 0 }); byUser[r.user_id].calls++; byUser[r.user_id].tokens += t;
  }
  const topUsers = Object.entries(byUser).sort((a, b) => b[1].tokens - a[1].tokens).slice(0, 20).map(([userId, v]) => ({ userId, ...v }));
  return { windowDays: days, truncated: rows.length >= 10000, byDay, byFeature, topUsers, totalTokens: rows.reduce((s, r) => s + (Number(r.total_tokens) || 0), 0) };
}

// ---------- force logout ----------
/** Revokes every session and refresh token of a user. Needs the admin_revoke_user_sessions SQL function (see the PR notes). */
export async function forceLogoutUser(admin: any, userId: string): Promise<{ ok: true } | { ok: false; status: number; error: string }> {
  if (!USER_ID_RE.test(userId)) return { ok: false, status: 400, error: "A valid userId (uuid) is required" };
  const { error } = await admin.rpc("admin_revoke_user_sessions", { target_user: userId });
  if (error) {
    const msg = String(error.message || "");
    if (error.code === "PGRST202" || /could not find the function|does not exist/i.test(msg)) {
      return { ok: false, status: 501, error: "admin_revoke_user_sessions SQL function is not applied yet" };
    }
    return { ok: false, status: 500, error: msg || "Force logout failed" };
  }
  return { ok: true };
}

// ---------- admin delete user ----------
export interface AdminDeleteResult { ok: boolean; status: number; error?: string; steps?: Record<string, string> }

/**
 * Hard-deletes a user and their rows. Refuses: the acting admin, any allowlisted admin email, a mismatched confirmation email,
 * and a user with an active subscription (cancel it in Razorpay first, so a live mandate is never orphaned).
 */
export async function adminDeleteUser(
  admin: any,
  opts: { userId: string; confirmEmail: string; actingAdminId: string; isProtectedEmail: (email?: string | null) => boolean },
  now = Date.now()
): Promise<AdminDeleteResult> {
  const { userId, confirmEmail, actingAdminId } = opts;
  if (!USER_ID_RE.test(userId)) return { ok: false, status: 400, error: "A valid userId (uuid) is required" };
  if (userId === actingAdminId) return { ok: false, status: 400, error: "Admin cannot delete themselves." };
  const { data: got, error: getErr } = await admin.auth.admin.getUserById(userId);
  const user = got?.user;
  if (getErr || !user) return { ok: false, status: 404, error: "User not found" };
  const email = String(user.email || "").trim().toLowerCase();
  if (opts.isProtectedEmail(email)) return { ok: false, status: 400, error: "Admin accounts cannot be deleted here." };
  if (!email || String(confirmEmail || "").trim().toLowerCase() !== email) {
    return { ok: false, status: 400, error: "confirmEmail must match the user's email exactly." };
  }
  const subs = await admin
    .from("subscriptions")
    .select("id, status, current_period_end")
    .eq("user_id", userId)
    .in("status", ["active", "trialing", "in_grace_period"]);
  if (subs.error && !missingTable(subs.error)) return { ok: false, status: 503, error: "Could not check subscriptions; nothing was deleted." };
  const live = ((subs.data || []) as any[]).filter((s) => !s.current_period_end || Date.parse(s.current_period_end) > now);
  if (live.length > 0) return { ok: false, status: 409, error: "User has an active subscription. Cancel it first, then delete." };

  const steps: Record<string, string> = {};
  // Lock the account first so nothing signs in mid-delete.
  await admin.auth.admin.updateUserById(userId, { ban_duration: "876000h" });
  for (const t of ACCOUNT_DELETE_USER_ID_TABLES) {
    const { error } = await admin.from(t).delete().eq("user_id", userId);
    steps[t] = error ? (missingTable(error) ? "skipped (table missing)" : `error: ${error.message}`) : "deleted";
  }
  for (const t of ACCOUNT_DELETE_EMAIL_TABLES) {
    const { error } = await admin.from(t).delete().eq("email", email);
    steps[t] = error ? (missingTable(error) ? "skipped (table missing)" : `error: ${error.message}`) : "deleted";
  }
  try {
    const bucket = admin.storage?.from?.("resumes");
    const { paths, error } = await listBucketFilesRecursively(bucket, userId);
    if (error) steps.storage_resumes = `error: ${error.message || String(error)}`;
    else if (paths.length) {
      const rm = await bucket.remove(paths);
      steps.storage_resumes = rm?.error ? `error: ${rm.error.message}` : `removed ${paths.length}`;
    } else steps.storage_resumes = "none";
  } catch (e: any) {
    steps.storage_resumes = `error: ${e?.message || "storage failed"}`;
  }
  const failed = Object.values(steps).some((v) => v.startsWith("error"));
  if (failed) return { ok: false, status: 500, error: "Some data could not be deleted; the auth user was kept so the delete can be retried.", steps };
  const del = await admin.auth.admin.deleteUser(userId);
  if (del?.error) return { ok: false, status: 500, error: del.error.message || "Auth user delete failed", steps };
  steps.auth_user = "deleted";
  return { ok: true, status: 200, steps };
}

// ---------- job and company lookups (read-only) ----------
/** Keeps letters, digits, spaces and a few safe marks so the text can sit inside a PostgREST or() filter. */
export function safeSearchTerm(raw: string | null | undefined): string {
  return String(raw ?? "").replace(/[^A-Za-z0-9\u00C0-\u024F .&'-]/g, " ").replace(/\s+/g, " ").trim().slice(0, 60);
}

export async function searchJobs(admin: any, q: { q?: string | null; active?: "true" | "false" | null; limit?: number }) {
  const limit = Math.min(Math.max(q.limit ?? 50, 1), 100);
  let query = admin
    .from("jobs")
    .select("id, title, company, company_id, source, source_type, source_job_id, location, is_active, status, posted_at, last_seen_at, apply_url")
    .order("last_seen_at", { ascending: false })
    .limit(limit);
  const term = safeSearchTerm(q.q);
  if (term) query = query.or(`title.ilike.%${term}%,company.ilike.%${term}%`);
  if (q.active === "true") query = query.eq("is_active", true);
  if (q.active === "false") query = query.eq("is_active", false);
  const { data, error } = await query;
  if (error) throw new Error(error.message);
  return { rows: (data || []) as any[], limit };
}

// Columns the company list reads. Only columns production actually has: naming one it does not have fails the
// whole request (PostgREST PGRST204), which is what `last_failure_at` did - that column exists in the repo's
// supabase/schema.sql and in no applied migration, so production has never had it.
export const COMPANY_LIST_COLUMNS = [
  "id",
  "name",
  "slug",
  "ats_type",
  "careers_url",
  "country_code",
  "enabled",
  "failure_count",
  "last_success_at",
  "last_job_count",
];

/** Repo-schema columns this list does not select because production has no such column. */
export const COMPANY_COLUMNS_UNAVAILABLE = ["last_failure_at"];

export async function listCompanies(admin: any, q: { q?: string | null; enabled?: "true" | "false" | null; limit?: number }) {
  const limit = Math.min(Math.max(q.limit ?? 50, 1), 100);
  let cols = [...COMPANY_LIST_COLUMNS];
  const build = () => {
    let query = admin
      .from("companies")
      .select(cols.join(","))
      .order("failure_count", { ascending: false })
      .limit(limit);
    const term = safeSearchTerm(q.q);
    if (term) query = query.or(`name.ilike.%${term}%,slug.ilike.%${term}%`);
    if (q.enabled === "true") query = query.eq("enabled", true);
    if (q.enabled === "false") query = query.eq("enabled", false);
    return query;
  };
  let res: any = await build();
  // A column the repo schema has and this database does not must cost that column, never the page. Same
  // drop-and-retry as the user record sections, so schema drift cannot turn this list into a 500.
  const dropped: string[] = [];
  for (let i = 0; i < 8 && res?.error; i++) {
    const missing = missingColumnFrom(String(res.error.message || ""), cols);
    if (!missing || cols.length <= 1) break;
    dropped.push(missing);
    cols = cols.filter((c) => c !== missing);
    res = await build();
  }
  if (res?.error) throw new Error(res.error.message);
  return { rows: (res?.data || []) as any[], limit, unavailableColumns: [...COMPANY_COLUMNS_UNAVAILABLE, ...dropped] };
}
