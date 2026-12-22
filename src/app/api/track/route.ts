import { NextResponse } from "next/server";
import { recordPageView } from "@/lib/admin/analytics";
import {
  checkSharedRateLimit,
  TRACK_CLIENT_RATE_LIMIT,
  TRACK_IP_CEILING_RATE_LIMIT,
  TRACK_UNIDENTIFIED_RATE_LIMIT,
  trackRateLimitStore,
} from "@/lib/api/sharedRateLimit";
import { getClientIpFromRequest, checkRateLimit, getSupabaseAdminClient } from "@/lib/ai/serviceHandler";
import { extractToken } from "@/lib/admin/auth";

import { reportRequestErrorToSentry } from "@/lib/monitoring/sentryServerReporter";
import { withRouteSpan } from "@/lib/monitoring/tracing";

import { createLogger } from "@/lib/observability/logger";

const baseLog = createLogger({ context: { route: "/api/track" } });

export const runtime = "edge";

const MAX_TRACK_PAYLOAD_BYTES = 16384; // 16 KB size cap
/**
 * Owner, 11 Dec: a /jobs load used to POST once per web-vitals metric plus once for the page view - six requests, each
 * holding a browser connection for seconds, which starved the feed request behind them. The client now sends one
 * request per page load carrying every event; this caps how many it will process from one body.
 */
const MAX_TRACK_BATCH_EVENTS = 25;

const ALLOWED_METRIC_NAMES = new Set(["LCP", "INP", "CLS", "TTFB", "FCP"]);

// Funnel stages (signup -> onboard -> apply). Must stay identical to the
// CHECK constraint in supabase/migrations/20261106e_funnel_events.sql;
// scripts/test-funnel-events.ts asserts parity.
const ALLOWED_FUNNEL_EVENTS = new Set([
  "signup_started",
  "signup_completed",
  "onboarding_started",
  "onboarding_completed",
  "onboarding_resume_upload",
  "apply_started",
  "apply_completed",
]);

const MAX_FUNNEL_METADATA_BYTES = 2048;

async function sha256Hex16(input: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(input);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 16);
}

async function getSessionUserId(req: Request): Promise<string | null> {
  try {
    const token = extractToken(req);
    if (!token) return null;

    const mockAdmin = (globalThis as any).__mockSupabaseClient;
    if (mockAdmin?.auth?.getUser) {
      const { data, error } = await mockAdmin.auth.getUser(token);
      if (!error && data?.user?.id) {
        return data.user.id;
      }
      return null;
    }

    const supabaseAdmin = getSupabaseAdminClient(undefined, true);
    if (!supabaseAdmin?.auth?.getUser) return null;

    const { data: { user }, error } = await supabaseAdmin.auth.getUser(token);
    if (error || !user?.id) return null;
    return user.id;
  } catch {
    return null;
  }
}

const UNIDENTIFIED_CLIENT = "anonymous-client";

/**
 * Which bucket a track request belongs to (owner 10 Dec).
 *
 * The limit used to key on the client IP alone, so every page load behind one address shared five page loads a
 * minute. It now keys on the client: a hash of the session JWT when the request carries one (the Authorization
 * header, or the auth cookie that web-vitals beacons carry because sendBeacon cannot set headers), and the IP
 * only when it does not.
 *
 * The token is hashed, never verified. The key only has to separate clients, not authenticate them: a forged
 * token buys its own bucket, which the IP ceiling below bounds, and the rate-limit table never sees a raw user
 * id - web-vitals rows are deliberately stored with zero user identifiers. Verifying instead would cost one
 * Supabase auth round trip per request, and five more per page load than the route makes today.
 */
async function trackBucketKey(req: Request, clientIp: string): Promise<{ key: string; tokenKeyed: boolean }> {
  const token = extractToken(req);
  if (token) return { key: `track:client:${await sha256Hex16(token)}`, tokenKeyed: true };
  if (clientIp === UNIDENTIFIED_CLIENT) return { key: "track:unidentified", tokenKeyed: false };
  return { key: `track:ip:${clientIp}`, tokenKeyed: false };
}

function rateLimitedResponse(retryAfter: number): NextResponse {
  return NextResponse.json(
    {
      ok: false,
      error: "Rate limit exceeded. Please try again shortly.",
      retryAfter: retryAfter,
    },
    {
      status: 429,
      headers: {
        "Retry-After": String(retryAfter),
      },
    }
  );
}

let unidentifiedWarnedAt = 0;

