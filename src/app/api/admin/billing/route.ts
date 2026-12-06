import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/admin/auth";
import { getBillingOverview, clampInt } from "@/lib/admin/adminOps";
import { logAdminAction } from "@/lib/admin/auditLog";
import { adminError, NO_STORE } from "@/lib/admin/routeGuard";
import { verifyAdminSession } from "@/lib/admin/auth";

export const runtime = "edge";

export async function GET(req: Request) {
  const auth = await verifyAdminSession(req);
  if (!auth.isAdmin || !auth.user) {
    return NextResponse.json({ error: "Forbidden: Admin access only." }, { status: 403 });
  }
  const days = clampInt(new URL(req.url).searchParams.get("days"), 30, 1, 365);
  try {
    const overview = await getBillingOverview(getSupabaseAdmin(), days);
    await logAdminAction({ adminUserId: auth.user.id, action: "pii_read", targetType: "billing_overview", metadata: { days }, request: req });
    return NextResponse.json({ ok: true, ...overview }, { headers: NO_STORE });
  } catch (err: any) {
    return adminError(req, err, "Failed to load billing overview");
  }
}
