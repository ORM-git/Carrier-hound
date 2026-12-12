import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";

// The brand mark the app serves as /icon.png. Kept in one place so the build, the
// runtime URL builder and the tests all agree on which file the version describes.
export const BRAND_ICON_PATH = fileURLToPath(new URL("../src/app/icon.png", import.meta.url));

/**
 * Content-derived version for the brand icon URL.
 *
 * A fixed path like /icon.png is served by Cloudflare Pages with
 * `cache-control: public, max-age=31536000, immutable`, so replacing the file behind
 * that path does not reach visitors until someone remembers to purge the edge. On
 * 12 Dec 2026 the bare /icon.png was still the 29,348-byte pre-rebrand mark (edge HIT,
 * age 1914) while every ?query variant returned the new 215,355-byte mark from the
 * origin. A hash of the file's bytes means a changed icon is a changed URL, so the
 * edge stops mattering and nobody has to remember a manual bump.
 *
 * First 10 hex characters of SHA-256: long enough that two icons never collide in
 * practice, short enough to read in a URL.
 */
export function computeBrandIconVersion(iconPath = BRAND_ICON_PATH) {
  return createHash("sha256").update(readFileSync(iconPath)).digest("hex").slice(0, 10);
}
