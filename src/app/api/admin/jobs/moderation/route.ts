import { NextResponse } from "next/server";
import { getSupabaseAdmin, verifyAdminSession } from "@/lib/admin/auth";
import { adminError, NO_STORE } from "@/lib/admin/routeGuard";
import { logAdminAction } from "@/lib/admin/auditLog";
import { listHiddenJobs, setJobHidden, validateSetHiddenInput } from "@/lib/admin/jobModeration";

export const runtime = "edge";

// Hide/unhide a job for moderation review. Inert until the jobs.hidden migration is applied: the probe refuses the
// write with a 409 that names the missing statement, and GET answers available:false, so the panel can render a
// disabled state rather than a button that fails.
export async function GET(req: Request) {
  // Called directly rather than through requireAdmin, the same way every other admin route does it: the posture guard
  // reads for this call, and a wrapper would hide the check from it.
  const auth = await verifyAdminSession(req);
  if (!auth.isAdmin || !auth.user) {
    return NextResponse.json({ error: "Forbidden: Admin access only." }, { status: 403, headers: NO_STORE });
  }

  const sp = new URL(req.url).searchParams;
  const limit = Number(sp.get("limit") || 50);
  try {
    const out = await listHiddenJobs(getSupabaseAdmin(), { limit: Number.isFinite(limit) ? limit : 50 });
    return NextResponse.json({ ok: true, ...out }, { headers: NO_STORE });
  } catch (err: any) {
    return adminError(req, err, "Failed to load hidden jobs");
  }
}

export async function POST(req: Request) {
  // Called directly rather than through requireAdmin, the same way every other admin route does it: the posture guard
  // reads for this call, and a wrapper would hide the check from it.
  const auth = await verifyAdminSession(req);
  if (!auth.isAdmin || !auth.user) {
    return NextResponse.json({ error: "Forbidden: Admin access only." }, { status: 403, headers: NO_STORE });
  }

  let body: any;
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "Expected a JSON body." }, { status: 400, headers: NO_STORE });
  }

  const valid = validateSetHiddenInput({
    id: body?.id,
    hidden: body?.hidden,
    reason: body?.reason ?? null,
    actor: auth.user.id,
  });
  if (!valid.ok) {
    return NextResponse.json({ error: valid.error }, { status: valid.status, headers: NO_STORE });
  }

  try {
    // Audit first, and fail closed: a moderation write with no audit row is a hidden job nobody can account for, so
    // the write does not happen when the entry cannot be written. This is the same order the flags route uses.
    const audited = await logAdminAction({
      adminUserId: auth.user.id,
      action: valid.hidden ? "job.hide" : "job.unhide",
      targetType: "job",
      targetId: valid.id,
      metadata: { reason: valid.reason || null },
      request: req,
    });
    if (!audited) {
      return NextResponse.json(
        { error: "The audit entry could not be written; nothing was changed." },
        { status: 503, headers: NO_STORE }
      );
    }

    const out = await setJobHidden(getSupabaseAdmin(), {
      id: valid.id,
      hidden: valid.hidden,
      reason: valid.reason,
      actor: auth.user.id,
    });

    if (!out.ok) {
      return NextResponse.json(
        { error: out.error, available: out.unavailable ? false : undefined },
        { status: out.status, headers: NO_STORE }
      );
    }

    return NextResponse.json({ ok: true, job: out.job }, { headers: NO_STORE });
  } catch (err: any) {
    return adminError(req, err, "Failed to update the job");
  }
}
