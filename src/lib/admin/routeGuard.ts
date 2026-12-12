import { NextResponse } from "next/server";
import { verifyAdminSession } from "@/lib/admin/auth";
import { reportRequestErrorToSentry } from "@/lib/monitoring/sentryServerReporter";

/** Returns the admin user, or a ready 403 response. Every admin API starts with this. */
export async function requireAdmin(req: Request) {
  const auth = await verifyAdminSession(req);
  if (!auth.isAdmin || !auth.user) {
    return { response: NextResponse.json({ error: "Forbidden: Admin access only." }, { status: 403 }) } as const;
  }
  return { user: auth.user } as const;
}

export function adminError(req: Request, err: any, fallback: string) {
  reportRequestErrorToSentry(req, err);
  return NextResponse.json({ error: err?.message || fallback }, { status: 500 });
}

export const NO_STORE = { "Cache-Control": "private, no-store" } as const;
