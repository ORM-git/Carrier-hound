import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/admin/auth";
import { listAuditLog, clampInt } from "@/lib/admin/adminOps";
import { adminError, NO_STORE } from "@/lib/admin/routeGuard";
import { verifyAdminSession } from "@/lib/admin/auth";

export const runtime = "edge";

// Read-only viewer for admin_audit_log. No POST/PUT/DELETE exist; the table itself is append-only by trigger.
export async function GET(req: Request) {
  const auth = await verifyAdminSession(req);
  if (!auth.isAdmin || !auth.user) {
    return NextResponse.json({ error: "Forbidden: Admin access only." }, { status: 403 });
  }
  const sp = new URL(req.url).searchParams;
  try {
    const result = await listAuditLog(getSupabaseAdmin(), {
      limit: clampInt(sp.get("limit"), 100, 1, 500),
      before: sp.get("before"),
      action: sp.get("action"),
      adminUserId: sp.get("admin"),
      targetId: sp.get("target"),
    });
    return NextResponse.json({ ok: true, ...result }, { headers: NO_STORE });
  } catch (err: any) {
    return adminError(req, err, "Failed to read audit log");
  }
}
