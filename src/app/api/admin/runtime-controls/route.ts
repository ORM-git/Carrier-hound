import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/admin/auth";
import { logAdminAction } from "@/lib/admin/auditLog";
import { adminError, NO_STORE } from "@/lib/admin/routeGuard";
import { verifyAdminSession } from "@/lib/admin/auth";
import { RUNTIME_CONTROL_KEYS, validateControl, _resetRuntimeControlsCache } from "@/lib/admin/runtimeControls";
import { getAiGlobalDailyTokenCap, getAiGlobalMaxConcurrency, isAiGlobalDisabled } from "@/lib/ai/serviceHandler";

export const runtime = "edge";

function envValues() {
  return { ai_disabled: isAiGlobalDisabled(), ai_daily_token_cap: getAiGlobalDailyTokenCap(), ai_max_concurrency: getAiGlobalMaxConcurrency() };
}

export async function GET(req: Request) {
  const auth = await verifyAdminSession(req);
  if (!auth.isAdmin || !auth.user) {
    return NextResponse.json({ error: "Forbidden: Admin access only." }, { status: 403 });
  }
  try {
    const { data, error } = await getSupabaseAdmin().from("admin_runtime_controls").select("key,value,updated_by,updated_at");
    const tableReady = !error;
    return NextResponse.json({ ok: true, tableReady, keys: RUNTIME_CONTROL_KEYS, env: envValues(), overrides: tableReady ? data ?? [] : [] }, { headers: NO_STORE });
  } catch (err: any) {
    return adminError(req, err, "Failed to load runtime controls");
  }
}

// Body: { key, value } to set, or { key, value: null } to clear the override (back to the environment value).
// Audit-first and fail-closed: if the audit row cannot be written, nothing changes.
export async function PUT(req: Request) {
  const auth = await verifyAdminSession(req);
  if (!auth.isAdmin || !auth.user) {
    return NextResponse.json({ error: "Forbidden: Admin access only." }, { status: 403 });
  }
  try {
    const body = await req.json().catch(() => ({}));
    const key = typeof body?.key === "string" ? body.key : "";
    if (!(RUNTIME_CONTROL_KEYS as readonly string[]).includes(key)) return NextResponse.json({ error: "Unknown control key" }, { status: 400, headers: NO_STORE });
    const clear = body?.value === null;
    const value = clear ? null : validateControl(key, body?.value);
    if (!clear && value === undefined) return NextResponse.json({ error: "Invalid value for this control" }, { status: 400, headers: NO_STORE });
    const audited = await logAdminAction({ adminUserId: auth.user.id, action: clear ? "runtime_control.clear" : "runtime_control.set", targetType: "runtime_control", targetId: key, metadata: { value }, request: req });
    if (!audited) return NextResponse.json({ error: "Audit log unavailable; change refused" }, { status: 503, headers: NO_STORE });
    const db = getSupabaseAdmin();
    const res = clear
      ? await db.from("admin_runtime_controls").delete().eq("key", key)
      : await db.from("admin_runtime_controls").upsert({ key, value, updated_by: auth.user.id, updated_at: new Date().toISOString() }, { onConflict: "key" });
    if (res?.error) return NextResponse.json({ error: "Could not save (is the admin_runtime_controls table applied?)" }, { status: 503, headers: NO_STORE });
    _resetRuntimeControlsCache();
    return NextResponse.json({ ok: true, key, value, note: "Takes effect within 30 seconds on each server instance." }, { headers: NO_STORE });
  } catch (err: any) {
    return adminError(req, err, "Failed to save runtime control");
  }
}
