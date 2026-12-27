import { NextResponse } from "next/server";
import { verifyAdminSession } from "@/lib/admin/auth";
import { secondFactorReadiness } from "@/lib/admin/mfa";
import { NO_STORE } from "@/lib/admin/routeGuard";

export const runtime = "edge";

/**
 * GET /api/admin/me
 *
 * The client-side admin shell asks this for its verdict instead of importing the allow-list, so the admin
 * address never ships in a browser bundle. Same check as every other admin route: an unauthenticated or
 * non-admin caller gets 403 and learns nothing about the list.
 *
 * The 200 body carries the caller's own address only. That is not the allow-list, and a shared cache never
 * sees it (NO_STORE).
 */
export async function GET(req: Request) {
  const auth = await verifyAdminSession(req);
  if (!auth.isAdmin) {
    return NextResponse.json({ error: "Forbidden: Admin access only." }, { status: 403 });
  }
  // The second factor's own state travels with the verdict: when the flag is on but the recovery path is
  // not provisioned the factor is NOT enforced (see secondFactorReadiness), and the panel has to be able to
  // say that out loud instead of showing a lock icon that means nothing.
  const mfa = secondFactorReadiness();
  return NextResponse.json(
    {
      isAdmin: true,
      email: auth.user?.email ?? null,
      mfa: { enforced: mfa.enforced, reason: mfa.reason, recoveryCodesConfigured: mfa.recoveryCodesConfigured, minRecoveryCodes: 3 },
    },
    { headers: NO_STORE }
  );
}
