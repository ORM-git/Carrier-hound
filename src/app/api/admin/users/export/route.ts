import { NextResponse } from "next/server";
import { getSupabaseAdmin } from "@/lib/admin/auth";
import { getUserDetail, USER_ID_RE } from "@/lib/admin/userDetail";
import { logAdminAction } from "@/lib/admin/auditLog";
import { adminError } from "@/lib/admin/routeGuard";
import { verifyAdminSession } from "@/lib/admin/auth";

export const runtime = "edge";

// Privacy export of one user's stored record as a JSON download (same redaction rules as the detail view). Audited.
export async function GET(req: Request) {
  const auth = await verifyAdminSession(req);
  if (!auth.isAdmin || !auth.user) {
    return NextResponse.json({ error: "Forbidden: Admin access only." }, { status: 403 });
  }
  const userId = new URL(req.url).searchParams.get("userId") || "";
  if (!USER_ID_RE.test(userId)) return NextResponse.json({ error: "A valid userId (uuid) is required" }, { status: 400 });
  try {
    const detail = await getUserDetail(userId, getSupabaseAdmin());
    await logAdminAction({ adminUserId: auth.user.id, action: "user.export", targetType: "user", targetId: userId, request: req });
    return new NextResponse(JSON.stringify({ exportedAt: new Date().toISOString(), ...detail }, null, 2), {
      headers: {
        "Content-Type": "application/json; charset=utf-8",
        "Content-Disposition": `attachment; filename="user-${userId}.json"`,
        "Cache-Control": "private, no-store",
      },
    });
  } catch (err: any) {
    return adminError(req, err, "Export failed");
  }
}
