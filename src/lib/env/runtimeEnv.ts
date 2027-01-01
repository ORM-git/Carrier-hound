/**
 * Read an environment value the way a Cloudflare Pages request can actually see it.
 *
 * A Pages secret is not in `process.env`: only variables declared in the build environment are, and a secret is not one
 * of them. Server code that reads `process.env` alone therefore works locally and reports the variable missing in
 * production - which is what /api/ticker did 111 times while still answering 200 from its fallback, and what the
 * billing order route did before #649.
 *
 * This module is deliberately dependency-free: a route that needs one variable should not pull the AI handler in to
 * read it. `getRuntimeEnv` in `lib/ai/serviceHandler` answers the same question for callers that already import it.
 */
export function readRuntimeEnv(key: string, envOverrides?: Record<string, any>): string | undefined {
  if (envOverrides && typeof envOverrides[key] === "string" && envOverrides[key].trim()) {
    return envOverrides[key].trim();
  }
  try {
    const fromProcess = typeof process !== "undefined" ? process.env?.[key] : undefined;
    if (typeof fromProcess === "string" && fromProcess.trim()) return fromProcess.trim();
  } catch {}
  try {
    const ctx = (globalThis as any)[Symbol.for("__cloudflare-request-context__")];
    if (typeof ctx?.env?.[key] === "string" && ctx.env[key].trim()) return ctx.env[key].trim();
  } catch {}
  try {
    const env = (globalThis as any)[Symbol.for("__cloudflare-env__")];
    if (typeof env?.[key] === "string" && env[key].trim()) return env[key].trim();
  } catch {}
  return undefined;
}
