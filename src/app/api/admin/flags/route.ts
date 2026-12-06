import { NextResponse } from "next/server";
import { FLAGS, isFlagEnabled } from "@/lib/flags/flags";
import { adminError, NO_STORE, requireAdmin } from "@/lib/admin/routeGuard";

export const runtime = "edge";

// Read-only. Shows each registered flag, whether this deployment has it on, and where it is read. Values come from the host environment.
export async function GET(req: Request) {
  const g = await requireAdmin(req);
  if ("response" in g) return g.response;
  try {
    const flags = FLAGS.map((f) => ({
      flag: f.envVar,
      enabled: isFlagEnabled(f.envVar),
      scope: f.scope,
      rule: f.rule,
      description: f.description,
    }));
    return NextResponse.json({ ok: true, source: "environment", flags }, { headers: NO_STORE });
  } catch (err: any) {
    return adminError(req, err, "Failed to load flags");
  }
}
