import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/admin/auth";
import { getScraperHealth } from "@/lib/admin/adminOps";
import { adminError, NO_STORE } from "@/lib/admin/routeGuard";
import { verifyAdminSession } from "@/lib/admin/auth";

export const runtime = "edge";

export async function GET(req: Request) {
  const auth = await verifyAdminSession(req);
  if (!auth.isAdmin || !auth.user) {
    return NextResponse.json({ error: "Forbidden: Admin access only." }, { status: 403 });
  }
  try {
    return NextResponse.json({ ok: true, ...(await getScraperHealth(getSupabaseAdmin())) }, { headers: NO_STORE });
  } catch (err: any) {
    return adminError(req, err, "Failed to load scraper health");
  }
}
