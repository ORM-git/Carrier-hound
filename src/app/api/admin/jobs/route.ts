import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/admin/auth";
import { searchJobs, clampInt } from "@/lib/admin/adminOps";
import { adminError, NO_STORE, requireAdmin } from "@/lib/admin/routeGuard";

export const runtime = "edge";

// Read-only job lookup for moderation review. Hide/unhide comes in a later, separate change.
export async function GET(req: Request) {
  const g = await requireAdmin(req);
  if ("response" in g) return g.response;
  const sp = new URL(req.url).searchParams;
  const active = sp.get("active");
  try {
    const out = await searchJobs(getSupabaseAdmin(), { q: sp.get("q"), active: active === "true" || active === "false" ? active : null, limit: clampInt(sp.get("limit"), 50, 1, 100) });
    return NextResponse.json({ ok: true, ...out }, { headers: NO_STORE });
  } catch (err: any) {
    return adminError(req, err, "Failed to load jobs");
  }
}
