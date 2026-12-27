import { NextResponse } from "next/server";
import { FLAGS, isFlagEnabled } from "@/lib/flags/flags";
import { adminError, NO_STORE } from "@/lib/admin/routeGuard";
import { getSupabaseAdmin, verifyAdminSession } from "@/lib/admin/auth";
import { logAdminAction } from "@/lib/admin/auditLog";
import {
  RUNTIME_FLAGS,
  _resetFlagOverridesCache,
  invalidateFlagOverridesShared,
  cleanReason,
  getRuntimeFlag,
  isRuntimeFlag,
  resolveFlag,
  validateOverride,
} from "@/lib/flags/flagOverrides";

export const runtime = "edge";

// Read: every registered flag with its environment state, plus the admin-editable switches and any override rows.
export async function GET(req: Request) {
  const auth = await verifyAdminSession(req);
  if (!auth.isAdmin || !auth.user) {
    return NextResponse.json({ error: "Forbidden: Admin access only." }, { status: 403 });
  }
  try {
    let tableReady = false;
    const overrides: { flag: string; enabled: boolean; reason: string | null; updated_by: string | null; updated_at: string | null }[] = [];
    try {
      const res: any = await getSupabaseAdmin().from("admin_flag_overrides").select("flag,enabled,reason,updated_by,updated_at");
      tableReady = !res?.error;
      if (tableReady && Array.isArray(res.data)) overrides.push(...res.data);
    } catch {
      tableReady = false;
    }
    const overrideMap = new Map(overrides.map((o) => [o.flag, o.enabled === true]));
    const flags = FLAGS.map((f) => ({
      flag: f.envVar,
      enabled: isFlagEnabled(f.envVar),
      effective: resolveFlag(f.envVar, isFlagEnabled(f.envVar), overrideMap),
      runtime: isRuntimeFlag(f.envVar),
      scope: f.scope,
      rule: f.rule,
      description: f.description,
    }));
    return NextResponse.json(
      { ok: true, source: "environment", tableReady, editable: RUNTIME_FLAGS, overrides, flags },
      { headers: NO_STORE },
    );
  } catch (err: any) {
    return adminError(req, err, "Failed to load flags");
  }
}

// Body: { flag, value: true|false, reason? } to set an override, or { flag, value: null } to clear it (back to the
// environment value). Only the switches on the code allowlist can be changed. Audit-first and fail-closed: if the
// audit row cannot be written, nothing changes. Turning a kill switch ON requires a reason.
export async function PUT(req: Request) {
  const auth = await verifyAdminSession(req);
  if (!auth.isAdmin || !auth.user) {
    return NextResponse.json({ error: "Forbidden: Admin access only." }, { status: 403 });
  }
  try {
    const body = await req.json().catch(() => ({}));
    const flag = typeof body?.flag === "string" ? body.flag : "";
    if (!isRuntimeFlag(flag)) {
      return NextResponse.json({ error: "This flag is not editable at runtime" }, { status: 400, headers: NO_STORE });
    }
    const clear = body?.value === null;
    const value = clear ? null : validateOverride(flag, body?.value);
    if (!clear && value === undefined) {
      return NextResponse.json({ error: "value must be true or false" }, { status: 400, headers: NO_STORE });
    }
    const def = getRuntimeFlag(flag);
    const envOn = isFlagEnabled(flag);
    if (!clear && value === false && envOn) {
      return NextResponse.json(
        { error: "The environment sets this switch on, and a row cannot cancel it. Clear the environment value first." },
        { status: 409, headers: NO_STORE },
      );
    }
    const reason = cleanReason(body?.reason);
    if (!clear && value === true && def?.kind === "kill" && !reason) {
      return NextResponse.json({ error: "A reason (up to 300 characters) is required to switch a platform switch on" }, { status: 400, headers: NO_STORE });
    }
    const audited = await logAdminAction({
      adminUserId: auth.user.id,
      action: clear ? "flag_override.clear" : "flag_override.set",
      targetType: "flag",
      targetId: flag,
      metadata: { flag, value, reason: reason ?? null },
      request: req,
    });
    if (!audited) return NextResponse.json({ error: "Audit log unavailable; change refused" }, { status: 503, headers: NO_STORE });
    const db = getSupabaseAdmin();
    const res: any = clear
      ? await db.from("admin_flag_overrides").delete().eq("flag", flag)
      : await db.from("admin_flag_overrides").upsert(
          { flag, enabled: value, reason: reason ?? null, updated_by: auth.user.id, updated_at: new Date().toISOString() },
          { onConflict: "flag" },
        );
    if (res?.error) return NextResponse.json({ error: "Could not save (is the admin_flag_overrides table applied?)" }, { status: 503, headers: NO_STORE });
    _resetFlagOverridesCache();
    // The shared copy lives up to 300s now, so the write must delete it: otherwise every COLD instance would keep
    // serving the previous value for five minutes. Reported in the answer rather than assumed, because a failed
    // delete is the unsafe direction for a pause (it would stay unpaused until the TTL ran out).
    const invalidation = await invalidateFlagOverridesShared();
    return NextResponse.json(
      {
        ok: true,
        flag,
        value,
        invalidation: invalidation.ok ? "ok" : "failed",
        note: !invalidation.ok
          ? "Saved, but the shared cache could not be invalidated: a cold instance may keep the previous value for up to 5 minutes. Retry the change, or clear the override again."
          : value === true && envOn
            ? "The environment already sets this switch on, so the row changes nothing until the environment value is cleared."
            : "Takes effect within 30 seconds on each server instance; the shared copy was invalidated now.",
      },
      { headers: NO_STORE },
    );
  } catch (err: any) {
    return adminError(req, err, "Failed to save flag override");
  }
}
