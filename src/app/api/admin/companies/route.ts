import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/admin/auth";
import { listCompanies, clampInt } from "@/lib/admin/adminOps";
import { adminError, NO_STORE } from "@/lib/admin/routeGuard";
import { verifyAdminSession } from "@/lib/admin/auth";

export const runtime = "edge";

// Read-only company and source list. The enabled flag here is NOT what stops scraping (sources come from the ingest config), so there is no toggle.
export async function GET(req: Request) {
  const auth = await verifyAdminSession(req);
  if (!auth.isAdmin || !auth.user) {
    return NextResponse.json({ error: "Forbidden: Admin access only." }, { status: 403 });
  }
  const sp = new URL(req.url).searchParams;
  const enabled = sp.get("enabled");
  try {
    const out = await listCompanies(getSupabaseAdmin(), { q: sp.get("q"), enabled: enabled === "true" || enabled === "false" ? enabled : null, limit: clampInt(sp.get("limit"), 50, 1, 100) });
    return NextResponse.json({ ok: true, ...out }, { headers: NO_STORE });
  } catch (err: any) {
    return adminError(req, err, "Failed to load companies");
  }
}
