import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/admin/auth";
import { listAuditLog, clampInt } from "@/lib/admin/adminOps";
import { adminError, NO_STORE, requireAdmin } from "@/lib/admin/routeGuard";

export const runtime = "edge";

// Read-only viewer for admin_audit_log. No POST/PUT/DELETE exist; the table itself is append-only by trigger.
export async function GET(req: Request) {
  const g = await requireAdmin(req);
  if ("response" in g) return g.response;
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
