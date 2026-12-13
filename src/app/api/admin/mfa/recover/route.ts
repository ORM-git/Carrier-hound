import { NextResponse } from "next/server";
import { getSupabaseAdmin, verifyAdminSession } from "@/lib/admin/auth";
import { NO_STORE } from "@/lib/admin/routeGuard";
import { RECOVERY_HEADER, configuredRecoveryHashes, redeemRecoveryCode, secondFactorReadiness } from "@/lib/admin/mfa";

export const runtime = "edge";

/**
 * POST /api/admin/mfa/recover
 *
 * The lost-device path, and deliberately NOT a way to get one request admitted. Redeeming a code here
 * removes every second factor this admin has, so the only thing that can restore access afterwards is a
 * fresh enrolment that is verified from the new device. If this route merely admitted a request, every use
 * of a recovery code would be a permanent downgrade of the factor.
 *
 * Two refusals before anything is deleted:
 *  - when the flag is on but the recovery path is not provisioned, there is nothing to recover from and
 *    deleting a working factor would be an unrelated change;
 *  - when fewer than two codes are configured, a redemption would leave the account one lost phone away
 *    from a state with no way back at all.
 *
 * Supabase logs a user out of all sessions when a verified factor is deleted. That is expected here: the
 * sequence is redeem -> sign in with Google -> enrol -> verify.
 */
export async function POST(req: Request) {
  const auth = await verifyAdminSession(req);
  if (!auth.isAdmin || !auth.user) {
    return NextResponse.json({ error: "Forbidden: Admin access only." }, { status: 403 });
  }

  const readiness = secondFactorReadiness();
  if (readiness.reason === "not_enough_codes" || readiness.reason === "codes_expired") {
    return NextResponse.json(
      {
        // The error-shape contract allows only { error } (plus a literal ok: false), so the reason travels in the
        // message rather than as an extra key: the page shows this text and needs nothing else.
        error: `Second factor is not enforced (${readiness.reason}), so there is nothing to recover. Fix the recovery configuration first.`,
      },
      { status: 409, headers: NO_STORE }
    );
  }
  if (configuredRecoveryHashes().length < 2) {
    return NextResponse.json(
      { error: "At least two recovery codes must be configured before a factor can be reset; otherwise this redemption would be the last way back." },
      { status: 409, headers: NO_STORE }
    );
  }

  const code = req.headers.get(RECOVERY_HEADER);
  const redeemed = await redeemRecoveryCode(code);
  if (!redeemed.ok) {
    // The reason is safe to return: it says whether the code was wrong, spent, expired or the store is down,
    // and the caller is already a verified admin.
    return NextResponse.json({ error: `Recovery code refused: ${redeemed.reason}` }, { status: 403, headers: NO_STORE });
  }

  try {
    const supabaseAdmin = getSupabaseAdmin();
    const list = await supabaseAdmin.auth.admin.mfa.listFactors({ userId: auth.user.id });
    if (list.error) {
      return NextResponse.json({ error: "Code accepted but the factor list could not be read." }, { status: 502, headers: NO_STORE });
    }
    const factors = (list.data?.factors || []).filter((f: any) => f?.factor_type === "totp");
    let removed = 0;
    for (const f of factors) {
      const del = await supabaseAdmin.auth.admin.mfa.deleteFactor({ id: f.id, userId: auth.user.id });
      if (!del.error) removed++;
    }
    return NextResponse.json(
      {
        redeemed: true,
        factorsRemoved: removed,
        next: "Enrol a new authenticator and verify it from the new device before using the panel again.",
      },
      { headers: NO_STORE }
    );
  } catch (err: any) {
    return NextResponse.json(
      { error: err?.message || "Code accepted but the factors could not be cleared." },
      { status: 500, headers: NO_STORE }
    );
  }
}