/**
 * Decided before the body is read, so a bogus Bearer token never buys work. A token-keyed request also pays the
 * address ceiling, which is what keeps a rotated or forged token from minting unlimited buckets.
 */
async function checkTrackRateLimit(
  req: Request,
  clientIp: string,
  log: { warn: (msg: string, detail?: Record<string, unknown>) => void }
): Promise<NextResponse | null> {
  const { key, tokenKeyed } = await trackBucketKey(req, clientIp);
  const budget = key === "track:unidentified" ? TRACK_UNIDENTIFIED_RATE_LIMIT : TRACK_CLIENT_RATE_LIMIT;

  if (key === "track:unidentified" && Date.now() - unidentifiedWarnedAt > 5 * 60 * 1000) {
    unidentifiedWarnedAt = Date.now();
    log.warn("[TRACK-UNIDENTIFIED-CLIENT] /api/track request with no client IP header; using the shared unidentified bucket");
  }

  const primary = await checkSharedRateLimit(
    key,
    budget.maxRequests,
    budget.windowSeconds,
    () => checkRateLimit(key, trackRateLimitStore, budget.maxRequests, budget.windowSeconds * 1000)
  );
  if (!primary.allowed) return rateLimitedResponse(primary.retryAfter);

  if (!tokenKeyed) return null;

  const ceiling = await checkSharedRateLimit(
    `track:ip-ceiling:${clientIp}`,
    TRACK_IP_CEILING_RATE_LIMIT.maxRequests,
    TRACK_IP_CEILING_RATE_LIMIT.windowSeconds,
    () =>
      checkRateLimit(
        `track:ip-ceiling:${clientIp}`,
        trackRateLimitStore,
        TRACK_IP_CEILING_RATE_LIMIT.maxRequests,
        TRACK_IP_CEILING_RATE_LIMIT.windowSeconds * 1000
      )
  );
  if (!ceiling.allowed) return rateLimitedResponse(ceiling.retryAfter);

  return null;
}

/**
 * Fire-and-forget for analytics writes: on Cloudflare the response returns at once and the write finishes under
 * ctx.waitUntil. Without a request context (tests, local dev) the write is awaited, so behaviour there is unchanged.
 * A failed write is reported to Sentry like before and never reaches the client.
 */
async function deferWrite(req: Request, task: () => Promise<unknown>): Promise<void> {
  const run = Promise.resolve().then(task).catch((err) => reportRequestErrorToSentry(req, err));
  let waitUntil: ((p: Promise<unknown>) => void) | undefined;
  try {
    const mod = await import("@cloudflare/next-on-pages").catch(() => null);
    const ctx = mod?.getRequestContext();
    if (ctx?.ctx?.waitUntil) waitUntil = ctx.ctx.waitUntil.bind(ctx.ctx);
  } catch {}
  if (waitUntil) waitUntil(run);
  else await run;
}

/**
 * One body may carry several events: `{ events: [ ... ] }`. Each event goes through exactly the validation it had as a
 * lone body - the batch path re-enters this handler with a synthetic single-event request, so there is one
 * implementation of the rules, not two. The outer call has already paid the rate-limit check, so inner calls skip it.
 */
export async function POST(req: Request) {
  return handlePost(req, false);
}

