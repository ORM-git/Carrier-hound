import { NextResponse } from "next/server";
import { verifyAdminSession } from "@/lib/admin/auth";
import { listSecretStates } from "@/lib/api/envCheck";

export const runtime = "edge";

const NO_STORE = { "Cache-Control": "private, no-store" } as const;

// Read: the names of the required secrets that are empty or absent. Never a value, a prefix, a length or a hash.
//
// The gate is verifyAdminSession directly, like every other route under /api/admin, rather than the requireAdmin
// helper: scripts/test-admin-mfa-posture.ts holds each admin route file to calling verifyAdminSession by name, so a
// route that reached the same gate through the helper would fail that cell while bypassing nothing.
export async function GET(req: Request) {
  const auth = await verifyAdminSession(req);
  if (!auth.isAdmin) {
    return NextResponse.json({ error: "Forbidden: Admin access only." }, { status: 403 });
  }
  return NextResponse.json(listSecretStates(), { headers: NO_STORE });
}
