import { NextRequest, NextResponse } from "next/server";
import { createServerClient } from "@supabase/ssr";
import { createClient } from "@supabase/supabase-js";
import { isVerifiedAdminUser } from "@/lib/admin/allowList.server";
import { isCrossSiteMutation } from "@/lib/security/sameOrigin";
import { exceedsGlobalBodyCap } from "@/lib/security/bodySize";
import { checkAccountOnboardingCompleted, evaluateAccountOnboarding, onboardingRedirectFor } from "@/lib/auth/onboarding";
import { readAccountCategory } from "@/lib/auth/accountCategory";
import { setupArrivalSearch } from "@/lib/auth/setupBeforePayment";
import { evaluatePaidGate, type PaidGateState } from "@/lib/auth/paidOnboardingGate";
import { evaluateResumeGate, resumeStepRedirectFor } from "@/lib/auth/resumeGate";
import { reportOnboardingGateOpen } from "@/lib/auth/onboardingGateConfig";
import {
  DEMO_REQUIRE_RESUME_PARAM,
  DEMO_REQUIRE_RESUME_VALUE,
  DEMO_ROUTE,
  isDemoEntryTarget,
  isDemoOnboardingTarget,
  isDemoOriginTarget,
  categoryStepHref,
} from "@/lib/demo/demoFunnel";
import {
  DEMO_CATEGORY_COOKIE,
  DEMO_CATEGORY_OWNER_COOKIE,
  adoptedCategory,
  DEMO_WINDOW_COOKIE,
  DEMO_WINDOW_COOKIE_MAX_AGE_SECONDS,
} from "@/lib/demo/demoCategoryCookie";
import { getValidReturnUrl } from "@/lib/auth/returnTo";
import { ONBOARDING_REPLACED_COOKIE, ONBOARDING_REPLACED_MAX_AGE_SECONDS, replacedByFeed } from "@/lib/auth/onboardingReplaced";
import { createLogger } from "@/lib/observability/logger";
import { landingCtaRedirectTarget } from "@/lib/landing/viewJobsHref";
import { MIDDLEWARE_TIMING_HEADER, startTiming, withMiddlewareTiming } from "@/lib/observability/serverTiming";

const log = createLogger({ context: { module: "middleware" } });

/**
 * App routes that strictly require an authenticated Supabase session.
 * Any guest or expired session accessing these will be redirected to /login with ?returnTo=...
 */
export const PROTECTED_ROUTES: readonly string[] = [
  // Owner, 13 Dec 15:04, on being asked whether the View Jobs path should stay open to guests: "login jaroori he".
  // The feed is the product he charges for, so a guest who types or shares /jobs now lands on /login?returnTo=/jobs
  // like every other protected route. The landing CTAs already send guests through /signup?next=%2Fjobs, so the
  // funnel entry is unchanged; what changed is direct access. See the corrected note at the retired-dashboard rule.
  "/jobs",
  "/resume",
  "/tracker",
  "/profile",
  "/radar",
  "/settings",
  "/applications",
  "/onboarding",
  // The sign-in branch. It renders nothing a stranger may see - two buttons and a heading - but it is a page for a
  // signed-in reader, so it belongs here rather than being served 200 and then sending them to /login from the
  // client. Protected means the server answers first: a session-less request for /start lands on the login door
  // without the page ever rendering.
  "/start",
];

/**
 * Positive-answer cache for the /jobs onboarding gate (owner call, 10 Dec: the feed requires a
 * finished profile). /jobs is the hottest page and the check costs an auth verify plus a profile
 * read, so a finished account is remembered here for a day instead of being re-checked on every
 * load. Only "completed" is ever cached; an incomplete or unknown answer is never written.
 */
export const ONBOARDING_DONE_COOKIE = "cm_onb_done";

/** True when the request carries a Supabase auth cookie at all. Guests carry none, so they skip the gate. */
function hasSupabaseAuthCookie(request: NextRequest): boolean {
  return request.cookies.getAll().some((c) => c.name.startsWith("sb-") && c.name.includes("-auth-token"));
}

/**
 * Guest-facing routes that must stay public and return HTTP 200 without redirection.
 */
export const PUBLIC_ROUTES: readonly string[] = [
  "/",
  "/job-search",
  "/job-detail",
  "/worldwide",
  "/login",
  "/signup",
  "/pricing",
  "/about",
  "/privacy",
  "/privacy-policy",
  "/terms-and-conditions",
  "/refund-policy",
  "/contact",
];

export function isProtectedRoute(pathname: string): boolean {
  return PROTECTED_ROUTES.some(
    (route) => pathname === route || pathname.startsWith(`${route}/`)
  );
}

export function isPublicRoute(pathname: string): boolean {
  if (pathname === "/") return true;
  if (pathname.startsWith("/auth")) return true;
  if (pathname.startsWith("/api")) return true;
  if (pathname.startsWith("/_next")) return true;
  if (pathname.startsWith("/.netlify")) return true;
  return PUBLIC_ROUTES.some(
    (route) => pathname === route || pathname.startsWith(`${route}/`)
  );
}

export function isAdminRouteOrApi(pathname: string): boolean {
  return (
    pathname === "/admin" ||
    pathname.startsWith("/admin/") ||
    pathname === "/api/admin" ||
    pathname.startsWith("/api/admin/")
  );
}

/**
 * The canonical route for a static-export alias: "/admin.html" is the same page as "/admin",
 * "/jobs/index.html" the same as "/jobs". Hosts that serve prerendered files as plain assets
 * answer "/admin.html" without ever running this middleware, so when the alias does reach us it
 * has to be gated exactly like the route it aliases.
 */
export function canonicalRoutePath(pathname: string): string {
  if (!pathname.toLowerCase().endsWith(".html")) return pathname;
  const base = pathname.slice(0, -".html".length);
  if (base === "" || base === "/index") return "/";
  if (base.endsWith("/index")) return base.slice(0, -"/index".length) || "/";
  return base;
}

/** True when this request is the .html alias of a gated route, so it must not take the static passthrough. */
/**
 * Sub-paths of /jobs the app actually serves. Empty today: the only /jobs page is the feed itself, so every
 * /jobs/<something> path is a retired link. Add a name here when a real sub-route is introduced, or the
 * catch-all in middlewareImpl will redirect it away.
 */
export const KNOWN_JOBS_SUBROUTES: readonly string[] = [];

/** True when the first segment under /jobs/ names a route the app serves. */
export function isKnownJobsSubroute(pathname: string, known: readonly string[] = KNOWN_JOBS_SUBROUTES): boolean {
  const first = pathname.replace(/^\/jobs\/+/, "").split("/")[0] ?? "";
  return first.length > 0 && known.includes(first);
}

/**
 * Destination for a retired /jobs/<slug> link, or null when the path is the feed or a route the app serves.
 * Separated from middlewareImpl so the rule can be tested as a decision, including the day the first real
 * sub-route is added and must be left alone.
 */
export function retiredJobsPathRedirect(
  pathname: string,
  known: readonly string[] = KNOWN_JOBS_SUBROUTES,
): "/jobs" | null {
  if (!pathname.startsWith("/jobs/")) return null;
  // "/jobs/" is the feed with a trailing slash, not a retired sub-path: scripts/test-early-access.ts pins that a
  // guest request to it is not redirected, and a redirect here would add a hop to every existing link to the feed.
  if (pathname.replace(/\/+$/, "") === "/jobs") return null;
  if (isKnownJobsSubroute(pathname, known)) return null;
  return "/jobs";
}

/**
 * Destination for a retired /remote link, or null when the path is not one. The Resources section - the guide
 * hub, the five category guides, the three article pages and the role title guides - was removed on the owner's
 * call, 21 Dec 12:18 ("Sara hata doo .. woo resource sab Hata doo"). Links, search results and old shares still
 * point into it, so every /remote path goes to the feed instead of a 404. A .html alias is not redirected here,
 * for the same reason the /jobs rule leaves it alone: it is an alias of a route and is gated as that route.
 */
