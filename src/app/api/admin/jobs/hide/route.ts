import { NextResponse } from "next/server";
import { getSupabaseAdmin, verifyAdminSession } from "@/lib/admin/auth";
import { logAdminAction } from "@/lib/admin/auditLog";
import { adminError, NO_STORE } from "@/lib/admin/routeGuard";
import { getRedis } from "@/lib/cache/redis";
import { purgeSharedResponseCache } from "@/lib/cache/sharedResponseCache";

export const runtime = "edge";

// Hide or unhide one job for moderation.
//
// A hide is a moderation state, not a delete and not an ingest state: the row keeps its data, `status` becomes
// 'hidden' and `is_active` false. That pair is what takes it out of the public view immediately, because
// public.jobs_public reads `WHERE is_active = true OR status = 'active'` - flipping is_active alone would leave
// a row with status 'active' visible. The status CHECK allows 'hidden' only after the 20261211a migration.
//
// Unhide restores what the hide recorded, never a guessed "active": a job that was already expired when it was
// hidden goes back to expired, so moderation cannot resurrect a dead listing. The prior state is read from the
// newest job.hide audit row for that job. With no such row the route fails closed to expired and is_active false:
// a listing nobody verified as live is never put back in front of job seekers, and the response plus the route's
// own audit row say which path ran.
//
// Ingest must not undo a hide either: public.jobs is rewritten to is_active true / status 'active' on every run
// of its source, so both ingest write paths exclude hidden rows (src/lib/jobs/moderationWrite.ts).
//
// Audit-first and fail-closed: if the audit row cannot be written, nothing changes.

const MAX_REASON = 300;
const MAX_ID = 64;

function cleanReason(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const s = raw.replace(/\s+/g, " ").trim().slice(0, MAX_REASON);
  return s.length > 0 ? s : null;
}

type JobState = { status: string | null; is_active: boolean | null };

async function readJobState(db: any, jobId: string): Promise<JobState | null> {
  const res: any = await db.from("jobs").select("id,status,is_active").eq("id", jobId).limit(1);
  if (res?.error) throw new Error(res.error.message);
  const row = Array.isArray(res?.data) ? res.data[0] : null;
  return row ? { status: row.status ?? null, is_active: row.is_active ?? null } : null;
}

async function priorState(db: any, jobId: string): Promise<{ status: string; isActive: boolean; source: "audit" | "default" }> {
  try {
    const res: any = await db
      .from("admin_audit_log")
      .select("metadata")
      .eq("action", "job.hide")
      .eq("target_id", jobId)
      .order("created_at", { ascending: false })
      .limit(1);
    const meta = res?.data?.[0]?.metadata;
    if (meta && typeof meta.from_status === "string" && typeof meta.from_is_active === "boolean") {
      return { status: meta.from_status, isActive: meta.from_is_active, source: "audit" };
    }
  } catch {
    // No audit trail reachable: fail closed to the state that cannot resurrect an unverified listing.
  }
  return { status: "expired", isActive: false, source: "default" };
}

// A hidden row leaves public.jobs_public, but a page cached before the hide still contains it, so the search
// response cache is dropped after every successful change. Worst case after the bust is the next request: the
// page that used to be a hit becomes a miss and refills from the database. Best-effort - the mutation is
// already audited and applied by the time this runs, so a cache failure is reported, never thrown.
async function purgeSearchCache(): Promise<{ deleted: number; complete: boolean }> {
  try {
    const result = await purgeSharedResponseCache(getRedis());
    return { deleted: result.deleted, complete: result.complete };
  } catch {
    return { deleted: 0, complete: false };
  }
}

function checkConstraintError(err: any): boolean {
  const code = String(err?.code ?? "");
  const text = `${String(err?.message ?? "")} ${String(err?.details ?? "")}`.toLowerCase();
  return code === "23514" || text.includes("jobs_status_check") || text.includes("check constraint");
}

