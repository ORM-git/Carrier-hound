import { NextResponse } from "next/server";
import { DEGRADED_NO_SERVICE_KEY, serviceKeyPresent } from "@/lib/jobs/serviceKeyGuard";

export const runtime = "edge";

const NO_CACHE_HEADERS = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store, no-cache, must-revalidate",
};

export async function GET(_req?: Request, ctx?: { env?: Record<string, any> }) {
  // A missing service key is a degraded deployment, not an outage: every paid-only column is masked for every
  // reader, including Pro. Answer 200 so a monitor sees the state instead of treating the site as down.
  const degraded = !serviceKeyPresent(ctx?.env);
  const body = degraded
    ? { status: "degraded", reason: DEGRADED_NO_SERVICE_KEY, detail: "paid-only fields are masked for every reader, including Pro; guest location filters cannot match" }
    : { status: "ok" };
  return new NextResponse(JSON.stringify(body), {
    status: 200,
    headers: NO_CACHE_HEADERS,
  });
}

export async function HEAD() {
  return new NextResponse(null, {
    status: 200,
    headers: NO_CACHE_HEADERS,
  });
}
