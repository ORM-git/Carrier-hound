import { NextResponse } from "next/server";
import { verifyAdminSession, getSupabaseAdmin } from "@/lib/admin/auth";
import { getUserDetail, USER_ID_RE } from "@/lib/admin/userDetail";
import { logAdminAction } from "@/lib/admin/auditLog";
import { reportRequestErrorToSentry } from "@/lib/monitoring/sentryServerReporter";

export const runtime = "edge";

// Read-only: everything stored for one user. Admin session required; each read is written to the admin audit log.
export async function GET(req: Request) {
  const auth = await verifyAdminSession(req);
  if (!auth.isAdmin) {
    return NextResponse.json({ error: "Forbidden: Admin access only." }, { status: 403 });
  }
  const userId = new URL(req.url).searchParams.get("userId") || "";
  if (!USER_ID_RE.test(userId)) {
    return NextResponse.json({ error: "A valid userId (uuid) is required" }, { status: 400 });
  }
  try {
    const detail = await getUserDetail(userId, getSupabaseAdmin());
    if (auth.user) {
      await logAdminAction({
        adminUserId: auth.user.id,
        action: "pii_read",
        targetType: "user",
        targetId: userId,
        metadata: { view: "full_record", sections: Object.fromEntries(Object.entries(detail.sections).map(([k, s]) => [k, s.count])) },
        request: req,
      });
    }
    return NextResponse.json({ ok: true, ...detail }, { headers: { "Cache-Control": "private, no-store" } });
  } catch (err: any) {
    reportRequestErrorToSentry(req, err);
    return NextResponse.json({ error: err?.message || "Failed to retrieve user record" }, { status: 500 });
  }
}
