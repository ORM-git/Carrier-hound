import { NextResponse } from "next/server";
import { extractToken } from "@/lib/admin/auth";
import { getClientIpFromRequest, checkRateLimit, getSupabaseAdminClient } from "@/lib/ai/serviceHandler";
import { checkSharedRateLimit, TRACK_RATE_LIMIT, trackRateLimitStore } from "@/lib/api/sharedRateLimit";
import { isInternalEmail } from "@/lib/analytics/internalUsers.server";
import { reportRequestErrorToSentry } from "@/lib/monitoring/sentryServerReporter";

export const runtime = "edge";

/**
 * "Is the signed-in session one of ours?", for the PostHog internal-traffic marker.
 *
 * The browser decides this for our own domain and for the one address it carries a digest for. The rest of the
 * list lives only here, server-side, because the client bundle is public. The answer is a boolean about the
 * caller's own session and nothing else: no address is returned, an anonymous or invalid session is simply not
 * internal, and every failure is "not internal" rather than an error the page has to handle.
 */
function answer(internal: boolean) {
  return NextResponse.json({ internal }, { headers: { "Cache-Control": "no-store" } });
}

export async function GET(req: Request) {
  try {
    // Anonymous callers reach the same cheap answer as everyone else, so the endpoint is rate-limited like the other
    // analytics routes: without it, anyone could make this call Supabase Auth on every request.
    const clientIp = getClientIpFromRequest(req);
    const limit = await checkSharedRateLimit(
      `internal-user:ip:${clientIp}`,
      TRACK_RATE_LIMIT.maxRequests,
      TRACK_RATE_LIMIT.windowSeconds,
      () => checkRateLimit(clientIp, trackRateLimitStore, TRACK_RATE_LIMIT.maxRequests, TRACK_RATE_LIMIT.windowSeconds * 1000),
    );
    if (!limit.allowed) {
      return new NextResponse(null, { status: 429, headers: { "Retry-After": String(limit.retryAfter) } });
    }

    const token = extractToken(req);
    if (!token) return answer(false);

    const admin = getSupabaseAdminClient(undefined, true);
    if (!admin?.auth?.getUser) return answer(false);
    const { data: { user }, error } = await admin.auth.getUser(token);
    if (error || !user?.email) return answer(false);

    return answer(await isInternalEmail(user.email));
  } catch (err) {
    reportRequestErrorToSentry(req, err);
    return answer(false);
  }
}
