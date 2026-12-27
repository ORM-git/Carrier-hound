import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/admin/auth";
import { getAiUsage, clampInt } from "@/lib/admin/adminOps";
import { getAiGlobalDailyTokenCap, getAiGlobalMaxConcurrency, isAiGlobalDisabled } from "@/lib/ai/serviceHandler";
import { adminError, NO_STORE } from "@/lib/admin/routeGuard";
import { verifyAdminSession } from "@/lib/admin/auth";

export const runtime = "edge";

export async function GET(req: Request) {
  const auth = await verifyAdminSession(req);
  if (!auth.isAdmin || !auth.user) {
    return NextResponse.json({ error: "Forbidden: Admin access only." }, { status: 403 });
  }
  const days = clampInt(new URL(req.url).searchParams.get("days"), 7, 1, 90);
  try {
    const usage = await getAiUsage(getSupabaseAdmin(), days);
    const limits = { dailyTokenCap: getAiGlobalDailyTokenCap(), maxConcurrency: getAiGlobalMaxConcurrency(), globallyDisabled: isAiGlobalDisabled(), source: "environment" };
    return NextResponse.json({ ok: true, limits, ...usage }, { headers: NO_STORE });
  } catch (err: any) {
    return adminError(req, err, "Failed to load AI usage");
  }
}
