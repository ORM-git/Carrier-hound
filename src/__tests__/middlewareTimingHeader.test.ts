import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { middleware } from "@/middleware";
import { MIDDLEWARE_TIMING_HEADER } from "@/lib/observability/serverTiming";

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
