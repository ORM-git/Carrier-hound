import { describe, expect, it } from "vitest";
import { NextRequest } from "next/server";
import { INTERNAL_SESSION_COOKIE, middleware } from "@/middleware";

/**
 * Owner, 17 Dec: our QA lanes browse signed out, so their traffic counted as customers'. A lane marks its browser
 * once with ?cm_internal=1 and middleware.ts sets the cookie the client reads. The risk in this change is the
 * middleware itself, so these pin the two halves: the parameter sets the cookie, and a request without it is the
 * response it always was - same routing decision, same pass-through, no cookie.
 */

function markerCookies(res: Response): string[] {
  const all = typeof res.headers.getSetCookie === "function" ? res.headers.getSetCookie() : [];
  return all.filter((cookie) => cookie.startsWith(`${INTERNAL_SESSION_COOKIE}=`));
}

const PASS_THROUGH = "http://localhost/api/jobs/countries";

describe("the internal-session marker in middleware", () => {
  it("sets the cookie for a request that carries ?cm_internal=1", async () => {
    const res = await middleware(new NextRequest(new URL(`${PASS_THROUGH}?cm_internal=1`)));
    const cookies = markerCookies(res);
    expect(cookies).toHaveLength(1);
    expect(cookies[0]).toContain(`${INTERNAL_SESSION_COOKIE}=1`);
    expect(cookies[0]).toMatch(/Path=\//i);
    expect(cookies[0]).toMatch(/Max-Age=31536000/i);
    expect(cookies[0]).toMatch(/SameSite=lax/i);
  });

  it("leaves a request without the parameter exactly as it was: no cookie, same pass-through", async () => {
    const res = await middleware(new NextRequest(new URL(PASS_THROUGH)));
    expect(markerCookies(res)).toHaveLength(0);
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(res.status).toBe(200);
  });

  it("treats only the value 1 as the marker", async () => {
    for (const value of ["0", "true", ""]) {
      const res = await middleware(
        new NextRequest(new URL(`${PASS_THROUGH}?cm_internal=${value}`))
      );
      expect(markerCookies(res), `cm_internal=${value}`).toHaveLength(0);
    }
  });

  it("does not change the routing decision when the marker is on", async () => {
    const plain = await middleware(new NextRequest(new URL(PASS_THROUGH)));
    const marked = await middleware(new NextRequest(new URL(`${PASS_THROUGH}?cm_internal=1`)));
    expect(marked.status).toBe(plain.status);
    expect(marked.headers.get("x-middleware-next")).toBe(plain.headers.get("x-middleware-next"));
    // The parameter is passed through to the page as it was; the marker only adds a cookie.
    expect(marked.headers.get("location")).toBe(plain.headers.get("location"));
  });

  it("keeps a protected route's redirect intact, and still marks the browser", async () => {
    const plain = await middleware(new NextRequest(new URL("http://localhost/jobs")));
    const marked = await middleware(
      new NextRequest(new URL("http://localhost/jobs?cm_internal=1"))
    );
    expect(marked.status).toBe(plain.status);
    // Same redirect, and the returnTo is built from the request exactly as before - the marker only adds a cookie.
    expect(plain.headers.get("location")).toBe("http://localhost/login?returnTo=%2Fjobs");
    expect(marked.headers.get("location")).toBe(
      "http://localhost/login?returnTo=%2Fjobs%3Fcm_internal%3D1"
    );
    expect(markerCookies(plain)).toHaveLength(0);
    expect(markerCookies(marked)).toHaveLength(1);
  });
});
