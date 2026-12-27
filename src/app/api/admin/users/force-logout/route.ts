import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/admin/auth";
import { forceLogoutUser } from "@/lib/admin/adminOps";
import { logAdminAction } from "@/lib/admin/auditLog";
import { adminError, NO_STORE } from "@/lib/admin/routeGuard";
import { verifyAdminSession } from "@/lib/admin/auth";

export const runtime = "edge";

export async function POST(req: Request) {
  const auth = await verifyAdminSession(req);
  if (!auth.isAdmin || !auth.user) {
    return NextResponse.json({ error: "Forbidden: Admin access only." }, { status: 403 });
  }
  try {
    const body = await req.json().catch(() => ({}));
    const userId = typeof body?.userId === "string" ? body.userId : "";
    const result = await forceLogoutUser(getSupabaseAdmin(), userId);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    await logAdminAction({ adminUserId: auth.user.id, action: "user.force_logout", targetType: "user", targetId: userId, request: req });
    return NextResponse.json({ ok: true, userId, message: "All sessions for this user were revoked." }, { headers: NO_STORE });
  } catch (err: any) {
    return adminError(req, err, "Force logout failed");
  }
}
