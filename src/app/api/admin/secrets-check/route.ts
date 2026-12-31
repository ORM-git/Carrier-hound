import { NextResponse } from "next/server";
import { listSecretStates } from "@/lib/api/envCheck";
import { NO_STORE, requireAdmin } from "@/lib/admin/routeGuard";

export const runtime = "edge";

// Read: the names of the required secrets that are empty or absent. Never a value, a prefix, a length or a hash.
export async function GET(req: Request) {
  const gate = await requireAdmin(req);
  if (gate.response) return gate.response;
  return NextResponse.json(listSecretStates(), { headers: NO_STORE });
}
