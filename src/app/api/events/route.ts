import { NextResponse } from "next/server";
import { checkSharedRateLimit, TRACK_RATE_LIMIT, trackRateLimitStore } from "@/lib/api/sharedRateLimit";
import { getClientIpFromRequest, checkRateLimit, getSupabaseAdminClient } from "@/lib/ai/serviceHandler";
import { extractToken } from "@/lib/admin/auth";
import { cleanBatch, insertUserEvents, MAX_EVENTS_BODY_BYTES } from "@/lib/analytics/userEventsServer";
import { reportRequestErrorToSentry } from "@/lib/monitoring/sentryErrorReporter";
import { createLogger } from "@/lib/observability/logger";

export const runtime = "edge";
const log = createLogger({ context: { module: "api/events" } });

// Per-user behaviour events (impressions, logins, filters/searches, job clicks). Signed-in users only: the user id comes
// from the Bearer token / session cookie, never the body. Anonymous requests store nothing. Fail-open and silent, like /api/track.
// The consent check happens in the browser (readCookieConsent) before anything is sent.
export async function POST(req: Request) {
  try {
    const cl = parseInt(req.headers.get("content-length") || "0", 10);
    if (cl > MAX_EVENTS_BODY_BYTES) return new NextResponse(null, { status: 204 });

    const clientIp = getClientIpFromRequest(req);
    const limit = await checkSharedRateLimit(`events:ip:${clientIp}`, TRACK_RATE_LIMIT.maxRequests, TRACK_RATE_LIMIT.windowSeconds,
      () => checkRateLimit(clientIp, trackRateLimitStore, TRACK_RATE_LIMIT.maxRequests, TRACK_RATE_LIMIT.windowSeconds * 1000));
    if (!limit.allowed) return new NextResponse(null, { status: 429, headers: { "Retry-After": String(limit.retryAfter) } });

    const raw = await req.text().catch(() => "");
    if (!raw || new TextEncoder().encode(raw).length > MAX_EVENTS_BODY_BYTES) return new NextResponse(null, { status: 204 });
    let body: unknown = null;
    try { body = JSON.parse(raw); } catch { return new NextResponse(null, { status: 204 }); }

    const token = extractToken(req);
    if (!token) return new NextResponse(null, { status: 204 });
    const admin = getSupabaseAdminClient(undefined, true);
    if (!admin?.auth?.getUser) return new NextResponse(null, { status: 204 });
    const { data: { user }, error: authError } = await admin.auth.getUser(token);
    if (authError || !user?.id) return new NextResponse(null, { status: 204 });

    const events = cleanBatch(body);
    if (events.length === 0) return new NextResponse(null, { status: 204 });
    const error = await insertUserEvents(admin, user.id, events);
    // PGRST205 / 42P01: the user_events table is missing (migration not applied). Never hide it: log an
    // error and answer 503 so monitoring and the network log show it. The browser sender is fire-and-forget.
    if (error && (error.code === "PGRST205" || error.code === "42P01")) {
      log.error("user_events table is missing; events are being dropped", { code: error.code, error: error.message });
      return NextResponse.json({ ok: false, error: "user_events_table_missing", stored: 0 }, { status: 503 });
    }
    if (error) log.warn("user_events insert error", { error: error.message });
    return NextResponse.json({ ok: true, stored: error ? 0 : events.length });
  } catch (err) {
    reportRequestErrorToSentry(req, err);
    return NextResponse.json({ ok: true, fallback: true });
  }
}
