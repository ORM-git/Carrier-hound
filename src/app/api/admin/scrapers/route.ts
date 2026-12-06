import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/admin/auth";
import { getScraperHealth } from "@/lib/admin/adminOps";
import { adminError, NO_STORE, requireAdmin } from "@/lib/admin/routeGuard";

export const runtime = "edge";

export async function GET(req: Request) {
  const g = await requireAdmin(req);
  if ("response" in g) return g.response;
  try {
    return NextResponse.json({ ok: true, ...(await getScraperHealth(getSupabaseAdmin())) }, { headers: NO_STORE });
  } catch (err: any) {
    return adminError(req, err, "Failed to load scraper health");
  }
}
