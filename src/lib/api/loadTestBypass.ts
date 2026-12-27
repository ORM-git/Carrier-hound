/**
 * Load-test rate-limit bypass for the three public read routes only:
 * /api/stats, /api/jobs/search, /api/jobs/recommended.
 *
 * GO-LIVE CHECKLIST (all must be true before a load run, and undone after):
 *  1. Set LOADTEST_BYPASS_TOKEN ONLY in the Cloudflare Pages PREVIEW environment of the carrier-hound
 *     project. NEVER set it in Production. Reason: code on any *.pages.dev alias can run this bypass if
 *     the token exists in that environment, so production must not hold a token at all.
 *  2. The token is a random secret of at least 32 characters, kept in the vault, never in chat or git.
 *  3. Point the load run at a preview deployment URL (<hash or branch>.carrier-hound.pages.dev),
 *     never at careermonke.com or carrier-hound.pages.dev.
 *  4. Confirm the Preview environment does not hold live payment keys or write-capable production
 *     settings the test could reach (the run is read-only GETs on the three routes).
 *  5. After the run: delete LOADTEST_BYPASS_TOKEN from Pages and rotate it. Delete this file's wiring
 *     in a follow-up PR if no further runs are planned.
 *
 * Honored only when ALL of these hold:
 *  - LOADTEST_BYPASS_TOKEN is set in this deployment's runtime env and is at least 32 characters.
 *  - The request host is <something>.carrier-hound.pages.dev: never carrier-hound.pages.dev itself,
 *    careermonke.com or www.careermonke.com (a trailing dot is ignored).
 *  - The x-loadtest-token header equals the token (constant-time compare).
 * Anything else returns false and the normal limiter runs unchanged.
 *
 * It only skips the per-IP rate-limit check. It does not change auth, Pro gating, data returned, or any
 * payment, webhook, signup or write route, and is not imported by any of them.
 */

const MIN_TOKEN_LENGTH = 32;
const PREVIEW_SUFFIX = ".carrier-hound.pages.dev";
const PRODUCTION_HOSTS = new Set(["carrier-hound.pages.dev", "careermonke.com", "www.careermonke.com"]);

/** Constant-time string compare; length difference is folded into the result, not an early return. */
export function timingSafeEqualStrings(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const x = enc.encode(a);
  const y = enc.encode(b);
  const len = Math.max(x.length, y.length);
  let diff = x.length ^ y.length;
  for (let i = 0; i < len; i++) diff |= (x[i] ?? 0) ^ (y[i] ?? 0);
  return diff === 0;
}

export function isPreviewHost(host: string): boolean {
  const h = host.toLowerCase().split(":")[0].replace(/\.+$/, "");
  if (PRODUCTION_HOSTS.has(h)) return false;
  return h.endsWith(PREVIEW_SUFFIX) && h.length > PREVIEW_SUFFIX.length;
}

/** Reads the token from the Cloudflare request context global (what the adapter sets), then process.env. */
export function readLoadTestToken(): string {
  try {
    const ctx = (globalThis as any)[Symbol.for("__cloudflare-request-context__")];
    const v = ctx?.env?.LOADTEST_BYPASS_TOKEN;
    if (typeof v === "string" && v) return v;
  } catch {}
  return typeof process !== "undefined" ? process.env.LOADTEST_BYPASS_TOKEN || "" : "";
}

export function loadTestBypass(req: Request | undefined | null, tokenOverride?: string): boolean {
  try {
    if (!req) return false;
    const token = tokenOverride ?? readLoadTestToken();
    if (token.length < MIN_TOKEN_LENGTH) return false;
    const sent = req.headers.get("x-loadtest-token");
    if (!sent) return false;
    if (!isPreviewHost(new URL(req.url).hostname)) return false;
    return timingSafeEqualStrings(sent, token);
  } catch {
    return false;
  }
}
