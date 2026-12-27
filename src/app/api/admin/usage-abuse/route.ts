import { NextResponse } from "next/server";
import { getSupabaseAdmin, verifyAdminSession } from "@/lib/admin/auth";
import { adminError } from "@/lib/admin/routeGuard";
import { clampHours, getUsageAbuse } from "@/lib/admin/usageAbuse";

export const runtime = "edge";

const NO_STORE = { "Cache-Control": "private, no-store" };

// Read-only. No raw IPs or emails are returned.
export async function GET(req: Request) {
  const auth = await verifyAdminSession(req);
  if (!auth.isAdmin || !auth.user) {
    return NextResponse.json({ error: "Forbidden: Admin access only." }, { status: 403 });
  }
  try {
    const out = await getUsageAbuse(getSupabaseAdmin(), clampHours(new URL(req.url).searchParams.get("hours")));
    return NextResponse.json({ ok: true, ...out }, { headers: NO_STORE });
  } catch (err: any) {
    return adminError(req, err, "Failed to load usage and abuse data");
  }
}