// Body: { jobId, action: "hide" | "unhide", reason? }. A hide requires a reason; an unhide does not.
export async function POST(req: Request) {
  const auth = await verifyAdminSession(req);
  if (!auth.isAdmin || !auth.user) {
    return NextResponse.json({ error: "Forbidden: Admin access only." }, { status: 403, headers: NO_STORE });
  }
  try {
    const body = await req.json().catch(() => ({}));
    const jobId = typeof body?.jobId === "string" ? body.jobId.trim() : "";
    const action = body?.action;
    if (!jobId || jobId.length > MAX_ID) {
      return NextResponse.json({ error: "jobId is required" }, { status: 400, headers: NO_STORE });
    }
    if (action !== "hide" && action !== "unhide") {
      return NextResponse.json({ error: "action must be 'hide' or 'unhide'" }, { status: 400, headers: NO_STORE });
    }
    const reason = cleanReason(body?.reason);
    if (action === "hide" && !reason) {
      return NextResponse.json({ error: `A reason (up to ${MAX_REASON} characters) is required to hide a job` }, { status: 400, headers: NO_STORE });
    }

    const db = getSupabaseAdmin();
    const current = await readJobState(db, jobId);
    if (!current) {
      return NextResponse.json({ error: "No job with that id" }, { status: 404, headers: NO_STORE });
    }

    if (action === "hide") {
      if (current.status === "hidden") {
        return NextResponse.json({ error: "That job is already hidden" }, { status: 409, headers: NO_STORE });
      }
      if (current.status !== "active" || current.is_active !== true) {
        return NextResponse.json(
          { error: `That job is not live (status ${current.status ?? "null"}, is_active ${String(current.is_active)}), so there is nothing to hide.` },
          { status: 409, headers: NO_STORE },
        );
      }
      const audited = await logAdminAction({
        adminUserId: auth.user.id,
        action: "job.hide",
        targetType: "job",
        targetId: jobId,
        metadata: { reason, from_status: current.status, from_is_active: current.is_active, to_status: "hidden", to_is_active: false },
        request: req,
      });
      if (!audited) {
        return NextResponse.json({ error: "Audit log unavailable; nothing changed" }, { status: 503, headers: NO_STORE });
      }
      const res: any = await db.from("jobs").update({ status: "hidden", is_active: false }).eq("id", jobId);
      if (res?.error) {
        await logAdminAction({
          adminUserId: auth.user.id,
          action: "job.hide.failed",
          targetType: "job",
          targetId: jobId,
          metadata: { reason, error: String(res.error.message ?? "").slice(0, 200) },
          request: req,
        });
        if (checkConstraintError(res.error)) {
          return NextResponse.json(
            { error: "The jobs.status CHECK does not allow 'hidden' yet. Apply supabase/migrations/20261211a_jobs_status_hidden.sql, then retry. Nothing changed." },
            { status: 503, headers: NO_STORE },
          );
        }
        return NextResponse.json({ error: "Could not hide the job; nothing changed" }, { status: 503, headers: NO_STORE });
      }
      const cache = await purgeSearchCache();
      return NextResponse.json({ ok: true, jobId, status: "hidden", isActive: false, reason, cache }, { headers: NO_STORE });
    }

    // unhide
    if (current.status !== "hidden") {
      return NextResponse.json({ error: "That job is not hidden" }, { status: 409, headers: NO_STORE });
    }
    const prior = await priorState(db, jobId);
    const audited = await logAdminAction({
      adminUserId: auth.user.id,
      action: "job.unhide",
      targetType: "job",
      targetId: jobId,
      metadata: {
        from_status: "hidden",
        from_is_active: false,
        to_status: prior.status,
        to_is_active: prior.isActive,
        restored_from: prior.source,
        reason: reason ?? null,
      },
      request: req,
    });
    if (!audited) {
      return NextResponse.json({ error: "Audit log unavailable; nothing changed" }, { status: 503, headers: NO_STORE });
    }
    const res: any = await db.from("jobs").update({ status: prior.status, is_active: prior.isActive }).eq("id", jobId);
    if (res?.error) {
      await logAdminAction({
        adminUserId: auth.user.id,
        action: "job.unhide.failed",
        targetType: "job",
        targetId: jobId,
        metadata: { error: String(res.error.message ?? "").slice(0, 200) },
        request: req,
      });
      return NextResponse.json({ error: "Could not unhide the job; nothing changed" }, { status: 503, headers: NO_STORE });
    }
    const cache = await purgeSearchCache();
    return NextResponse.json(
      {
        ok: true,
        jobId,
        status: prior.status,
        isActive: prior.isActive,
        restoredFrom: prior.source,
        cache,
        note: prior.source === "default"
          ? "No hide record found for this job, so it was restored to expired (is_active false) rather than live: a listing nobody verified as live is never put back in front of job seekers."
          : null,
      },
      { headers: NO_STORE },
    );
  } catch (err: any) {
    return adminError(req, err, "Failed to change job moderation state");
  }
}
