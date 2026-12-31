import { createHash } from "node:crypto";
import { withSentryConfig } from "@sentry/nextjs/config";

// On Cloudflare Pages (@cloudflare/next-on-pages / Vercel CLI), omit `output: "export"`
// so Next.js builds the Edge server route handlers into .vercel/output/functions.
// On Netlify (NETLIFY=true) or default local builds, keep `output: "export"`
// so Netlify's publish="out" build is 100% unaffected.
const isCloudflareBuild =
  process.env.CF_PAGES?.trim() === "1" ||
  process.env.NEXT_ON_PAGES?.trim() === "1" ||
  process.env.VERCEL?.trim() === "1";

const isProduction = process.env.NODE_ENV === "production";
const requiredEnv = [
  "NEXT_PUBLIC_SUPABASE_URL",
  "NEXT_PUBLIC_SUPABASE_ANON_KEY",
];

for (const envVar of requiredEnv) {
  if (!process.env[envVar]) {
    if (isProduction) {
      throw new Error(
        `[Production Build Error] Missing required environment variable: ${envVar}. Set it in your hosting provider's production environment variables.`
      );
    } else {
      console.warn(
        `[Build Warning] Missing ${envVar}. Non-production build (NODE_ENV=${process.env.NODE_ENV || "unset"}); continuing build.`
      );
    }
  }
}

/** @type {import('next').NextConfig} */
const nextConfig = {
  ...(isCloudflareBuild ? {} : { output: "export" }),
  reactStrictMode: true,
  // Build identity (owner, 11 Dec): which commit this deployment was built from, so a live check can name it.
  // CF_PAGES_COMMIT_SHA exists only in the build environment, so it must be inlined HERE at build time; reading it
  // in a route handler or server component at request time returns nothing on Cloudflare. Empty when absent, so
  // local builds and previews are unaffected.
  //
  // What leaves the server is CM_BUILD_ID: the first 12 hex of sha256(commit). It identifies a deployment for the
  // deploy check without publishing the source revision of every build to anyone who opens the page source.
  env: {
    NEXT_PUBLIC_CM_COMMIT: process.env.CF_PAGES_COMMIT_SHA || "",
    NEXT_PUBLIC_CM_BUILD_ID: (process.env.CF_PAGES_COMMIT_SHA || "").trim()
      ? createHash("sha256").update((process.env.CF_PAGES_COMMIT_SHA || "").trim()).digest("hex").slice(0, 12)
      : "",
    NEXT_PUBLIC_CM_BUILT_AT: new Date().toISOString(),
  },
  // Browser source maps are generated so the Sentry build plugin can upload them (31 Dec 2026). The plugin
  // deletes them from the build output after upload (sourcemaps.deleteSourcemapsAfterUpload), so nothing
  // becomes public and scripts/check-public-sourcemaps.mjs still passes.
  productionBrowserSourceMaps: true,
  images: {
    domains: [],
    unoptimized: true,
  },
  experimental: {
    instrumentationHook: false,
  },
};

export default withSentryConfig(nextConfig, {
  org: "olive-ridley-media",
  project: "careermonke",
  silent: true,
  widenClientFileUpload: true,
  sourcemaps: { deleteSourcemapsAfterUpload: true },
  disableLogger: true,
  // Disable automatic server/edge handler instrumentation to prevent
  // duplicate webpack module identifier collisions under @cloudflare/next-on-pages.
  // @sentry/nextjs 11 reads these only under `webpack`; at the top level they are ignored.
  webpack: {
    autoInstrumentServerFunctions: false,
    autoInstrumentMiddleware: false,
    autoInstrumentAppDirectory: false,
  },
});
