import { NextResponse } from "next/server";
import { getSupabaseAdmin, isEmailInAdminList } from "@/lib/admin/auth";
import { adminDeleteUser } from "@/lib/admin/adminOps";
import { logAdminAction } from "@/lib/admin/auditLog";
import { adminError, NO_STORE } from "@/lib/admin/routeGuard";
import { verifyAdminSession } from "@/lib/admin/auth";

export const runtime = "edge";

// Destructive. Needs the admin session, the target userId and the target's exact email as confirmation. Audited before and after.
export async function POST(req: Request) {
  const auth = await verifyAdminSession(req);
  if (!auth.isAdmin || !auth.user) {
    return NextResponse.json({ error: "Forbidden: Admin access only." }, { status: 403 });
  }
  try {
    const body = await req.json().catch(() => ({}));
    const userId = typeof body?.userId === "string" ? body.userId : "";
    const confirmEmail = typeof body?.confirmEmail === "string" ? body.confirmEmail : "";
    // Fail closed: no destructive step runs unless the pre-delete audit row was written.
    const audited = await logAdminAction({ adminUserId: auth.user.id, action: "user.delete_requested", targetType: "user", targetId: userId, request: req });
    if (!audited) return NextResponse.json({ error: "Audit log unavailable; delete refused" }, { status: 503, headers: NO_STORE });
    const result = await adminDeleteUser(getSupabaseAdmin(), { userId, confirmEmail, actingAdminId: auth.user.id, isProtectedEmail: isEmailInAdminList });
    await logAdminAction({
      adminUserId: auth.user.id,
      action: result.ok ? "user.delete" : "user.delete_failed",
      targetType: "user",
      targetId: userId,
      metadata: { status: result.status, steps: result.steps ?? {} },
      request: req,
    });
    if (!result.ok) return NextResponse.json({ error: result.error, steps: result.steps }, { status: result.status });
    return NextResponse.json({ ok: true, userId, steps: result.steps });
  } catch (err: any) {
    return adminError(req, err, "Delete failed");
  }
}
