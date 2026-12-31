import { NextResponse } from "next/server";

// CI probe 31 Dec 2026: comment-only line so the path filter runs both vitest shards at main's tree.

export const runtime = "edge";

/**
 * Build identity for live verification.
 *
 * Returns the commit this deployment was built from, its build time, and `buildId`: the first
 * 12 hex of sha256(commit).
 *
 * The commit stays public on purpose. It is the only value that lets a check answer "is this
 * actually deployed" without holding a credential, and a commit sha is not a secret: the
 * repository is public, so a deployment maps to a revision regardless. `buildId` sits beside it
 * as a short, stable handle for the same fact, so a check can compare twelve characters instead
 * of forty.
 *
 * This endpoint is the only place that answers "which build is this". The page no longer stamps
 * a build marker into its markup: two copies of one fact are how copies drift, and a stale cached
 * page was already one of the ways this went wrong tonight.
 *
 *   curl -s https://careermonke.com/api/version   -> { commit, buildId, builtAt }
 *   sha256(commit) first 12 == buildId, always
 *
 * All three are null on a build that carries no identity (local, preview, or a build where the
 * variable was absent), so a missing value degrades instead of throwing.
 *
 * The values are inlined at build time by `env` in next.config.mjs: CF_PAGES_COMMIT_SHA exists only in the build
 * environment, so reading it here at request time would return nothing on Cloudflare.
 */
const NO_CACHE_HEADERS = {
  "Content-Type": "application/json",
  "Cache-Control": "no-store, no-cache, must-revalidate",
};

const BUILD_ID_HEX_CHARS = 12;

/** First 12 hex characters of sha256(value), or null when there is no value to hash. */
async function buildIdFor(value: string | null): Promise<string | null> {
  if (!value) return null;
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value));
  return Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("")
    .slice(0, BUILD_ID_HEX_CHARS);
}

export async function GET() {
  const commit = (process.env.NEXT_PUBLIC_CM_COMMIT || "").trim() || null;
  const builtAt = (process.env.NEXT_PUBLIC_CM_BUILT_AT || "").trim() || null;
  const buildId = (process.env.NEXT_PUBLIC_CM_BUILD_ID || "").trim() || (await buildIdFor(commit));
  return new NextResponse(JSON.stringify({ commit, buildId, builtAt }), { status: 200, headers: NO_CACHE_HEADERS });
}

export async function HEAD() {
  return new NextResponse(null, { status: 200, headers: NO_CACHE_HEADERS });
}
