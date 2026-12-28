/**
 * A slow rate-limit store must not tell a new reader they upload too much (main, 28 Dec 2026).
 *
 * All three of the onboarding resume route's counters were strict with no budget and no fallback, and
 * `decideUploadAdmission` reads a counter's `allowed` as the account's own ceiling. So a store that could not answer
 * had a FIRST-EVER upload answered `429 "Too many uploads. Please try again later."` - a lie to a new user on their
 * first action, and the same class as the null-embed finding: an absence of an answer read as an answer.
 *
 * These cells pin the composed behaviour: the fallback admits a first upload, still refuses at the counter's ceiling,
 * and an unavailable counter never reaches the reader as a ceiling.
 */
import { describe, it, expect, vi, beforeEach, beforeAll } from "vitest";
import { readFileSync } from "node:fs";

vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    auth: { getUser: async () => ({ data: { user: null }, error: null }) },
    from: () => ({ select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: null, error: null }) }) }) }),
    rpc: async () => { throw new Error("store is down"); },
  }),
}));

import {
  UPLOAD_LIMITS,
  uploadRateLimitOptions,
  uploadLimitRpcTimeoutMs,
  _resetUploadRateLimitStores,
} from "@/lib/onboarding/uploadRateLimit";
import { decideUploadAdmission } from "@/lib/onboarding/uploadAdmission";
import { checkSharedRateLimitStrict } from "@/lib/api/sharedRateLimit";
import { AI_LIMIT_RPC_TIMEOUT_MS_DEFAULT } from "@/lib/ai/serviceHandler";

const USER_KEY = "onboarding_resume:user:u-new";
const IP_KEY = "onboarding_resume:ip:1.2.3.4";

beforeAll(() => {
  Object.assign(process.env, {
    NEXT_PUBLIC_SUPABASE_URL: "https://fake.supabase.co",
    SUPABASE_SERVICE_ROLE_KEY: "service-role-fake",
  });
});
beforeEach(() => { _resetUploadRateLimitStores(); });

const ask = (kind: "user" | "ip" | "ipFirst", key: string) =>
  checkSharedRateLimitStrict(key, UPLOAD_LIMITS[kind].maxRequests, UPLOAD_LIMITS[kind].windowSeconds, uploadRateLimitOptions({}, kind, key));

describe("an outage is not the account's ceiling", () => {
  it("carries the opt-in, the shared numbers and a budget on every one of the three limits", () => {
    for (const kind of ["user", "ip", "ipFirst"] as const) {
      const o = uploadRateLimitOptions({}, kind, `${kind}-key`);
      expect(o.onStoreUnavailable, kind).toBe("use_local_counter");
      expect(typeof o.localCounter, kind).toBe("function");
      // The 250 ms shared default is smaller than the RPC it times; the budget travels with the call.
      expect(o.timeoutMs, kind).toBe(AI_LIMIT_RPC_TIMEOUT_MS_DEFAULT);
    }
    expect(UPLOAD_LIMITS.user).toEqual({ maxRequests: 10, windowSeconds: 3600 });
    expect(UPLOAD_LIMITS.ip).toEqual({ maxRequests: 30, windowSeconds: 3600 });
    expect(UPLOAD_LIMITS.ipFirst).toEqual({ maxRequests: 60, windowSeconds: 3600 });
  });

  it("admits a first upload while the store cannot answer", async () => {
    const user = await ask("user", USER_KEY);
    const ip = await ask("ip", IP_KEY);
    const admission = decideUploadAdmission({ user, ip });
    // Red before the fix: user.allowed false with source "unavailable" -> reason "user" -> 429 "Too many uploads".
    expect(admission, JSON.stringify({ user, ip, admission })).toEqual({ allowed: true, retryAfter: 0, reason: "ok" });
  });

  it("still refuses at the account's own ceiling - a fallback is not an unmetered allow", async () => {
    for (let i = 0; i < UPLOAD_LIMITS.user.maxRequests; i += 1) await ask("user", USER_KEY);
    const user = await ask("user", USER_KEY);
    expect(user.allowed).toBe(false);
    expect(user.source).not.toBe("unavailable");
    const admission = decideUploadAdmission({ user, ip: { allowed: true, retryAfter: 0, currentCount: 1 } });
    expect(admission.allowed).toBe(false);
    expect(admission.reason).toBe("user");
  });

  it("reports an unavailable counter as a store problem, never as the reader's ceiling", () => {
    // The no-client path still reports "unavailable" before any fallback runs; the route answers its existing 503 for
    // this, and the point of the cell is that it can never become `reason: "user"` again.
    const admission = decideUploadAdmission({
      user: { allowed: false, retryAfter: 30, currentCount: 0, source: "unavailable" },
      ip: { allowed: true, retryAfter: 0, currentCount: 1 },
    });
    expect(admission).toEqual({ allowed: false, retryAfter: 30, reason: "store" });
  });

  it("and the strict default is still fail-closed for a caller that does not opt in", async () => {
    const strict = await checkSharedRateLimitStrict("guard:upload", 10, 3600, { timeoutMs: 50 });
    expect(strict.allowed).toBe(false);
    expect(strict.source).toBe("unavailable");
  });

  it("waits the AI path's budget by default, overridable per deployment", () => {
    expect(uploadLimitRpcTimeoutMs(undefined)).toBe(AI_LIMIT_RPC_TIMEOUT_MS_DEFAULT);
    expect(uploadLimitRpcTimeoutMs({ UPLOAD_LIMIT_RPC_TIMEOUT_MS: "3000" })).toBe(3000);
    expect(uploadLimitRpcTimeoutMs({ AI_LIMIT_RPC_TIMEOUT_MS: "2500" })).toBe(2500);
  });

  it("and the route file exports only what the framework knows", () => {
    // Read from the source, not by importing the module: this route pulls `@cloudflare/next-on-pages` at module scope,
    // which needs `server-only` and cannot load here. The rule being pinned is about the file's export surface, and
    // Next.js enforces it at BUILD time - which is how the order card went red in CI with every unit cell green.
    const src = readFileSync("src/app/api/onboarding/resume/route.ts", "utf8");
    const allowed = new Set(["GET", "POST", "PUT", "PATCH", "DELETE", "HEAD", "OPTIONS", "runtime", "dynamic", "revalidate", "fetchCache", "preferredRegion", "maxDuration"]);
    const exported = Array.from(src.matchAll(/^export\s+(?:const|let|function|async function|class)\s+([A-Za-z0-9_]+)/gm)).map((m) => m[1]);
    expect(exported.filter((name) => !allowed.has(name)), "a route file may only export what Next.js knows").toEqual([]);
  });
});
