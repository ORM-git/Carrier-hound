import { NextResponse } from "next/server";
import { getSupabaseAdmin, verifyAdminSession } from "@/lib/admin/auth";
import { NO_STORE, adminError } from "@/lib/admin/routeGuard";
import { readAssuranceLevel, secondFactorReadiness } from "@/lib/admin/mfa";
import { extractToken } from "@/lib/admin/auth";

export const runtime = "edge";

/**
 * GET /api/admin/mfa
 *
 * The caller's own second-factor state, for the /admin/security page. Admin-gated like every other admin
 * route, and it answers about the caller only - there is no user id in the request, so it cannot be turned
 * into a way to inspect anyone else's factors.
 *
 * It reports facts the page would otherwise have to guess: the factors Supabase holds for this account and
 * whether each is verified, the assurance level of the token that made this request, and whether the
 * enforcement flag can actually enforce (see secondFactorReadiness). "Armed" is never asserted by the page;
 * it reads it here after a verify.
 */
export async function GET(req: Request) {
  const auth = await verifyAdminSession(req);
  if (!auth.isAdmin || !auth.user) {
    return NextResponse.json({ error: "Forbidden: Admin access only." }, { status: 403 });
  }

  try {
    const supabaseAdmin = getSupabaseAdmin();
    const { data, error } = await supabaseAdmin.auth.admin.mfa.listFactors({ userId: auth.user.id });
    if (error) return adminError(req, error, "could not list second factors");

    const factors = (data?.factors || [])
      .filter((f: any) => f?.factor_type === "totp")
      .map((f: any) => ({
        id: f.id,
        status: f.status,
        friendlyName: f.friendly_name ?? null,
        createdAt: f.created_at ?? null,
      }));
    const readiness = secondFactorReadiness();
    return NextResponse.json(
      {
        factors,
        verifiedFactors: factors.filter((f) => f.status === "verified").length,
        assuranceLevel: readAssuranceLevel(extractToken(req)),
        readiness,
      },
      { headers: NO_STORE }
    );
  } catch (err) {
    return adminError(req, err, "could not read second-factor state");
  }
}
