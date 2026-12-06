import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/admin/auth";
import { getBillingOverview, clampInt } from "@/lib/admin/adminOps";
import { logAdminAction } from "@/lib/admin/auditLog";
import { adminError, NO_STORE, requireAdmin } from "@/lib/admin/routeGuard";

export const runtime = "edge";

export async function GET(req: Request) {
  const g = await requireAdmin(req);
  if ("response" in g) return g.response;
  const days = clampInt(new URL(req.url).searchParams.get("days"), 30, 1, 365);
  try {
    const overview = await getBillingOverview(getSupabaseAdmin(), days);
    await logAdminAction({ adminUserId: g.user.id, action: "pii_read", targetType: "billing_overview", metadata: { days }, request: req });
    return NextResponse.json({ ok: true, ...overview }, { headers: NO_STORE });
  } catch (err: any) {
    return adminError(req, err, "Failed to load billing overview");
  }
}
