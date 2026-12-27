import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";
import { MIDDLEWARE_TIMING_HEADER, withMiddlewareTiming } from "@/lib/observability/serverTiming";

/**
 * Middleware is the only layer on the API path with no mark of its own: everything it does happens before the route
 * handler starts, so the route's Server-Timing cannot see it. It hands its own elapsed time to the route as a request
 * header instead, and the route publishes it as `middleware;dur=..;desc="pre-handler"`.
 */
describe("the middleware's own timing", () => {
  it("forwards its elapsed time on a pass-through API request", async () => {
    const res = await middleware(new NextRequest(new URL("http://localhost/api/jobs/countries")));
    expect(res.headers.get("x-middleware-override-headers") || "").toContain(MIDDLEWARE_TIMING_HEADER);
    const forwarded = res.headers.get(`x-middleware-request-${MIDDLEWARE_TIMING_HEADER}`);
    expect(forwarded).toMatch(/^\d+$/);
    expect(Number(forwarded)).toBeGreaterThanOrEqual(0);
  });
});

/**
 * A page response had no reader for the middleware's cost: the routes republish `x-cm-mw-ms` themselves, pages
 * published only whatever Next set. 18 Dec: a signed-in page load costs ~200-240ms more than the same URL without
 * the session cookie, and nothing in the response said whether that was middleware or render. The middleware now
 * appends its own mark to the page's Server-Timing, and must not duplicate a mark the route already wrote.
 */
describe("the middleware's timing on a page response", () => {
  it("publishes middleware;dur on the response of a page request", async () => {
    const res = await middleware(new NextRequest(new URL("http://localhost/")));
    const timing = res.headers.get("Server-Timing") || "";
    expect(timing).toMatch(/middleware;dur=\d+/);
    expect(timing).toContain('desc="pre-handler"');
  });

  it("appends rather than replaces a Server-Timing the page already carried", () => {
    expect(withMiddlewareTiming("earlyhints", 37)).toBe('earlyhints, middleware;dur=37;desc="pre-handler"');
  });

  it("never writes a second middleware mark", () => {
    const once = withMiddlewareTiming(null, 12);
    expect(withMiddlewareTiming(once, 99)).toBe(once);
    expect(withMiddlewareTiming('app;dur=5, middleware;dur=8;desc="pre-handler"', 99)).toBe(
      'app;dur=5, middleware;dur=8;desc="pre-handler"'
    );
  });

  it("rounds and floors the duration", () => {
    expect(withMiddlewareTiming(null, 12.7)).toBe('middleware;dur=13;desc="pre-handler"');
    expect(withMiddlewareTiming(null, -4)).toBe('middleware;dur=0;desc="pre-handler"');
  });

  // Keeper, 18 Dec: the mark must not reach an API response. It is not decoration there - an API route that publishes no
  // timing of its own would have this as its only Server-Timing, and a reader would take it for the request's whole
  // cost. The jobs routes only escaped because they set their own header and overwrite it.
  it("puts no mark on an API response, so a route's own timing is never mistaken for the whole cost", async () => {
    const res = await middleware(new NextRequest(new URL("http://localhost/api/jobs/countries")));
    expect(res.headers.get("Server-Timing")).toBeNull();
  });
});
