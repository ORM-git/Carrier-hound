/**
 * The middleware's own work is bounded, and the bound fails open.
 *
 * On 18 Dec a signed-in reader's phone sat on /start's loading screen indefinitely. The page had already decided -
 * its own deadline had fired - and what the reader was looking at was the last document the browser had committed: the
 * request for the next page was still open in the middleware, which awaits Supabase's auth verify and, on /jobs and
 * /start, the onboarding read and the paid gate, none of which had a timeout. A document request that never finishes
 * is a spinner that never ends, whatever the page behind it does.
 */
import { describe, expect, it } from "vitest";
import { NextRequest, NextResponse } from "next/server";
import { MIDDLEWARE_DEADLINE_MS, withinMiddlewareDeadline } from "@/middleware";



const request = () => new NextRequest(new URL("http://localhost/start?next=%2Fjobs"));

describe("the middleware deadline", () => {
  it("serves the document when the checks never answer, instead of holding the request open", async () => {
    const started = Date.now();
    const res = await withinMiddlewareDeadline(new Promise<NextResponse>(() => {}), request(), 120);
    const elapsed = Date.now() - started;

    expect(res).toBeInstanceOf(NextResponse);
    // The un-gated document, which is the same pass-through the middleware already returns when a read errors.
    expect(res.headers.get("x-middleware-next")).toBe("1");
    expect(elapsed).toBeGreaterThanOrEqual(100);
    expect(elapsed).toBeLessThan(1000);
  }, 10000);

  it("returns the checks' own answer when they answer in time, so the bound cannot change a healthy request", async () => {
    const answered = NextResponse.redirect(new URL("http://localhost/login"));
    const res = await withinMiddlewareDeadline(Promise.resolve(answered), request(), 2000);
    expect(res.headers.get("location")).toBe("http://localhost/login");
  }, 10000);

  it("does not swallow a rejection from the checks", async () => {
    await expect(withinMiddlewareDeadline(Promise.reject(new Error("boom")), request(), 2000)).rejects.toThrow("boom");
  }, 10000);

  it("forwards the reader's own request unchanged, adding no identity of its own", async () => {
    // The two halves of a fail-open: the document renders, and the middleware hands on exactly what it was given. It
    // never invents a session, a user id or an authorization header for a request whose checks did not answer - the
    // reads behind the page keep refusing on their own (a live /api/account/status without a session answers 401, and
    // that route's own suite pins it).
    const res = await withinMiddlewareDeadline(new Promise<NextResponse>(() => {}), request(), 100);
    expect(res.headers.get("x-middleware-next")).toBe("1");
    const overrides = res.headers.get("x-middleware-override-headers") || "";
    for (const header of overrides.split(",")) {
      const name = header.trim().toLowerCase();
      expect(name.startsWith("authorization")).toBe(false);
      expect(name.startsWith("x-cm-user")).toBe(false);
    }
  }, 10000);

  it("is set well above a healthy edge verify, so it cannot fire on a working connection", () => {
    // Tens to low hundreds of milliseconds is the healthy cost; the bound exists for the case that never answers.
    expect(MIDDLEWARE_DEADLINE_MS).toBeGreaterThanOrEqual(2000);
    expect(MIDDLEWARE_DEADLINE_MS).toBeLessThanOrEqual(5000);
  });
});