async function handlePost(req: Request, inner: boolean) {
  return withRouteSpan("/api/track", req, async () => {
    const log = baseLog.child({ requestId: req?.headers.get("x-request-id") ?? "unknown" });
    try {
    // 1. Size cap check via Content-Length header (if present)
    const contentLength = req.headers.get("content-length");
    if (contentLength) {
      const cl = parseInt(contentLength, 10);
      if (!Number.isNaN(cl) && cl > MAX_TRACK_PAYLOAD_BYTES) {
        return new NextResponse(null, { status: 204 });
      }
    }

    const isLegacy =
      process.env.NODE_ENV === "test" &&
      process.env.__CAREERMONKE_LEGACY_RATE_LIMIT === "true";

    const clientIp = getClientIpFromRequest(req);

    // 2. Shared rate limiting, keyed on the client rather than the address (see trackBucketKey).
    // `!inner` is main's batched-page-load guard: a batch re-enters this handler once per event, and charging each
    // of those a unit would re-create the bug this change fixes.
    if (!isLegacy && !inner) {
      const limited = await checkTrackRateLimit(req, clientIp, log);
      if (limited) return limited;
    }

    // 3. Read body text and enforce body size cap
    const rawBody = await req.text().catch(() => "");
    if (!rawBody) {
      return new NextResponse(null, { status: 204 });
    }

    const byteLength = new TextEncoder().encode(rawBody).length;
    if (byteLength > MAX_TRACK_PAYLOAD_BYTES) {
      return new NextResponse(null, { status: 204 });
    }

    let body: any = null;
    try {
      body = JSON.parse(rawBody);
    } catch {
      return new NextResponse(null, { status: 204 });
    }

    if (!body || typeof body !== "object" || Array.isArray(body)) {
      return new NextResponse(null, { status: 204 });
    }

    // One rate-limit unit buys one body, not a tree of bodies. A nested envelope would re-enter this batch path and
    // give each level its own MAX_TRACK_BATCH_EVENTS, so { events: [ { events: [ ... ] } ] } could write a batch per
    // level for a single rate-limit unit. Only a flat envelope is a batch; a nested one falls through as a lone body
    // and fails validation on the missing path.
    const nestedEnvelope =
      Array.isArray(body.events) &&
      body.events.some((e: any) => e && typeof e === "object" && Array.isArray(e.events));

    // Batched page load: process each event with the same rules as a lone body, and answer once.
    if (!nestedEnvelope && Array.isArray(body.events)) {
      const events = body.events.slice(0, MAX_TRACK_BATCH_EVENTS);
      // content-length belongs to the batch, not to the single-event body rebuilt below.
      const headers = new Headers(req.headers);
      headers.delete("content-length");
      for (const event of events) {
        if (!event || typeof event !== "object" || Array.isArray(event)) continue;
        try {
          await handlePost(new Request(req.url, { method: "POST", headers, body: JSON.stringify(event) }), true);
        } catch {
          // One bad event must not drop the rest of the batch.
        }
      }
      return NextResponse.json({ ok: true, processed: events.length }, { status: 200 });
    }

    const { eventType } = body;

    // 4. Handle Core Web Vitals telemetry events
    if (eventType === "web-vitals") {
      const route = body.route || body.path || body.metric?.route || body.metric?.path;

      if (
        !route ||
        typeof route !== "string" ||
        !route.startsWith("/") ||
        route.length > 200 ||
        route.includes("?") ||
        route.includes("#")
      ) {
        return new NextResponse(null, { status: 204 });
      }

      const metric = body.metric;
      const name = metric?.name || body.name;

      if (!name || typeof name !== "string" || !ALLOWED_METRIC_NAMES.has(name)) {
        return new NextResponse(null, { status: 204 });
      }

      const value = metric?.value !== undefined ? metric.value : body.value;
      if (typeof value !== "number" || !Number.isFinite(value) || value < 0) {
        return new NextResponse(null, { status: 204 });
      }

      const rating = metric?.rating !== undefined ? metric.rating : body.rating;
      if (rating !== undefined && rating !== null) {
        if (typeof rating !== "string" || rating.length > 50) {
          return new NextResponse(null, { status: 204 });
        }
      }

      const navigationType =
        metric?.navigationType !== undefined
          ? metric.navigationType
          : body.navigationType !== undefined
          ? body.navigationType
          : metric?.navigation_type !== undefined
          ? metric.navigation_type
          : body.navigation_type;

      if (navigationType !== undefined && navigationType !== null) {
        if (typeof navigationType !== "string" || navigationType.length > 50) {
          return new NextResponse(null, { status: 204 });
        }
      }

      // Insert into web_vitals table via service role (strictly zero user identifiers)
      await deferWrite(req, async () => {
      try {
        const mockAdmin = (globalThis as any).__mockSupabaseClient;
        const supabaseAdmin = mockAdmin || getSupabaseAdminClient(undefined, true);
        if (supabaseAdmin?.from) {
          const { error } = await supabaseAdmin.from("web_vitals").insert({
            name,
            value,
            rating: rating || null,
            route,
            navigation_type: navigationType || null,
            created_at: new Date().toISOString(),
          });
          if (error && error.code !== "PGRST205") {
            log.warn("web-vitals insert error", { error: error.message });
          }
        }
      } catch {
        // Fail silently
      }
      });

      return NextResponse.json({ ok: true, eventType: "web-vitals" }, { status: 200 });
    }

    // 4b. Handle funnel events (signup -> onboard -> apply)
    // NOTE for the frontend emitter: fire these only behind the analytics
    // consent gate (same gate as the UTM capture) - no consent, no events.
    if (eventType === "funnel") {
      const funnelEvent = body.event;
      if (
        !funnelEvent ||
        typeof funnelEvent !== "string" ||
        !ALLOWED_FUNNEL_EVENTS.has(funnelEvent)
      ) {
        return new NextResponse(null, { status: 204 });
      }

      const funnelPath = body.path;
      if (funnelPath !== undefined && funnelPath !== null) {
        if (
          typeof funnelPath !== "string" ||
          !funnelPath.startsWith("/") ||
          funnelPath.length > 200 ||
          funnelPath.includes("?") ||
          funnelPath.includes("#")
        ) {
          return new NextResponse(null, { status: 204 });
        }
      }

      // Pseudonymous pre-signup id: random client token, capped, no PII.
      const anonymousId = body.anonymousId ?? body.anonymous_id;
      if (anonymousId !== undefined && anonymousId !== null) {
        if (typeof anonymousId !== "string" || anonymousId.length > 64) {
          return new NextResponse(null, { status: 204 });
        }
      }

      let funnelMetadata: Record<string, unknown> = {};
      if (body.metadata !== undefined && body.metadata !== null) {
        if (typeof body.metadata !== "object" || Array.isArray(body.metadata)) {
          return new NextResponse(null, { status: 204 });
        }
        try {
          if (
            new TextEncoder().encode(JSON.stringify(body.metadata)).length >
            MAX_FUNNEL_METADATA_BYTES
          ) {
            return new NextResponse(null, { status: 204 });
          }
        } catch {
          return new NextResponse(null, { status: 204 });
        }
        funnelMetadata = body.metadata;
      }

      // Actor comes from the session only; a client-supplied user id is ignored.
      const sessionUserId = isLegacy
        ? body.userId || null
        : await getSessionUserId(req);
      const ipForHash =
        clientIp === "anonymous-client"
          ? req.headers.get("x-real-ip") || "127.0.0.1"
          : clientIp;
      const ipHash = await sha256Hex16(`${ipForHash}_careermonke_salt`);

      await deferWrite(req, async () => {
      try {
        const mockAdmin = (globalThis as any).__mockSupabaseClient;
        const supabaseAdmin = mockAdmin || getSupabaseAdminClient(undefined, true);
        if (supabaseAdmin?.from) {
          const { error } = await supabaseAdmin.from("funnel_events").insert({
            event: funnelEvent,
            user_id: sessionUserId,
            anonymous_id: anonymousId || null,
            path: funnelPath || null,
            ip_hash: ipHash,
            metadata: funnelMetadata,
            created_at: new Date().toISOString(),
          });
          // PGRST205 = table missing until migration 20261106e is applied; stay silent.
          if (error && error.code !== "PGRST205") {
            log.warn("funnel insert error", { error: error.message });
          }
        }
      } catch {
        // Fail silently - analytics must never break the client flow.
      }
      });

      return NextResponse.json({ ok: true, eventType: "funnel" }, { status: 200 });
    }

    // 5. Handle Standard Page View events
    const { path, referrer } = body;

    if (!path || typeof path !== "string" || !path.startsWith("/") || path.length > 200) {
      return NextResponse.json({ ok: false, error: "Invalid path" }, { status: 400 });
    }

    if (referrer !== undefined && referrer !== null) {
      if (typeof referrer !== "string" || referrer.length > 300) {
        return NextResponse.json({ ok: false, error: "Invalid referrer" }, { status: 400 });
      }
    }

    // In /api/track ignore any client-supplied userId from the body (derive from the session only)
    let sessionUserId: string | null = null;
    if (isLegacy) {
      sessionUserId = body.userId || null;
    } else {
      sessionUserId = await getSessionUserId(req);
    }

    const userAgent = req.headers.get("user-agent") || "";
    const ipForHash = clientIp === "anonymous-client" ? (req.headers.get("x-real-ip") || "127.0.0.1") : clientIp;
    const ipHash = await sha256Hex16(`${ipForHash}_careermonke_salt`);

    await deferWrite(req, () => recordPageView({
      path,
      referrer: referrer || null,
      userId: sessionUserId,
      ipHash,
      userAgent: userAgent ? userAgent.slice(0, 255) : null,
      createdAt: new Date().toISOString(),
    }));

    return NextResponse.json({ ok: true });
  } catch (_err) {
    // Fail silently to never break client page experience
    reportRequestErrorToSentry(req, _err);
    return NextResponse.json({ ok: true, fallback: true });
  }
  });
}
