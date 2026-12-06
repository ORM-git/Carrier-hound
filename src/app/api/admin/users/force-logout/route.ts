import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/admin/auth";
import { forceLogoutUser } from "@/lib/admin/adminOps";
import { logAdminAction } from "@/lib/admin/auditLog";
import { adminError, requireAdmin } from "@/lib/admin/routeGuard";

export const runtime = "edge";

export async function POST(req: Request) {
  const g = await requireAdmin(req);
  if ("response" in g) return g.response;
  try {
    const body = await req.json().catch(() => ({}));
    const userId = typeof body?.userId === "string" ? body.userId : "";
    const result = await forceLogoutUser(getSupabaseAdmin(), userId);
    if (!result.ok) return NextResponse.json({ error: result.error }, { status: result.status });
    await logAdminAction({ adminUserId: g.user.id, action: "user.force_logout", targetType: "user", targetId: userId, request: req });
    return NextResponse.json({ ok: true, userId, message: "All sessions for this user were revoked." });
  } catch (err: any) {
    return adminError(req, err, "Force logout failed");
  }
}
