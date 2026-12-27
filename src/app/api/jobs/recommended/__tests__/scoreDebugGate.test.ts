// Owner/main, 15 Dec: the ?scoreDebug=1 field that shipped in #2518 was reachable in production by anyone who
// typed the flag, and it returns a per-row scoring breakdown plus counts derived from the signed-in reader's
// resume. It is diagnostic output for the scoring lane, so the param alone must not be enough: this deployment
// has to turn it on with CM_SCORE_DEBUG=1, a server-side variable that is never compiled into the client.
//
// These pin the gate itself and, because the risk was the route's wiring rather than the helper, that the route
// asks the helper instead of reading the param. A route-level request test would need the whole Supabase and
// Redis harness to say the same thing about one field, so the route half is asserted from its own source.
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { scoreDebugEnabled } from "@/lib/jobs/scoreDebugGate";

const req = (url: string) => ({ url });

describe("the ?scoreDebug=1 field is off unless this deployment turns it on", () => {
  it("is absent for a normal request, whatever the environment says", () => {
    expect(scoreDebugEnabled(req("https://careermonke.com/api/jobs/recommended?limit=25"), { CM_SCORE_DEBUG: "1" })).toBe(false);
    expect(scoreDebugEnabled(req("https://careermonke.com/api/jobs/recommended?limit=25"), {})).toBe(false);
  });

  it("is absent for a debug-flagged request when the environment variable is not set", () => {
    // The case that matters: production has no CM_SCORE_DEBUG, so the flag alone gets nothing.
    expect(scoreDebugEnabled(req("https://careermonke.com/api/jobs/recommended?scoreDebug=1"), {})).toBe(false);
    expect(scoreDebugEnabled(req("https://careermonke.com/api/jobs/recommended?scoreDebug=1"), { CM_SCORE_DEBUG: "" })).toBe(false);
    expect(scoreDebugEnabled(req("https://careermonke.com/api/jobs/recommended?scoreDebug=1"), { CM_SCORE_DEBUG: "0" })).toBe(false);
    expect(scoreDebugEnabled(req("https://careermonke.com/api/jobs/recommended?scoreDebug=1"), { CM_SCORE_DEBUG: "true" })).toBe(false);
  });

  it("is present only when the flag and the environment variable are both there", () => {
    expect(scoreDebugEnabled(req("https://careermonke.com/api/jobs/recommended?scoreDebug=1"), { CM_SCORE_DEBUG: "1" })).toBe(true);
    expect(scoreDebugEnabled(req("https://careermonke.com/api/jobs/recommended?limit=25&scoreDebug=1"), { CM_SCORE_DEBUG: "1" })).toBe(true);
    expect(scoreDebugEnabled(req("https://careermonke.com/api/jobs/recommended?scoreDebug=0"), { CM_SCORE_DEBUG: "1" })).toBe(false);
  });

  it("survives a request whose url cannot be parsed", () => {
    expect(scoreDebugEnabled({ url: "not a url" }, { CM_SCORE_DEBUG: "1" })).toBe(false);
    expect(scoreDebugEnabled(null, { CM_SCORE_DEBUG: "1" })).toBe(false);
  });
});

describe("the route asks the gate rather than reading the param itself", () => {
  const route = readFileSync(join(process.cwd(), "src/app/api/jobs/recommended/route.ts"), "utf8");

  it("has no direct read of the scoreDebug param left in it", () => {
    expect(route).not.toMatch(/searchParams\.get\(\s*["']scoreDebug["']\s*\)/);
    expect(route).toMatch(/scoreDebugEnabled\(req\)/);
  });

  it("never caches a per-reader answer in a shared cache", () => {
    // The route sent no Cache-Control at all, so a shared cache was free to keep a reader's scored page.
    expect(route).toMatch(/Cache-Control", "private, no-store"/);
  });
});