export function retiredResourcesPathRedirect(pathname: string): "/jobs" | null {
  if (pathname === "/remote" || pathname.startsWith("/remote/")) return "/jobs";
  return null;
}

/**
 * Destination for a retired /worldwide link, or null when the path is not one. The worldwide directory - the
 * company list at /worldwide - was removed on the owner's call, 29 Dec 07:03 ("Ye wala page hatao"). Old links,
 * shares and search results still point into it, so every /worldwide path goes to the feed instead of a 404,
 * exactly as the /remote section does. A .html alias is not redirected here, for the same reason the /jobs rule
 * leaves it alone: it is an alias of a route and is gated as that route.
 */
export function retiredWorldwidePathRedirect(pathname: string): "/jobs" | null {
  if (pathname === "/worldwide" || pathname.startsWith("/worldwide/")) return "/jobs";
  return null;
}

export function isGatedHtmlAlias(pathname: string): boolean {
  const canonical = canonicalRoutePath(pathname);
  if (canonical === pathname) return false;
  // /pricing joins them: it is public, but a signed-in Free reader has to reach the setup gate, and a host that
  // answers /pricing.html as a plain asset would hand them the paywall first (owner, 27 Dec 2026).
  return isAdminRouteOrApi(canonical) || isProtectedRoute(canonical) || canonical === "/pricing";
}

function isStaticAssetPath(pathname: string): boolean {
  if (
    pathname.startsWith("/_next") ||
    pathname === "/favicon.ico" ||
    pathname === "/data/ne_110m_land.json"
  ) {
    return true;
  }
  return /\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt|xml|css|js|map|woff|woff2|ttf|eot|webmanifest)$/i.test(
    pathname
  );
}

function _isLegalPath(pathname: string): boolean {
  return (
    pathname === "/about" ||
    pathname.startsWith("/about/") ||
    pathname === "/privacy" ||
    pathname.startsWith("/privacy/") ||
    pathname === "/privacy-policy" ||
    pathname.startsWith("/privacy-policy/") ||
    pathname === "/terms-and-conditions" ||
    pathname.startsWith("/terms-and-conditions/") ||
    pathname === "/refund-policy" ||
    pathname.startsWith("/refund-policy/") ||
    pathname === "/contact" ||
    pathname.startsWith("/contact/")
  );
}

/**
 * Server-side environment variable reader supporting Node/Next.js and Cloudflare Pages Edge isolates.
 */
function getServerEnv(key: string): string | undefined {
  if (
    typeof process !== "undefined" &&
    process?.env &&
    typeof process.env[key] === "string" &&
    process.env[key]!.trim()
  ) {
    return process.env[key]!.trim();
  }
  try {
    const cfContext = (globalThis as any)[Symbol.for("__cloudflare-request-context__")];
    if (cfContext?.env && typeof cfContext.env[key] === "string" && cfContext.env[key].trim()) {
      return cfContext.env[key].trim();
    }
  } catch {}
  try {
    const cfEnv = (globalThis as any)[Symbol.for("__cloudflare-env__")];
    if (cfEnv && typeof cfEnv[key] === "string" && cfEnv[key].trim()) {
      return cfEnv[key].trim();
    }
  } catch {}
  return undefined;
}

/**
 * Parse comma-separated allowlist from EARLY_ACCESS_ALLOWED_EMAILS (lowercase compare).
 * Never hardcodes any email. If env is empty/unset, returns an empty Set.
 */
function getAllowedEarlyAccessEmails(): Set<string> {
  const raw = getServerEnv("EARLY_ACCESS_ALLOWED_EMAILS") || "";
  return new Set(
    raw
      .split(",")
      .map((entry) => entry.trim().toLowerCase())
      .filter(Boolean)
  );
}

/**
 * Session rule: Google and email (password or link) sign-in are both allowed.
 * A session is accepted only when user.email_confirmed_at is set.
 */
function hasConfirmedEmail(user: any): boolean {
  return Boolean(user) && typeof user.email_confirmed_at === "string" && user.email_confirmed_at.trim().length > 0;
}

export interface EarlyAccessCacheEntry {
  approved: boolean;
  cachedAt: number;
}

export interface EarlyAccessApprovalVerdict {
  approved: boolean;
  shouldSignOut: boolean;
}

// In-memory per-email TTL cache (60s TTL, 5-minute grace window for lookup errors)
const earlyAccessApprovalCache = new Map<string, EarlyAccessCacheEntry>();
const EARLY_ACCESS_CACHE_TTL_MS = 60 * 1000;
const EARLY_ACCESS_GRACE_WINDOW_MS = 5 * 60 * 1000;

export function _clearEarlyAccessCacheForTesting(): void {
  earlyAccessApprovalCache.clear();
}

export function _getEarlyAccessCacheForTesting(): Map<string, EarlyAccessCacheEntry> {
  return earlyAccessApprovalCache;
}

export function getAdminSupabaseClient(): any {
  if (process.env.NODE_ENV === "test" && (globalThis as any).__mockSupabaseClient) {
    const mock = (globalThis as any).__mockSupabaseClient;
    if (typeof mock.from === "function") {
      return mock;
    }
    return null;
  }
  const supabaseUrl =
    getServerEnv("NEXT_PUBLIC_SUPABASE_URL") || getServerEnv("SUPABASE_URL");
  const serviceKey =
    getServerEnv("SUPABASE_SERVICE_ROLE_KEY") || getServerEnv("SUPABASE_SERVICE_KEY");

  if (!supabaseUrl || !serviceKey) {
    return null;
  }
  return createClient(supabaseUrl, serviceKey, {
    auth: { persistSession: false },
  });
}

async function queryEarlyAccessApprovalFromDb(
  normalizedEmail: string
): Promise<{ status: "definitive"; approved: boolean } | { status: "error"; error: any }> {
  const adminClient = getAdminSupabaseClient();
  if (!adminClient) {
    return {
      status: "error",
      error: new Error("Missing required Supabase service role environment variables"),
    };
  }

  try {
    const { data, error } = await adminClient
      .from("early_access_approved")
      .select("approved")
      .eq("email", normalizedEmail)
      .maybeSingle();

    if (error) {
      return { status: "error", error };
    }
    return { status: "definitive", approved: data?.approved === true };
  } catch (err) {
    return { status: "error", error: err };
  }
}

/**
 * Server-side early access approval check:
 * 1. Respects existing EARLY_ACCESS_ALLOWED_EMAILS allowlist first (no DB hit).
 * 2. In-memory per-email TTL cache (60s) around approval verdicts.
 * 3. Error hygiene: a definitive "not approved" bounces and signs out;
 *    a lookup ERROR never signs the user out - serves last-known-good within 5m grace,
 *    or bounces to /early-access without signing out if there is no cached verdict.
 */
export async function checkEarlyAccessApproval(
  email: string
): Promise<EarlyAccessApprovalVerdict> {
  const normalized = email.trim().toLowerCase();
  if (!normalized || !normalized.includes("@")) {
    return { approved: false, shouldSignOut: true };
  }

  // 1. Respect existing EARLY_ACCESS_ALLOWED_EMAILS allowlist first
  if (getAllowedEarlyAccessEmails().has(normalized)) {
    return { approved: true, shouldSignOut: false };
  }

  const now = Date.now();
  const cached = earlyAccessApprovalCache.get(normalized);

  // 2. Fresh in-memory TTL cache hit (within 60s)
  if (cached && now - cached.cachedAt < EARLY_ACCESS_CACHE_TTL_MS) {
    return {
      approved: cached.approved,
      shouldSignOut: !cached.approved,
    };
  }

  // 3. Query early_access_approved table
  const result = await queryEarlyAccessApprovalFromDb(normalized);

  if (result.status === "definitive") {
    earlyAccessApprovalCache.set(normalized, {
      approved: result.approved,
      cachedAt: now,
    });
    return {
      approved: result.approved,
      shouldSignOut: !result.approved,
    };
  }

  // 4. Lookup ERROR handling:
  // Must NEVER sign the user out.
  // Check if we have a last-known-good verdict within 5-minute grace window:
  if (cached && now - cached.cachedAt <= EARLY_ACCESS_GRACE_WINDOW_MS) {
    if (cached.approved) {
      log.warn(
        `[middleware] approval query error for ${normalized}; serving cached approved verdict within 5m grace window.`
      );
      return { approved: true, shouldSignOut: false };
    }
    // Cached unapproved within grace window; bounce but do NOT sign out on transient error
    return { approved: false, shouldSignOut: false };
  }

  // No cached verdict (or past grace window): bounce to /early-access without signing out (session stays intact)
  log.warn(
    `[middleware] approval query error for ${normalized} with no cached verdict; bouncing without sign-out`,
    { error: result.error?.message || String(result.error) }
  );
  return { approved: false, shouldSignOut: false };
}

