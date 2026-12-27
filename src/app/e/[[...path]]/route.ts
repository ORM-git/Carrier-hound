import { NextResponse } from "next/server";

/**
 * PostHog reverse proxy on our own origin.
 *
 * Ad blockers hold lists of analytics domains and drop requests to them, and ad traffic carries more blockers than
 * organic traffic - so a share of the events we never see were never sent. Routing them through careermonke.com/e/*
 * puts them on a host no list names. PostHog's own docs put the gain at 10-30% more capture.
 *
 * SAME ORIGIN on purpose: no DNS record, no subdomain, and no CSP change - `connect-src 'self'` and `script-src
 * 'self'` already permit it. A separate host would need all three, and a CSP that misses one blocks the SDK's fetch
 * inside a try/catch we swallow, so analytics would stop while the site looked fine.
 *
 * WHAT IT DOES NOT DO: it does not change when analytics run. The SDK still initialises only after a consent record
 * exists (getPostHogClient -> readCookieConsent). This route changes the destination, never the permission.
 *
 * The requirements below are PostHog's self-hosted proxy reference, and three of them fail SILENTLY when missed:
 * the Host header (401s), the PostHog-* / Content-Encoding headers (malformed capture), and the upstream status with
 * Retry-After (the SDK treats a 2xx without a per-event result as a failed request and stops retrying correctly).
 */

export const runtime = "edge";

const INGEST_HOST = "us.i.posthog.com";
const ASSET_HOST = "us-assets.i.posthog.com";

/** /static/* and /array/* are SDK assets; everything else is ingestion. */
function targetFor(pathname: string): string {
  return pathname.startsWith("/static/") || pathname.startsWith("/array/") ? ASSET_HOST : INGEST_HOST;
}

/**
 * The project token travels in Authorization for capture v1 SDKs. Session tokens from our own app must NOT be
 * forwarded to a third party, so only PostHog's own key prefixes pass.
 */
function forwardableAuthorization(value: string | null): string | null {
  if (!value) return null;
  return /^Bearer (phc_|phs_|phx_)/.test(value) ? value : null;
}

async function proxy(request: Request): Promise<Response> {
  const url = new URL(request.url);
  // The mount prefix is ours, not PostHog's: /e/static/array.js must reach us-assets.i.posthog.com/static/array.js.
  // Without this the asset route never matches and every SDK asset is asked of the ingestion host.
  const pathname = url.pathname.replace(/^\/e/, "") || "/";
  const host = targetFor(pathname);
  const upstream = `https://${host}${pathname}${url.search}`;

  const headers = new Headers(request.headers);
  // The Host header decides which PostHog endpoint answers; without it the request 401s.
  headers.set("Host", host);
  // Our cookies are ours. PostHog authenticates with the project token, never with them.
  headers.delete("Cookie");
  const authorization = forwardableAuthorization(headers.get("Authorization"));
  if (authorization) headers.set("Authorization", authorization);
  else headers.delete("Authorization");

  const init: RequestInit & { duplex?: string } = {
    method: request.method,
    headers,
    // The upstream status, body and headers are returned unchanged below: the SDK reads a per-event result from a
    // 2xx and treats one without a result as a failed request.
    redirect: "manual",
  };
  if (request.method !== "GET" && request.method !== "HEAD") {
    init.body = request.body;
    // Streaming a body upstream needs duplex on the edge runtime.
    init.duplex = "half";
  }

  const response = await fetch(upstream, init as RequestInit);

  const out = new Headers(response.headers);
  // Retry-After must survive: capture v1 waits at least as long as it says before retrying.
  const retryAfter = response.headers.get("Retry-After");
  if (retryAfter) out.set("Retry-After", retryAfter);
  return new NextResponse(response.body, { status: response.status, headers: out });
}

export async function GET(request: Request) {
  return proxy(request);
}

export async function POST(request: Request) {
  return proxy(request);
}

export async function OPTIONS(request: Request) {
  return proxy(request);
}
