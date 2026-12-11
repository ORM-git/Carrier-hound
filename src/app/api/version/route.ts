import { NextResponse } from "next/server";

export const runtime = "edge";

/**
 * Build identity for live verification: the commit this deployment was built from, and when it was built.
 *
 * Exposes nothing but the commit sha and a build timestamp. Both are null on a build that carries neither
 * (local, preview, or a build where the variable was absent), so a missing value degrades instead of throwing.
 *
 * The values are inlined at build time by `env` in next.config.mjs: CF_PAGES_COMMIT_SHA exists only in the build
 * environment, so reading it here at request time would return nothing on Cloudflare.
 */
const NO_CACHE_HEADERS = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store, no-cache, must-revalidate",
};

export async function GET() {
  const commit = (process.env.NEXT_PUBLIC_CM_COMMIT || "").trim() || null;
  const builtAt = (process.env.NEXT_PUBLIC_CM_BUILT_AT || "").trim() || null;
  return new NextResponse(JSON.stringify({ commit, builtAt }), { status: 200, headers: NO_CACHE_HEADERS });
}

export async function HEAD() {
  return new NextResponse(null, { status: 200, headers: NO_CACHE_HEADERS });
}