function _clearAuthCookiesOnResponse(request: NextRequest, response: NextResponse): void {
  for (const cookie of request.cookies.getAll()) {
    if (
      cookie.name.startsWith("sb-") ||
      cookie.name.startsWith("supabase-") ||
      cookie.name === "sb-access-token" ||
      cookie.name === "sb-refresh-token"
    ) {
      response.cookies.delete(cookie.name);
    }
  }
  response.headers.set("x-early-access-signed-out", "1");
}

interface AuthVerificationResult {
  hasValidSession: boolean;
  isAllowedEarlyAccess: boolean;
  isVerifiedAdmin: boolean;
  signedOutNonAllowedUser: boolean;
  response: NextResponse;
  userId?: string;
}

/**
 * Constant-time string comparison preventing timing oracles.
 * Always compares every character without early exit.
 */
function constantTimeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) {
    return false;
  }
  let diff = 0;
  for (let i = 0; i < a.length; i++) {
    diff |= a.charCodeAt(i) ^ b.charCodeAt(i);
  }
  return diff === 0;
}

/**
 * Computes a fixed-length SHA-256 hex digest using Web Crypto.
 */
async function computeSha256Hex(value: string): Promise<string> {
  const encoder = new TextEncoder();
  const data = encoder.encode(value);
  const hashBuffer = await crypto.subtle.digest("SHA-256", data);
  const hashArray = Array.from(new Uint8Array(hashBuffer));
  return hashArray.map((b) => b.toString(16).padStart(2, "0")).join("");
}
/**
 * Restricts early-access bypass to an explicit allowlist of read-only, non-personal API paths.
 * Excludes all admin routes/APIs and any personal or protected routes.
 */
export function isEarlyAccessSecretBypassAllowed(request: NextRequest): boolean {
  if (request.method !== "GET" && request.method !== "HEAD") {
    return false;
  }
  const { pathname } = request.nextUrl;
  if (isAdminRouteOrApi(pathname)) {
    return false;
  }
  if (
    pathname === "/api/health" ||
    pathname.startsWith("/api/health/") ||
    pathname === "/api/ticker" ||
    pathname === "/.netlify/functions/ticker" ||
    pathname === "/api/jobs/search" ||
    pathname === "/.netlify/functions/jobs-search"
  ) {
    return true;
  }
  return false;
}

/**
 * Validates x-admin-secret header against ADMIN_SECRET using SHA-256 digest
 * and constant-time comparison. Disabled if ADMIN_SECRET is unset or empty.
 */
export async function isValidAdminSecret(request: NextRequest): Promise<boolean> {
  const adminSecret = getServerEnv("ADMIN_SECRET");
  const reqAdminSecret = request.headers.get("x-admin-secret")?.trim();
  if (!adminSecret || !reqAdminSecret) {
    return false;
  }
  try {
    const [reqDigest, adminDigest] = await Promise.all([
      computeSha256Hex(reqAdminSecret),
      computeSha256Hex(adminSecret),
    ]);
    return constantTimeEqual(reqDigest, adminDigest);
  } catch {
    return false;
  }
}

async function verifyAuthenticatedRequest(
  request: NextRequest
): Promise<AuthVerificationResult> {
  let response = NextResponse.next({
    request: {
      headers: request.headers,
    },
  });

  // 1. Test-mode mock client support (strictly gated by NODE_ENV === "test")
  if (process.env.NODE_ENV === "test" && (globalThis as any).__mockSupabaseClient?.auth?.getUser) {
    try {
      const authHeader =
        request.headers.get("authorization") || request.headers.get("Authorization") || "";
      const bearerToken = authHeader.startsWith("Bearer ")
        ? authHeader.slice(7).trim()
        : request.cookies.get("sb-access-token")?.value || "";
      if (bearerToken) {
        const mockAuth = (globalThis as any).__mockSupabaseClient.auth;
        const { data, error } = await mockAuth.getUser(bearerToken);
        if (!error && data?.user) {
          const _userEmail = String(data.user.email || "").trim().toLowerCase();
          const verifiedAdmin = isVerifiedAdminUser(data.user);

          // Unconfirmed email sessions are signed out
          if (!hasConfirmedEmail(data.user)) {
            if (typeof mockAuth.signOut === "function") {
              await mockAuth.signOut().catch(() => {});
            }
            _clearAuthCookiesOnResponse(request, response);
            return {
              hasValidSession: false,
              isAllowedEarlyAccess: false,
              isVerifiedAdmin: false,
              signedOutNonAllowedUser: true,
              response,
            };
          }

          return {
            hasValidSession: true,
            isAllowedEarlyAccess: true,
            isVerifiedAdmin: verifiedAdmin,
            signedOutNonAllowedUser: false,
            response,
            userId: data.user.id,
          };
        }
      }
    } catch {}
  }

  // 3. Real Supabase session verification
  const supabaseUrl = getServerEnv("NEXT_PUBLIC_SUPABASE_URL") || getServerEnv("SUPABASE_URL");
  const supabaseAnonKey = getServerEnv("NEXT_PUBLIC_SUPABASE_ANON_KEY");

  if (supabaseUrl && supabaseAnonKey) {
    try {
      const supabase = createServerClient(supabaseUrl, supabaseAnonKey, {
        cookies: {
          getAll() {
            return request.cookies.getAll();
          },
          setAll(cookiesToSet) {
            cookiesToSet.forEach(({ name, value }) =>
              request.cookies.set(name, value)
            );
            response = NextResponse.next({
              request,
            });
            cookiesToSet.forEach(({ name, value, options }) =>
              response.cookies.set(name, value, options)
            );
          },
        },
      });

      let verifiedUser: any = null;

      const authHeader =
        request.headers.get("authorization") || request.headers.get("Authorization") || "";
      if (authHeader.startsWith("Bearer ")) {
        const token = authHeader.slice(7).trim();
        const { data, error } = await supabase.auth.getUser(token);
        if (!error && data?.user) {
          verifiedUser = data.user;
        }
      }

      if (!verifiedUser) {
        const { data, error } = await supabase.auth.getUser();
        if (!error && data?.user) {
          verifiedUser = data.user;
        }
      }

      if (verifiedUser) {
        const _userEmail = String(verifiedUser.email || "").trim().toLowerCase();
        const verifiedAdmin = isVerifiedAdminUser(verifiedUser);

        // Unconfirmed email sessions are signed out
        if (!hasConfirmedEmail(verifiedUser)) {
          await supabase.auth.signOut().catch(() => {});
          _clearAuthCookiesOnResponse(request, response);
          return {
            hasValidSession: false,
            isAllowedEarlyAccess: false,
            isVerifiedAdmin: false,
            signedOutNonAllowedUser: true,
            response,
          };
        }

        return {
          hasValidSession: true,
          isAllowedEarlyAccess: true,
          isVerifiedAdmin: verifiedAdmin,
          signedOutNonAllowedUser: false,
          response,
          userId: verifiedUser.id,
        };
      }
    } catch {
      return {
        hasValidSession: false,
        isAllowedEarlyAccess: false,
        isVerifiedAdmin: false,
        signedOutNonAllowedUser: false,
        response,
      };
    }
  }

  return {
    hasValidSession: false,
    isAllowedEarlyAccess: false,
    isVerifiedAdmin: false,
    signedOutNonAllowedUser: false,
    response,
  };
}

