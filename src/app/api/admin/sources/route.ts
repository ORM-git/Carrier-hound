import { NextResponse } from "next/server";
import { getSupabaseAdmin, verifyAdminSession } from "@/lib/admin/auth";
import { logAdminAction } from "@/lib/admin/auditLog";
import { adminError } from "@/lib/admin/routeGuard";
import { cleanReason, summarizeSources, validateAtsType } from "@/lib/admin/sourceControls";

export const runtime = "edge";

const NO_STORE = { "Cache-Control": "private, no-store" } as const;
const BOARD_LIMIT = 20000;

// Read: one row per source (ATS) type with board counts, failures, last success and pause state.
export async function GET(req: Request) {
  const auth = await verifyAdminSession(req);
  if (!auth.isAdmin || !auth.user) {
    return NextResponse.json({ error: "Forbidden: Admin access only." }, { status: 403 });
  }
  try {
    const db = getSupabaseAdmin();
    const boards: any = await db
      .from("company_boards")
      .select("ats_type, enabled, failure_count, last_success_at, last_job_count")
      .limit(BOARD_LIMIT);
    if (boards.error) return NextResponse.json({ error: "Could not read company_boards" }, { status: 503, headers: NO_STORE });
    const controls: any = await db.from("source_controls").select("ats_type, paused, reason, updated_by, updated_at");
    const tableReady = !controls.error;
    const rows = (boards.data ?? []) as any[];
    return NextResponse.json(
      { ok: true, tableReady, truncated: rows.length >= BOARD_LIMIT, sources: summarizeSources(rows, tableReady ? controls.data ?? [] : []) },
      { headers: NO_STORE },
    );
  } catch (err: any) {
    return adminError(req, err, "Failed to load sources");
  }
}

// Body: { atsType, paused: boolean, reason }. A reason is required to pause. Audit-first and fail-closed:
// if the audit row cannot be written, nothing changes. Resuming deletes the row.
export async function PUT(req: Request) {
  const auth = await verifyAdminSession(req);
  if (!auth.isAdmin || !auth.user) {
    return NextResponse.json({ error: "Forbidden: Admin access only." }, { status: 403 });
  }
  try {
    const body = await req.json().catch(() => ({}));
    const atsType = validateAtsType(body?.atsType);
    if (!atsType) return NextResponse.json({ error: "Invalid source type" }, { status: 400, headers: NO_STORE });
    if (typeof body?.paused !== "boolean") return NextResponse.json({ error: "paused must be true or false" }, { status: 400, headers: NO_STORE });
    const pause = body.paused;
    const reason = cleanReason(body?.reason);
    if (pause && !reason) return NextResponse.json({ error: "A reason (up to 300 characters) is required to pause a source" }, { status: 400, headers: NO_STORE });
    const db = getSupabaseAdmin();
    // Only a type that ingest knows (has boards) or one already controlled can be changed.
    const known: any = await db.from("company_boards").select("ats_type", { head: true, count: "exact" }).eq("ats_type", atsType);
    const existing: any = await db.from("source_controls").select("ats_type").eq("ats_type", atsType).maybeSingle();
    if (known.error) return NextResponse.json({ error: "Could not verify the source type" }, { status: 503, headers: NO_STORE });
    if (!(known.count && known.count > 0) && !existing?.data) {
      return NextResponse.json({ error: "Unknown source type" }, { status: 404, headers: NO_STORE });
    }
    const audited = await logAdminAction({
      adminUserId: auth.user.id,
      action: pause ? "source.pause" : "source.resume",
      targetType: "source",
      targetId: atsType,
      metadata: { atsType, paused: pause, reason: reason ?? null },
      request: req,
    });
    if (!audited) return NextResponse.json({ error: "Audit log unavailable; change refused" }, { status: 503, headers: NO_STORE });
    const res: any = pause
      ? await db.from("source_controls").upsert({ ats_type: atsType, paused: true, reason, updated_by: auth.user.id, updated_at: new Date().toISOString() }, { onConflict: "ats_type" })
      : await db.from("source_controls").delete().eq("ats_type", atsType);
    if (res?.error) return NextResponse.json({ error: "Could not save (is the source_controls table applied?)" }, { status: 503, headers: NO_STORE });
    return NextResponse.json({ ok: true, atsType, paused: pause, note: "Takes effect at the start of the next ingest run. A run already in progress is not stopped." }, { headers: NO_STORE });
  } catch (err: any) {
    return adminError(req, err, "Failed to save source control");
  }
}
