/**
 * The brand mark's public URL.
 *
 * `/icon.png` is a fixed path and Cloudflare Pages serves fixed paths with
 * `cache-control: public, max-age=31536000, immutable`, so new artwork behind the same
 * path stays invisible for up to a year: on 12 Dec 2026 the bare `/icon.png` still
 * returned the 29,348-byte pre-rebrand mark from the edge while every `?query` variant
 * returned the new 215,355-byte mark from the origin. A manual purge is a step nobody
 * remembers, so the URL carries a content-derived version instead.
 *
 * The version is the first 10 hex characters of the icon file's SHA-256, computed at
 * build time in next.config.mjs (see scripts/brand-icon-version.mjs). It is derived
 * from the bytes, never hand-maintained, so it cannot be forgotten when the artwork
 * changes.
 *
 * Use this everywhere the mark is requested by URL. The app-directory icon links
 * (src/app/icon.png, src/app/apple-icon.png) are emitted by Next with their own hashes
 * and are already versioned; this covers the places Next does not reach, such as
 * <BrandIcon> and the Razorpay checkout image.
 */
export const BRAND_ICON_VERSION = process.env.NEXT_PUBLIC_BRAND_ICON_VERSION || "dev";

export function brandIconSrc(version: string = BRAND_ICON_VERSION): string {
  return `/icon.png?v=${version}`;
}

export const BRAND_ICON_SRC = brandIconSrc();