async function middlewareImpl(request: NextRequest) {
  const { pathname, search } = request.nextUrl;
  // Gate the .html alias as its canonical route (see canonicalRoutePath).
  const gatePath = canonicalRoutePath(pathname);

  // 1. Always allow static assets and internal _next paths
  if (isStaticAssetPath(pathname)) {
    return NextResponse.next();
  }

  // 1a0. The landing's job CTA for a guest. The CTA is rendered with the signed-in destination and swapped to the
  // demo after hydration, so a click before that swap reached the sign-up form with the category pick and the demo
  // skipped - the order the owner ruled out on 16 Dec ("view job, category, demo, then signup"). The server decides
  // it here instead of racing the page; only the CTA carries next=/jobs, and a session is never redirected.
  {
    const ctaTarget = landingCtaRedirectTarget(
      request.nextUrl,
      request.headers.get("referer"),
      hasSupabaseAuthCookie(request)
    );
    if (ctaTarget) return NextResponse.redirect(new URL(ctaTarget, request.url));
  }

  // 1a. Early access redirect: permanently redirect /early-access to /signup (HTTP 301), carrying the destination the
  // other signup entries carry. Without it a reader who asked for early access confirms their address and lands on
  // pricing without ever seeing the category step - the same lost parameter the bare hrefs had (23 Dec 2026).
  if (pathname === "/early-access" || pathname.startsWith("/early-access/")) {
    return NextResponse.redirect(new URL("/signup?next=%2Fjobs", request.url), 301);
  }

  // 1a'. Retired Dashboard: legacy /dashboard and /dashboard/* links land on Jobs, the signed-in home.
  // Corrected 13 Dec: /jobs was public when this note was written; it is now protected (owner, 13 Dec 15:04,
  // "login jaroori he"), so this redirect sends a signed-out visitor on to /login?returnTo=/jobs rather than into
  // the feed. No loop: /login is public and its own handler sends a signed-in reader on to the validated target.
  if (pathname === "/dashboard" || pathname.startsWith("/dashboard/")) {
    return NextResponse.redirect(new URL("/jobs", request.url), 301);
  }

  // 1a''. Retired features: redirect old Interview Pack and Skill What-If URLs to /jobs
  if (
    pathname.includes("/interview-pack") ||
    pathname.includes("/skill-what-if")
  ) {
    return NextResponse.redirect(new URL("/jobs", request.url), 301);
  }

  // 1a'''. Retired job detail route: /jobs/detail was a client shim that forwarded to the feed with its query
  // string. Since the app became a static export served by Cloudflare Pages it answers 308 to itself instead -
  // the response carries x-matched-path: /jobs/detail and Vary: RSC, Next-Router-State-Tree, so it is the app
  // answering, not an edge rule - and every reader who opens a job card lands on ERR_TOO_MANY_REDIRECTS.
  // Middleware is the one layer proven to redirect on this host (the interview-pack rule above does), so the
  // redirect lives here, before the app's own URL handling runs. public/_redirects is inert on this deployment.
  //
  // The query string is carried across explicitly: the shim this replaces did window.location.replace('/jobs' +
  // search), so a link to one job must arrive as /jobs?id=..., not as the generic feed with the job silently
  // gone. scripts/check-jobs-detail-route.cjs asserts exactly that against a live host.
  if (pathname === "/jobs/detail" || pathname === "/jobs/detail/") {
    return NextResponse.redirect(new URL(`/jobs${search}`, request.url), 301);
  }

  // 1a''''. Retired guest demo: /demo answers with a redirect here, before the app renders anything.
  //
  // Owner, 15 Dec: the demo belongs after sign-up, onboarding and the resume upload, so a visitor has no demo to open.
  // Main, 15 Dec: it has to be a server-side redirect - a page that redirects on mount still ships the retired demo,
  // and its persona, five-step tour and sample-profile scores flash before it leaves. 307 so the method survives.
  // A session goes to /jobs; a guest goes to /login?returnTo=/jobs, the same door every other guest uses, because the
  // owner's 13 Dec call stands: "login jaroori he", /jobs itself stays gated.
  // Reversed again on 16 Dec 2026, and this is the final answer of the day: the demo is PUBLIC. His order is view job,
  // category, demo, then signup, so a guest reaches it without an account; a session reaches it exactly as it did this
  // afternoon. What makes that safe is not this block - it is that a guest's rows come from the pinned sample and never
  // the corpus (src/lib/demo/demoSample.ts), the score is the placeholder, and the apply link is stripped before the
  // sample is stored.
  //
  // /jobs is untouched and stays login-only (owner, 13 Dec, "login jaroori he"). The demo is the only surface a guest
  // gets, and it carries no account data.
  if (gatePath === DEMO_ROUTE || gatePath === `${DEMO_ROUTE}/`) {
    const { response } = await verifyAuthenticatedRequest(request);
    return response;
  }

  // 1a''''. Every other retired /jobs/<slug> link: /jobs/:id and /jobs/* were redirect sources in
  // public/_redirects, and this host ignores that file, so #1833 closed /jobs/detail and left the rest of the
  // class open. A legacy /jobs/legacy-slug-123 link therefore dead-ends at a 404 - the same failure one path
  // over. Anything under /jobs/ that is not a route the app serves goes to the feed with its query string.
  // The interview-pack rule above stays ahead of this one, so /jobs/<slug>/interview-pack still resolves there.
  // A .html alias is deliberately not redirected here: it is an alias of a route and is gated as that route
  // (canonicalRoutePath), so it has to reach the gate below instead of being answered with a 301 to the feed.
  const retiredJobsPath = pathname.toLowerCase().endsWith(".html") ? null : retiredJobsPathRedirect(pathname);
  if (retiredJobsPath) {
    return NextResponse.redirect(new URL(`${retiredJobsPath}${search}`, request.url), 301);
  }

  // 1a-ter. The retired Resources section: /remote, /remote/<article>, /remote/<role>/titles and
  // /remote/jobs/<category> are all gone, so an old link into any of them lands on the feed.
  const retiredResourcesPath = pathname.toLowerCase().endsWith(".html")
    ? null
    : retiredResourcesPathRedirect(pathname.toLowerCase());
  if (retiredResourcesPath) {
    return NextResponse.redirect(new URL(`${retiredResourcesPath}${search}`, request.url), 301);
  }

  // 1a-quater. The retired worldwide directory: /worldwide and anything under it are gone, so an old link lands
  // on the feed rather than a 404 (owner, 29 Dec 2026: "Ye wala page hatao").
  const retiredWorldwidePath = pathname.toLowerCase().endsWith(".html")
    ? null
    : retiredWorldwidePathRedirect(pathname.toLowerCase());
  if (retiredWorldwidePath) {
    return NextResponse.redirect(new URL(`${retiredWorldwidePath}${search}`, request.url), 301);
  }

  // 1b. CSRF same-origin barrier (Backend sheet rank 60): reject mutating
  // /api requests whose Origin header names a different host. Browsers always
  // send Origin on cross-site POSTs; Origin-less requests (webhooks, cron,
  // server-to-server) carry no ambient cookies and pass through unchanged.
  if (
    isCrossSiteMutation(request.method, pathname, request.headers.get("origin"), request.headers.get("host"), {
      secFetchSite: request.headers.get("sec-fetch-site"),
      hasCookies: request.headers.has("cookie"),
      requestScheme: request.nextUrl.protocol,
    })
  ) {
    return new NextResponse(null, { status: 403 });
  }

  // 1c. Global body-size precheck (Backend sheet rank 71): reject mutating
  // /api requests whose Content-Length exceeds the global cap. Chunked
  // requests (no Content-Length) pass through to route-level caps.
  if (exceedsGlobalBodyCap(request.method, pathname, request.headers.get("content-length"))) {
    return new NextResponse(null, { status: 413 });
  }

  // 2. Server-side Admin Route & API Gate:
  // Signed-in user's email must be in the admin list AND email must be verified; otherwise 403.
  if (isAdminRouteOrApi(gatePath)) {
    const { hasValidSession, isVerifiedAdmin, signedOutNonAllowedUser } = await verifyAuthenticatedRequest(request);
    if (!hasValidSession || !isVerifiedAdmin || signedOutNonAllowedUser) {
      /* Left as it was (18 Dec 2026): the admin access matrix asserts a 403 for /admin pages and /api/admin/**, and that
         is a security contract. A bare 403 is less pretty than the styled 404 every other bad route renders, but
         changing what a security test asserts for a cosmetic gain is not a trade worth making here. The question is
         recorded in the PR body and can be decided on its own. */
      return NextResponse.json(
        { error: "Forbidden: Admin access only." },
        { status: 403 }
      );
    }
    return NextResponse.next({
      request: {
        headers: request.headers,
      },
    });
  }

  // 3. API & Netlify endpoints pass through to route handlers
  // (Handlers enforce their own specific authentication, authorization, or rate limiting)
  if (
    pathname.startsWith("/api") ||
    pathname.startsWith("/.netlify") ||
    (pathname.includes(".") && !isGatedHtmlAlias(pathname))
  ) {
    return NextResponse.next({
      request: {
        headers: request.headers,
      },
    });
  }

  // 3b. Matches setup no longer comes before payment (owner, 28 Dec 2026: "onboarding shouldn't be before payment").
  // The gate that turned a signed-in, not-yet-onboarded reader away from /pricing and sent them to setup was removed
  // on that instruction, so the funnel is signup -> category -> demo -> payment -> onboarding again, where it stood
  // from 16 Dec. The decision itself is kept in src/lib/auth/setupBeforePayment.ts, unused by this file, because it
  // holds the reasoning and this order has now changed twice in two days. Do not re-wire it without the owner's word.
  // src/lib/auth/__tests__/pricingNotDivertedToSetup.test.ts fails if the diversion comes back.

  // 4. Guest-facing public routes (/, /remote, /login, /signup, /pricing, legal pages, etc.)
  if (!isProtectedRoute(gatePath)) {
    // Password-recovery links must reach /auth/reset-password even for an already signed-in browser.
    const isPasswordRecoveryCallback =
      pathname === "/auth/callback" &&
      request.nextUrl.searchParams.has("code") &&
      request.nextUrl.searchParams.get("returnTo") === "/auth/reset-password";
    // /signup joins the two auth routes that already answer here, and the reason is the owner's own report (17 Dec
    // 2026, app chat, with a screen recording): a signed-in reader tapped a landing CTA, which carries
    // VIEW_JOBS_SIGNUP_HREF for anyone with a session (src/lib/landing/viewJobsHref.ts), and was shown the "Join
    // Career Monke" sheet. /signup was the only auth page with no server-side answer - its one signed-in check is a
    // client effect (src/app/signup/page.tsx) that runs AFTER the sheet has painted, so the sheet was up for a whole
    // session round trip and then replaced to the feed. The sheet has to be answered before it renders, which is what
    // this block already does for /login, so /signup is handled here rather than growing a second, slower copy of the
    // same rule.
    //
    // The cookie test is what keeps a guest's visit to this page exactly as it was: no cookie means no session to
    // answer for, so a guest never pays for a session verification on a marketing page. A cookie the server cannot
    // validate falls through to NextResponse.next() below and the page is served, which is also what keeps the
    // expired-session reader (and the client-side refresh that follows) working - a redirect there would be a loop.
    const isSignupForSessionHolder = pathname === "/signup" && hasSupabaseAuthCookie(request);
    if (
      (pathname === "/login" || pathname === "/auth/callback" || isSignupForSessionHolder) &&
      !isPasswordRecoveryCallback
    ) {
      const { hasValidSession, signedOutNonAllowedUser, response: authResponse, userId } =
        await verifyAuthenticatedRequest(request);
      if (hasValidSession && !signedOutNonAllowedUser) {
        let destination = getValidReturnUrl(
          request.nextUrl.searchParams.get("returnTo") || request.nextUrl.searchParams.get("return_to") || request.nextUrl.searchParams.get("next"),
          "/jobs"
        );
        let completedDestination = false;
        let paidGate: PaidGateState = "unknown";
        if (userId) {
          const adminClient = getAdminSupabaseClient();
          if (adminClient) {
            try {
              const { data: tombstone } = await adminClient
                .from("deleted_account_tombstones")
                .select("user_id")
                .eq("user_id", userId)
                .is("purged_at", null)
                .maybeSingle();
              if (tombstone?.user_id) {
                const redirect = NextResponse.redirect(new URL("/settings?tab=privacy&state=deletion_pending", request.url));
                for (const cookie of authResponse.cookies.getAll()) redirect.cookies.set(cookie);
                return redirect;
              }
            } catch {}
            const completed = await checkAccountOnboardingCompleted(adminClient, userId);
            completedDestination = completed;
            paidGate = await evaluatePaidGate(adminClient, userId);
          }
        }
        // The history of this block, because it has been inverted twice: it used to exempt the demo's PRICING visit
        // (14 Dec, sign up -> pricing -> onboarding), then exempted the demo's ONBOARDING arrival instead (14 Dec
        // evening, onboarding -> resume -> pricing), then kept both exemptions when payment moved in front of
        // onboarding (16 Dec). On 27 Dec the owner put matches setup back in front of payment ("Matches setup
        // pehele"), so the two steps keep their own guards and this chooser no longer stands in front of either:
        // an explicit setup or plans destination is left alone and its page decides.
        const [destinationPath, destinationQuery = ""] = destination.split("?");
        if (!completedDestination && destinationPath !== "/onboarding" && destinationPath !== "/pricing" &&
            !isDemoOriginTarget(destination) && !isDemoOnboardingTarget(destination) && !isDemoEntryTarget(destination)) {
          const feedParams = new URLSearchParams(destinationQuery);
          const isFeedDestination = destinationPath === "/jobs" && !feedParams.has("id") && !feedParams.has("jobId");
          destination = paidGate === "unpaid"
            ? isFeedDestination ? destination : `/start?next=${encodeURIComponent(destination)}`
            : onboardingRedirectFor(destination);
        }
        const redirect = NextResponse.redirect(new URL(destination, request.url));
        for (const cookie of authResponse.cookies.getAll()) redirect.cookies.set(cookie);
        return redirect;
      }
      if (signedOutNonAllowedUser) {
        return authResponse;
      }
    }

    return NextResponse.next();
  }

  // 4b. The feed requires a finished profile (owner call, 10 Dec). This block sits OUTSIDE the public-route branch on
// purpose: /jobs is a protected route (owner, 13 Dec: "login jaroori he"), so a gate nested inside the public-route
// branch never runs at all. It did not, after a rebase, and the behavioural test in
// src/lib/auth/__tests__/jobsOnboardingGateFailsOpen.test.ts is what caught it - keep that test green before moving
// this block again. /jobs was public when the rule was written, so a
  // guest must still reach it; an account carrying a session but no finished profile is sent back
  // to onboarding instead of being shown a feed. "unknown" (a read that failed) falls through and
  // serves the page: the owner's rule is fail open, never a 503, and a database blip must not
  // bounce finished accounts to onboarding.
  if (pathname === "/jobs" && hasSupabaseAuthCookie(request) && request.cookies.get(ONBOARDING_DONE_COOKIE)?.value !== "1") {
    const { hasValidSession, signedOutNonAllowedUser, response, userId } = await verifyAuthenticatedRequest(request);
    if (hasValidSession && !signedOutNonAllowedUser && userId) {
      const adminClient = getAdminSupabaseClient();
      if (adminClient) {
        const state = await evaluateAccountOnboarding(adminClient, userId);
        if (state === "incomplete") {
          // Owner, 16 Dec 2026: an unfinished account pays before it is onboarded, so the feed's gate
          // hands an unpaid reader to pricing and keeps onboarding for the paid one. "unknown" keeps the
          // old destination, because a failed plan read is not evidence that the reader has not paid.
          const paidGate = await evaluatePaidGate(adminClient, userId);
          // Owner, 19 Dec 2026: an unpaid reader who has not finished onboarding is not bounced any more. He asked for
          // /jobs and was sent to /start, which sends a Jobs destination straight back here - a circle that never
          // rendered a screen for him (measured 19 Dec, desktop: /jobs -> 307 /start?next=%2Fjobs -> /jobs). Onboarding
          // is not the precondition for seeing five jobs; the category is.
          //
          // So the unpaid branch splits on the category cookie and nothing else: with one, the page is served and the
          // marker below tells it to open the demo window; without one, the reader goes to the demo's own category step
          // (the page at /demo in its "category" phase) carrying /jobs as where to continue. The paid branch, the
          // completed branch, the "unknown" fall-through and the ONBOARDING_DONE_COOKIE write below are untouched.
          if (paidGate === "unpaid") {
            const pickedCategory = adoptedCategory(
              request.cookies.get(DEMO_CATEGORY_COOKIE)?.value,
              request.cookies.get(DEMO_CATEGORY_OWNER_COOKIE)?.value,
              userId
            );
            if (pickedCategory) {
              response.cookies.set(DEMO_WINDOW_COOKIE, "1", {
                path: "/",
                maxAge: DEMO_WINDOW_COOKIE_MAX_AGE_SECONDS,
                sameSite: "lax",
                httpOnly: false,
                secure: true,
              });
              return response;
            }
            const toCategoryStep = NextResponse.redirect(new URL(categoryStepHref(`${pathname}${search}`), request.url));
            for (const cookie of response.cookies.getAll()) toCategoryStep.cookies.set(cookie);
            // 29 Dec 2026: the step is about to be shown, so the browser must not carry an earlier pick and must know
            // whose answer this will be. Clearing the pick stops a stale one satisfying the gate on the next load;
            // stamping the owner files the answer against this account even when the page answers before it has
            // loaded the reader's account.
            toCategoryStep.cookies.set(DEMO_CATEGORY_COOKIE, "", { path: "/", maxAge: 0, sameSite: "lax", httpOnly: false, secure: true });
            if (userId) {
              toCategoryStep.cookies.set(DEMO_CATEGORY_OWNER_COOKIE, userId, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax", httpOnly: false, secure: true });
            }
            return toCategoryStep;
          }
          const gateDestination = onboardingRedirectFor(`${pathname}${search}`);
          const redirect = NextResponse.redirect(new URL(gateDestination, request.url));
          for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
          return redirect;
        }
        if (state === "unknown") {
          // The read failed, so the gate cannot answer and the page is served (fail open, owner's rule 10 Dec). It is
          // reported here, at the point the gate already knows the answer is "unknown", so this outcome is counted
          // separately from a deploy that has no service-role client. Reporting only; the response is unchanged.
          reportOnboardingGateOpen(request, "read-failed");
        }
        if (state === "completed") {
          // The resume half of the same gate (owner, 12 Dec: "Resume ko mandatory kardo"). A finished profile with no
          // readable resume is a feed with nothing to score, and the Finish dialog that used to be the only thing
          // asking is client-side - typing /jobs walked straight past it. "unknown" and "unconfigured" fail open,
          // like every other read in this block.
          const resumeState = await evaluateResumeGate(adminClient, userId);
          if (resumeState === "missing") {
            const toResumeStep = NextResponse.redirect(
              new URL(resumeStepRedirectFor(`${pathname}${search}`), request.url)
            );
            for (const cookie of response.cookies.getAll()) toResumeStep.cookies.set(cookie);
            return toResumeStep;
          }
          if (resumeState === "present") {
            // The category is a browser cookie, not a fact on the account (owner, 29 Dec 2026: "In the sign in page if
            // the user have signup not signed in then usko b catagory select karaoo .. okk kuch aur gadbad mat
            // kardena"). So a reader who signed up on another device - or whose cookie is gone - reaches the feed with
            // no category at all, and the gate never asked, because it only looked at onboarding and the resume. A
            // completed account with a readable resume and no category cookie is sent to the same step the unpaid
            // branch uses; nothing else about the flow changes, and a reader who has the cookie is served as before.
            //
            // Asked before the pass is cached, so the gate keeps asking until the category exists: the cookie below
            // is what skips this block for a day, and setting it on a reader with no category would be the one way
            // this step could be skipped for good.
            const cookieCategory = adoptedCategory(
              request.cookies.get(DEMO_CATEGORY_COOKIE)?.value,
              request.cookies.get(DEMO_CATEGORY_OWNER_COOKIE)?.value,
              userId
            );
            // An account that told us exactly one category has answered, so it is never prompted (29 Dec 2026). The
            // answer is seeded into the cookie - the cookie stays the record, there is no account column - and the page
            // is served. A list of several says nothing about which feed the reader wants, and guessing one would be
            // inventing an answer, so those readers still get the step. Nothing here writes the account.
            const accountCategory = cookieCategory ? "" : await readAccountCategory(adminClient, userId);
            if (accountCategory) {
              response.cookies.set(DEMO_CATEGORY_COOKIE, accountCategory, {
                path: "/",
                maxAge: 60 * 60 * 24 * 365,
                sameSite: "lax",
                httpOnly: false,
                secure: true,
              });
              response.cookies.set(DEMO_CATEGORY_OWNER_COOKIE, userId, {
                path: "/",
                maxAge: 60 * 60 * 24 * 365,
                sameSite: "lax",
                httpOnly: false,
                secure: true,
              });
            }
            if (!cookieCategory && !accountCategory) {
              const toCategoryStep = NextResponse.redirect(new URL(categoryStepHref(`${pathname}${search}`), request.url));
              for (const cookie of response.cookies.getAll()) toCategoryStep.cookies.set(cookie);
            // 29 Dec 2026: the step is about to be shown, so the browser must not carry an earlier pick and must know
            // whose answer this will be. Clearing the pick stops a stale one satisfying the gate on the next load;
            // stamping the owner files the answer against this account even when the page answers before it has
            // loaded the reader's account.
            toCategoryStep.cookies.set(DEMO_CATEGORY_COOKIE, "", { path: "/", maxAge: 0, sameSite: "lax", httpOnly: false, secure: true });
            if (userId) {
              toCategoryStep.cookies.set(DEMO_CATEGORY_OWNER_COOKIE, userId, { path: "/", maxAge: 60 * 60 * 24 * 365, sameSite: "lax", httpOnly: false, secure: true });
            }
              return toCategoryStep;
            }
            // Only a verified answer is cached. The cookie skips this whole gate for a day, so caching one whose resume
            // read failed would let that failure stand for 24 hours; a reader is never blocked by the miss, they just
            // get the gate asked again on the next load.
            response.cookies.set(ONBOARDING_DONE_COOKIE, "1", {
              path: "/",
              maxAge: 60 * 60 * 24,
              sameSite: "lax",
              httpOnly: true,
              secure: true,
            });
          }
        }
        return response;
      }
      // No service-role client: the gate cannot run at all, so this is a deploy fault rather than a reader state.
      // The page is still served (fail open, exactly as for a failed read), but this case reports an error event -
      // a deploy that cannot gate must be loud, not quiet. See lib/auth/onboardingGateConfig.ts.
      reportOnboardingGateOpen(request, "unconfigured");
    }
  }

  // 4a. Onboarding route guard: authenticated users who already completed onboarding
  // must never see onboarding questions again; redirect them server-side to /jobs.
  if (pathname === "/onboarding") {
    const { hasValidSession, signedOutNonAllowedUser, response, userId } =
      await verifyAuthenticatedRequest(request);
    if (!hasValidSession || signedOutNonAllowedUser) {
      const loginUrl = new URL("/login", request.url);
      const next = getValidReturnUrl(request.nextUrl.searchParams.get("next"), "/jobs");
      // Owner, 18 Dec: this route's own query can carry the demo funnel's resume requirement, and rebuilding the
      // returnTo from `next` alone dropped it - so a demo sign-up who signed in mid-funnel reached onboarding with no
      // requirement, and the screen meant to demand a resume let them through without one. Carried only for that
      // arrival and only that parameter; the destination is still the validated `next`.
      const isDemoArrival = isDemoOnboardingTarget(`${pathname}${request.nextUrl.search}`);
      loginUrl.searchParams.set(
        "returnTo",
        isDemoArrival
          ? `/onboarding?${DEMO_REQUIRE_RESUME_PARAM}=${DEMO_REQUIRE_RESUME_VALUE}&next=${encodeURIComponent(next)}`
          : `/onboarding?next=${encodeURIComponent(next)}`
      );
      const redirect = NextResponse.redirect(loginUrl);
      for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
      return redirect;
    }
    if (userId) {
      const adminClient = getAdminSupabaseClient();
      if (adminClient) {
        try {
          const { data: tombstone } = await adminClient
            .from("deleted_account_tombstones")
            .select("user_id")
            .eq("user_id", userId)
            .is("purged_at", null)
            .maybeSingle();
          if (tombstone?.user_id) {
            const redirect = NextResponse.redirect(new URL("/settings?tab=privacy&state=deletion_pending", request.url));
            for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
            return redirect;
          }
        } catch {}
      }
      const modeParam = request.nextUrl.searchParams.get("mode") || request.nextUrl.searchParams.get("edit");
      const isEditMode = modeParam === "edit" || modeParam === "true";
      if (!isEditMode) {
        if (adminClient) {
          // A paid repair or checkout must reach the form even with legacy completion signals.
          if (request.nextUrl.searchParams.get("paidSetup") === "1" &&
              await evaluatePaidGate(adminClient, userId) === "paid") return response;
          const completed = await checkAccountOnboardingCompleted(adminClient, userId);
          if (completed) {
            // ...unless the account has no readable resume. The feed gate sends that reader here, so redirecting
            // them straight back to /jobs would be a circle with no screen in it - the same defect the unpaid
            // /jobs arrival had on 19 Dec. A resume the read could not confirm ("unknown") keeps the old answer.
            const resumeState = await evaluateResumeGate(adminClient, userId);
            if (resumeState === "missing") {
              return response;
            }
            const destination = getValidReturnUrl(request.nextUrl.searchParams.get("next"), "/jobs");
            const redirect = NextResponse.redirect(new URL(destination, request.url));
            for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
            // The feed says that it replaced the setup page (row 407). The page reads this, so it is not httpOnly.
            if (replacedByFeed(destination)) {
              redirect.cookies.set(ONBOARDING_REPLACED_COOKIE, "1", { path: "/", maxAge: ONBOARDING_REPLACED_MAX_AGE_SECONDS, sameSite: "lax", secure: true });
            }
            return redirect;
          }
          // Matches setup comes before payment (owner, 27 Dec 2026), so an unfinished Free reader may enter setup
          // instead of being turned away to the paywall. The arrival is handed on to the plans page rather than
          // dropped: `next` becomes /pricing?next=<the destination the reader actually asked for>, and Finish is what
          // takes them there. An arrival already pointing at the plans page is left alone, so this cannot nest.
          const paidGate = await evaluatePaidGate(adminClient, userId);
          if (paidGate === "unpaid") {
            const arrival = setupArrivalSearch(search);
            // An arrival that already names the plans page comes back unchanged, and redirecting to it would be the
            // same URL again: a loop with no screen in it. The page is what this reader needs, so it is served.
            if (arrival && arrival !== search.replace(/^\?/, "")) {
              const redirect = NextResponse.redirect(new URL(`${pathname}?${arrival}`, request.url));
              for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
              return redirect;
            }
          }
        }
      }
    }
    return response;
  }

  // 5. Protected pages require an active session
  const { hasValidSession, signedOutNonAllowedUser, response, userId: protectedUserId } = await verifyAuthenticatedRequest(request);
  if (hasValidSession && !signedOutNonAllowedUser) {
    // The pending-deletion tombstone is checked on EVERY protected page, not only on /login and /onboarding where it
    // lived until now. That gap meant an account that had asked for deletion could still browse /jobs, /resume,
    // /tracker, /profile, /radar, /settings and /applications for as long as its session lasted - the one thing the
    // tombstone exists to prevent. Found on 14 Dec while reviewing where the post-auth rule could land a reader.
    if (protectedUserId) {
      const adminClient = getAdminSupabaseClient();
      if (adminClient) {
        try {
          const { data: tombstone } = await adminClient
            .from("deleted_account_tombstones")
            .select("user_id")
            .eq("user_id", protectedUserId)
            .is("purged_at", null)
            .maybeSingle();
          if (tombstone?.user_id) {
            const redirect = NextResponse.redirect(new URL("/settings?tab=privacy&state=deletion_pending", request.url));
            for (const cookie of response.cookies.getAll()) redirect.cookies.set(cookie);
            return redirect;
          }
        } catch {}
      }
    }
    return response;
  }

  const returnTo = `${pathname}${search}`;
  const loginUrl = new URL("/login", request.url);
  loginUrl.searchParams.set("returnTo", returnTo);

  const redirectResponse = NextResponse.redirect(loginUrl);
  for (const cookie of response.cookies.getAll()) {
    redirectResponse.cookies.set(cookie);
  }

  return redirectResponse;
}

export const config = {
  matcher: [
    // `e/` is the PostHog reverse proxy on our own origin. It is excluded because these requests carry our session
    // cookies (same origin) and would otherwise pay a Supabase auth round trip plus rate limiting on every analytics
    // event, session-recording chunk and flag poll - and a rate limit on the proxy would drop analytics silently.
    "/((?!_next/static|_next/image|favicon.ico|e/|data/ne_110m_land\\.json|.*\\.(?:svg|png|jpg|jpeg|gif|webp|ico|txt|xml)$).*)",
  ],
};

// ============================================================================
// Correlation / request IDs (audit BE #25)
// Every request gets an x-request-id: a well-formed inbound id is honored
// (so edge logs and client error reports join up), anything else is replaced
// with a fresh UUID. The id is set on the request headers handed to route
// handlers and echoed on the response.
// ============================================================================
export const REQUEST_ID_HEADER = "x-request-id";

const REQUEST_ID_PATTERN = /^[A-Za-z0-9_-]{8,128}$/;

export function resolveRequestId(request: NextRequest): string {
  const incoming = request.headers.get(REQUEST_ID_HEADER);
  if (incoming && REQUEST_ID_PATTERN.test(incoming)) {
    return incoming;
  }
  return crypto.randomUUID();
}

/**
 * How long the middleware's own work may take before the document is served anyway.
 *
 * The middleware awaits Supabase on every protected document: `auth.getUser()` for the cookie path, and on /jobs,
 * /start, /login and /onboarding the onboarding read and the paid gate as well. None of them had a timeout, so any
 * stall held the document request open indefinitely - and while a document request is open the browser keeps painting
 * the page it already had. That is how a reader arriving from /start sat on its loading screen forever on 18 Dec
 * (owner, from his phone): the client page had its own 15s deadline and had already routed, and the spinner on screen
 * was the last document that had committed.
 *
 * 2500ms is more than an order of magnitude above the healthy cost of an edge auth verify (tens to low hundreds of ms),
 * so it cannot fire on a working connection; it exists to catch the case that never answers. It fails OPEN - the
 * document is served - because the alternative is a spinner, and because every check it replaces already fails open on
 * error ("a failed entitlement read falls through", middlewareImpl's own words). Authorization does not move: the
 * routes still verify the session server-side, and the pages still read their own data behind it.
 */
export const MIDDLEWARE_DEADLINE_MS = 2500;

/** The document, served without the middleware's checks. Same shape as a pass-through. */
function servedWithoutChecks(request: NextRequest): NextResponse {
  return NextResponse.next({ request: { headers: request.headers } });
}

/**
 * `work`, or the un-gated document once the deadline passes - whichever comes first.
 *
 * Exported for its own test: a hang here is invisible from outside (the request simply never finishes), so the bound
 * needs to be provable without a stalled network.
 */
export async function withinMiddlewareDeadline(
  work: Promise<NextResponse>,
  request: NextRequest,
  deadlineMs: number = MIDDLEWARE_DEADLINE_MS,
): Promise<NextResponse> {
  // A late rejection after the deadline won must not surface as an unhandled rejection.
  work.catch(() => {});
  const startedAt = Date.now();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      work,
      new Promise<NextResponse>((resolve) => {
        timer = setTimeout(() => {
          try {
            // Route and elapsed, because a deadline that trips silently is a defect hiding itself: the next occurrence
            // has to be learnable from the logs rather than from a reader photographing a spinner. No query string -
            // a destination can carry a job id.
            log.warn("middleware deadline exceeded; serving the document without the gate", {
              pathname: request.nextUrl.pathname,
              elapsedMs: Date.now() - startedAt,
              deadlineMs,
            });
          } catch {
            // Telemetry never changes the response.
          }
          resolve(servedWithoutChecks(request));
        }, deadlineMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

export async function middleware(request: NextRequest) {
  const requestId = resolveRequestId(request);
  // The one layer on this path with no mark of its own: everything here happens before the route handler starts, so
  // its cost is invisible in the route's Server-Timing. Measured here and handed to the route as a request header,
  // which the route publishes as `middleware;dur=..;desc="pre-handler"`.
  const stopMiddleware = startTiming();
  let response = await withinMiddlewareDeadline(middlewareImpl(request), request);
  const middlewareMs = stopMiddleware();

  /* The completion cookie is an optimisation for this browser, never a fact about it (29 Dec 2026). It is httpOnly, so
     a client-side sign-out cannot clear it, and it used to outlive the session that earned it: on a shared machine - a
     cyber cafe, a college lab, a friend's laptop, which is how a lot of readers first see this site - the next account
     to sign in inherited the previous reader's "finished setup" and skipped the very gates the cookie exists to speed
     up. It is cleared here, on the one path every response passes through, for the two ways a different person comes to
     own this browser: a request with no session at all (sign-out, an expired session, an abandoned tab) and the sign-in
     doors themselves, which is where a second account begins. The account's saved state stays the truth: whenever the
     cookie is absent the gate reads the account again, so a lost cookie costs a read and never a skipped check. */
  const noSession = !hasSupabaseAuthCookie(request);
  const entryPath = request.nextUrl.pathname;
  // 29 Dec 2026: /auth/callback is a door too. A Google sign-in comes back through it and never passes /login or
  // /signup, so a browser that already carried these cookies reached /jobs with them intact and the gate was skipped
  // for the rest of their life.
  const atSignInDoor =
    entryPath === "/login" || entryPath === "/signup" || entryPath === "/auth/callback";
  if (noSession || atSignInDoor) {
    for (const name of [ONBOARDING_DONE_COOKIE, DEMO_CATEGORY_COOKIE, DEMO_CATEGORY_OWNER_COOKIE]) {
      if (!request.cookies.get(name)) continue;
      response.cookies.set(name, "", {
        path: "/",
        maxAge: 0,
        sameSite: "lax",
        httpOnly: true,
        secure: true,
      });
    }
  }

  // Propagate x-request-id to downstream route handlers using Next's supported
  // NextResponse.next({ request: { headers } }) mechanism without constructing
  // `new NextRequest(request, ...)` (which consumes non-GET bodies in Cloudflare Workers
  // and triggers @cloudflare/next-on-pages error 1101 on POST/PUT/PATCH/DELETE).
  // Rebuilding from all non-internal request headers preserves every header expected
  // by Next's resolve-routes.js (which deletes incoming headers absent from
  // x-middleware-override-headers) as well as Cloudflare's routes-matcher.ts.
  if (response.headers.get("x-middleware-next") === "1") {
    const scopedHeaders = new Headers(request.headers);
    for (const key of Array.from(scopedHeaders.keys())) {
      if (key.toLowerCase().startsWith("x-middleware-")) {
        scopedHeaders.delete(key);
      }
    }

    const existingOverrides = response.headers.get("x-middleware-override-headers");
    if (existingOverrides) {
      for (const rawKey of existingOverrides.split(",")) {
        const key = rawKey.trim().toLowerCase();
        if (!key || key.startsWith("x-middleware-")) continue;
        const overrideValue = response.headers.get(`x-middleware-request-${key}`);
        if (overrideValue !== null) {
          scopedHeaders.set(key, overrideValue);
        } else {
          scopedHeaders.delete(key);
        }
      }
    }

    scopedHeaders.set(REQUEST_ID_HEADER, requestId);
    scopedHeaders.set(MIDDLEWARE_TIMING_HEADER, String(middlewareMs));

    const responseHeaders = new Headers(response.headers);
    for (const key of Array.from(responseHeaders.keys())) {
      const lower = key.toLowerCase();
      if (lower === "x-middleware-override-headers" || lower.startsWith("x-middleware-request-")) {
        responseHeaders.delete(key);
      }
    }

    response = NextResponse.next({
      headers: responseHeaders,
      request: {
        headers: scopedHeaders,
      },
    });
  }

  response.headers.set(REQUEST_ID_HEADER, requestId);
  // Pages had no reader for the middleware's own cost (the API routes republish x-cm-mw-ms themselves), so a page's
  // Server-Timing is the only place it can be seen from outside. Appended, never replaced, and never duplicated.
  //
  // PAGE RESPONSES ONLY, and that is a correctness rule rather than a tidiness one (keeper, 18 Dec). On an API route that
  // publishes no timing of its own, a middleware mark here would be the only Server-Timing on the response, and a reader
  // would take it for the request's whole cost. A header that lies on some routes is worse than no header, and this
  // change exists to make request cost trustworthy. The jobs routes only escaped because they overwrite the header
  // themselves, which is luck rather than design.
  if (!new URL(request.url).pathname.startsWith("/api/")) {
    response.headers.set(
      "Server-Timing",
      withMiddlewareTiming(response.headers.get("Server-Timing"), middlewareMs)
    );
  }
  return withInternalSessionMarker(request, response);
}

/**
 * Internal-traffic marker (owner, 17 Dec). Our QA lanes browse signed out - landing, /pricing, the paywall,
 * /signup, /demo - where nothing identifies them to PostHog, so their traffic was counted as customers'.
 * A lane opens any page once with `?cm_internal=1` and this sets a first-party cookie the client reads
 * (src/lib/analytics/internalSession.ts) to flag the whole session.
 *
 * Exactly one thing: no parameter, the response is the one this middleware already built, untouched - no cookie,
 * no header, no redirect changed. The parameter itself is not stripped from the URL.
 */
export const INTERNAL_SESSION_COOKIE = "cm_internal";

export function withInternalSessionMarker(
  request: NextRequest,
  response: NextResponse
): NextResponse {
  try {
    if (new URL(request.url).searchParams.get(INTERNAL_SESSION_COOKIE) !== "1") return response;
    response.cookies.set(INTERNAL_SESSION_COOKIE, "1", {
      path: "/",
      maxAge: 60 * 60 * 24 * 365,
      sameSite: "lax",
      // Readable by the browser on purpose: it carries no secret, and the client has to see it to flag the session.
      httpOnly: false,
      secure: true,
    });
  } catch {
    // A marker must never change or break a response.
  }
  return response;
}
