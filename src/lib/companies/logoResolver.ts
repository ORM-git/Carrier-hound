/**
 * src/lib/companies/logoResolver.ts
 *
 * Centralized, production-grade company logo resolution engine.
 *
 * Capabilities:
 * 1. Derives company website domain strictly from verifiable sources (apply URLs,
 *    source URLs, company records, Ashby publicWebsite, or board Schema.org metadata).
 *    Never invents or guesses `${slug}.com`.
 * 2. Fetches and validates logos through a multi-tier fallback pipeline:
 *    - Tier 1: ATS Board icons or og:image (Greenhouse, Ashby, Lever), only when the image is
 *      NOT hosted on an ATS/aggregator host (see isAtsImageUrl). Board pages still feed domain
 *      derivation (Ashby publicWebsite, Schema.org Organization url).
 *    - Tier 2: Company website homepage favicon, apple-touch-icon, or og:image.
 *    - Tier 3: Free logo service fallback (Unavatar -> Google Favicons -> DuckDuckGo).
 * 3. Rigorous image validation:
 *    - HTTP 200 OK.
 *    - Allowed formats: raster only (PNG, JPEG, WebP, GIF). SVG is strictly excluded.
 *    - Dimension bounds: min dimension >= 32px (128px preferred for board icons).
 *    - Aspect ratio: 0.6 <= width / height <= 1.6 (prefer square / square-ish marks).
 *    - Max buffer size <= 2MB.
 *    - Generic default filter (rejects images shared across >= 3 unrelated companies).
 * 4. Idempotent storage and insert-time resolution for job ingestion pipelines.
 */

import dns from "node:dns";
export { ATS_HOST_KEYWORDS, isAtsHost, isAtsImageUrl } from "./atsImageHosts";
import { isAtsHost, isAtsImageUrl } from "./atsImageHosts";

const STRIPPED_SUBDOMAINS = [
  "www",
  "careers",
  "jobs",
  "app",
  "recruiting",
  "about",
  "company",
  "boards",
  "job-boards",
  "academy",
  "support",
  "pages",
  "go",
];

import net from "node:net";
import { Agent } from "undici";
import sharp from "sharp";

export interface CompanyRecord {
  id: string;
  name: string;
  slug?: string | null;
  domain?: string | null;
  careers_url?: string | null;
  ats_type?: string | null;
  logo_url?: string | null;
  /** Provenance of logo_url: "ats-board" | "homepage-icon" | "free-service". Decides replaceability. */
  logo_source?: string | null;
}

/**
 * A stored homepage icon is a placeholder, not an answer.
 *
 * The site's icon for a company whose brand is a wordmark is frequently a flat coloured square with one letter in
 * it - AECOM, BAYADA and Capco are all exactly that in production - which on a card is indistinguishable from the
 * initials tile we draw ourselves. Nothing in the image says "this is not their logo", so the only signal is where
 * it came from: a homepage icon may be replaced by a wordmark-bearing candidate, and anything else already hosted
 * stays put.
 */
export function isReplaceableHomepageIcon(company: { logo_url?: string | null; logo_source?: string | null }): boolean {
  return (company.logo_source || "").trim().toLowerCase() === "homepage-icon" && Boolean(company.logo_url);
}

export interface JobUrlInfo {
  apply_url?: string | null;
  source_url?: string | null;
}

export interface ValidatedImage {
  buffer: Buffer;
  contentType: string;
  ext: string;
  width: number;
  height: number;
}

export interface ResolvedLogoResult {
  imageUrl: string;
  source: "ats-board" | "homepage-icon" | "free-service";
  serviceName?: "unavatar" | "google" | "duckduckgo";
  domain?: string;
  buffer: Buffer;
  contentType: string;
  ext: string;
  width: number;
  height: number;
}

export const MAX_IMAGE_BYTES = 2097152; // 2MB
export const REQUEST_TIMEOUT_MS = 10000; // 10s
export const MAX_REDIRECTS = 3;
/**
 * Deadline for a DNS lookup. Without one, a dead domain holds the caller for 10-20 seconds per attempt (twice per
 * company, apex and www) while every HTTP deadline around it looks healthy - measured on 14 Dec 2026, when an
 * 80-company batch took 58s and a 12-company batch took over 100s because of two unresolvable hosts.
 */
export const DNS_TIMEOUT_MS = 4000;
export const USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 CareerMonkeBot/1.0";

/**
 * Extracts and normalizes the IPv4 address from an IPv4-mapped IPv6 address,
 * supporting both dotted-quad (::ffff:127.0.0.1) and WHATWG hex format (::ffff:7f00:1).
 */
function parseV4Mapped(ip: string): string | null {
  const clean = ip.toLowerCase();
  let rest = "";
  if (clean.startsWith("::ffff:")) {
    rest = clean.slice(7);
  } else if (clean.startsWith("0:0:0:0:0:ffff:")) {
    rest = clean.slice(15);
  } else {
    return null;
  }

  if (rest.includes(".")) {
    return rest;
  }

  const parts = rest.split(":");
  if (parts.length === 2) {
    const w1 = parseInt(parts[0], 16);
    const w2 = parseInt(parts[1], 16);
    if (!isNaN(w1) && !isNaN(w2)) {
      const a = (w1 >> 8) & 0xff;
      const b = w1 & 0xff;
      const c = (w2 >> 8) & 0xff;
      const d = w2 & 0xff;
      return `${a}.${b}.${c}.${d}`;
    }
  }
  return null;
}

/**
 * Checks whether an IP address belongs to private, loopback, link-local,
 * carrier-grade NAT, multicast, or reserved ranges.
 * Covers: 127/8, 10/8, 172.16/12, 192.168/16, 169.254/16 (incl. 169.254.169.254),
 * ::1, fc00::/7, fe80::/10, 0/8, 100.64/10, 224/4, 240/4, ::, and IPv4-mapped IPv6.
 */
export function isPrivateIp(ip: string): boolean {
  if (!ip) return true;
  const clean = ip.trim().toLowerCase();

  // IPv4-mapped IPv6 (::ffff:192.168.1.1 or ::ffff:7f00:1)
  if (clean.startsWith("::ffff:") || clean.startsWith("0:0:0:0:0:ffff:")) {
    const v4 = parseV4Mapped(clean);
    if (v4) return isPrivateIp(v4);
    return true; // Malformed or unrecognized IPv4-mapped, reject to fail closed
  }

  const family = net.isIP(clean);
  if (!family) return true; // not a valid IP

  if (family === 4) {
    const parts = clean.split(".").map(Number);
    if (parts.length !== 4 || parts.some((p) => isNaN(p) || p < 0 || p > 255)) {
      return true;
    }
    const [a, b] = parts;
    if (a === 127) return true; // 127/8 (loopback)
    if (a === 10) return true; // 10/8 (private)
    if (a === 172 && b >= 16 && b <= 31) return true; // 172.16/12 (private)
    if (a === 192 && b === 168) return true; // 192.168/16 (private)
    if (a === 169 && b === 254) return true; // 169.254/16 (link-local, incl 169.254.169.254)
    if (a === 0) return true; // 0/8
    if (a === 100 && b >= 64 && b <= 127) return true; // 100.64/10 (carrier-grade NAT)
    if (a >= 224) return true; // 224/4 (multicast) and 240/4 (reserved/broadcast)
    return false;
  }

  if (family === 6) {
    if (clean === "::1" || clean === "::") return true;
    const parts = clean.split(":");
    const first = parts[0] === "" ? parts[1] : parts[0];
    const val = parseInt(first, 16);
    if (!isNaN(val)) {
      if ((val & 0xfe00) === 0xfc00) return true; // fc00::/7 (unique local)
      if ((val & 0xffc0) === 0xfe80) return true; // fe80::/10 (link-local)
    }
    return false;
  }

  return true;
}

export type DnsLookupFn = (
  hostname: string
) => Promise<Array<{ address: string; family: number }>>;

/**
 * Resolves a hostname to IP addresses and rejects private, loopback, or link-local IPs.
 * Returns the resolved IP and address family.
 */
export async function resolveAndValidateHost(
  rawHostname: string,
  customLookup?: DnsLookupFn,
  timeoutMs: number = DNS_TIMEOUT_MS
): Promise<{ resolvedIp: string; family: number }> {
  let hostname = rawHostname.trim();
  // Strip IPv6 brackets if present e.g. [::1]
  if (hostname.startsWith("[") && hostname.endsWith("]")) {
    hostname = hostname.slice(1, -1);
  }

  const directIpFamily = net.isIP(hostname);
  if (directIpFamily) {
    if (isPrivateIp(hostname)) {
      throw new Error(`Blocked private IP address: ${hostname}`);
    }
    return { resolvedIp: hostname, family: directIpFamily };
  }

  // Resolve hostname via DNS
  let records: Array<{ address: string; family: number }>;
  // Both paths are bounded: the real resolver and a caller's own lookup can each hang, and neither is covered by the
  // HTTP deadline. A lookup that misses the deadline is abandoned, not awaited, and the host is refused.
  let timer: NodeJS.Timeout | undefined;
  try {
    records = await Promise.race([
      customLookup ? customLookup(hostname) : dns.promises.lookup(hostname, { all: true }),
      new Promise<never>((_, reject) => {
        timer = setTimeout(() => reject(new Error(`DNS lookup timed out after ${timeoutMs}ms: ${hostname}`)), timeoutMs);
      }),
    ]);
  } finally {
    if (timer) clearTimeout(timer);
  }

  if (!records || records.length === 0) {
    throw new Error(`Could not resolve hostname: ${hostname}`);
  }

  // Validate that NO resolved IP is private/loopback/link-local
  for (const entry of records) {
    if (isPrivateIp(entry.address)) {
      throw new Error(
        `Blocked private IP for hostname ${hostname}: resolved to ${entry.address}`
      );
    }
  }

  return { resolvedIp: records[0].address, family: records[0].family };
}

export interface FetchWithTimeoutOptions {
  timeoutMs?: number;
  maxRedirects?: number;
  customLookup?: DnsLookupFn;
  customFetch?: (url: string, init?: RequestInit & { dispatcher?: Agent }) => Promise<Response>;
  /** URL policy checked on the initial URL and every redirect hop BEFORE it is requested; true = refuse. */
  isDeniedUrl?: (url: string) => boolean;
}



/**
 * Sanitizes and extracts the root domain from a URL or hostname.
 * Returns null if invalid or belongs to an ATS/aggregator host.
 */
export function cleanDomain(raw: string): string | null {
  if (!raw) return null;
  let host = raw.trim().toLowerCase();

  // Strip mailto: prefix if present
  if (host.startsWith("mailto:")) {
    const parts = host.replace("mailto:", "").split("@");
    host = parts[parts.length - 1] || "";
  }

  try {
    if (host.includes("://")) {
      host = new URL(host).hostname;
    } else if (host.includes("/")) {
      host = host.split("/")[0];
    }
  } catch {
    return null;
  }

  host = host.replace(/:\d+$/, "");
  if (!host || isAtsHost(host)) return null;

  const parts = host.split(".");
  if (parts.length < 2) return null;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host)) return null;

  let cur = parts;
  while (cur.length > 2 && STRIPPED_SUBDOMAINS.includes(cur[0])) {
    cur = cur.slice(1);
  }
  return cur.join(".");
}

/**
 * Derives company domain strictly from verifiable sources without guessing.
 */
export function deriveCompanyDomain(
  company: CompanyRecord,
  jobsForCompany: JobUrlInfo[] = [],
  ashbyPublicWebsite?: string | null,
  boardHtmlOrExtractedDomain?: string | null
): string | null {
  // A domain this resolver hands out becomes companies.domain and then a logo request. A board host is never an
  // employer's own site: writing comeet.com for a Comeet-posted job asks the logo service for the platform's mark
  // and puts a real image of the wrong company on the card (13 Dec 2026: 50 of 75 cards on page 1). So every
  // candidate goes through one check, the same list the render path uses, and a board host yields nothing here
  // rather than a weaker guess.
  const ownDomain = (raw: string | null | undefined): string | null => {
    const d = cleanDomain(raw ?? "");
    if (!d) return null;
    return isAtsHost(d) ? null : d;
  };

  // 1. From company record: domain
  if (company.domain) {
    const d = ownDomain(company.domain);
    if (d) return d;
  }

  // 2. From company record: careers_url
  if (company.careers_url) {
    try {
      const h = new URL(company.careers_url).hostname;
      const d = ownDomain(h);
      if (d) return d;
    } catch {}
  }

  // 3. From job data: apply_url or source_url
  for (const j of jobsForCompany) {
    for (const u of [j.apply_url, j.source_url]) {
      if (!u) continue;
      try {
        const h = new URL(u).hostname;
        const d = ownDomain(h);
        if (d) return d;
      } catch {}
    }
  }

  // 4. From Ashby board publicWebsite
  if (ashbyPublicWebsite) {
    try {
      const h = new URL(ashbyPublicWebsite).hostname;
      const d = ownDomain(h);
      if (d) return d;
    } catch {}
  }

  // 5. From extracted domain or ATS board HTML (Schema.org Organization URL only: arbitrary page links
  //    such as a vendor privacy link are not evidence of the employer's domain)
  if (boardHtmlOrExtractedDomain) {
    if (boardHtmlOrExtractedDomain.includes("<")) {
      const jsonLdMatch =
        boardHtmlOrExtractedDomain.match(/"@type":\s*"Organization"[^}]*"url":\s*"([^"]+)"/i) ||
        boardHtmlOrExtractedDomain.match(/"url":\s*"([^"]+)"[^}]*"@type":\s*"Organization"/i);
      if (jsonLdMatch && jsonLdMatch[1]) {
        const d = ownDomain(jsonLdMatch[1]);
        if (d) return d;
      }

    } else {
      const d = ownDomain(boardHtmlOrExtractedDomain);
      if (d) return d;
    }
  }

  // Never guess
  return null;
}

/**
 * Sniffs image dimensions from file headers without external native binaries or full raster decoding.
 * Supports PNG, GIF, JPEG, and WebP header inspection.
 */
/**
 * Picks the largest frame out of an .ico container and returns its raw bytes.
 *
 * An .ico is a container: a directory of frames, each with its own dimensions and offset. Callers must not treat
 * the container as an image, and must not trust the directory's claimed dimensions - a frame is decoded and its
 * real pixels are measured afterwards (see decodeIcoFrameToPng). A frame that cannot be located inside the buffer
 * yields null rather than a truncated slice.
 */
export function pickLargestIcoFrame(
  buffer: Buffer
): { data: Buffer; width: number; height: number } | null {
  if (
    !buffer ||
    buffer.length < 6 ||
    buffer[0] !== 0x00 || buffer[1] !== 0x00 || buffer[2] !== 0x01 || buffer[3] !== 0x00
  ) {
    return null;
  }
  const count = buffer.readUInt16LE(4);
  let best: { data: Buffer; width: number; height: number } | null = null;
  for (let i = 0; i < count; i++) {
    const off = 6 + i * 16;
    if (off + 16 > buffer.length) break;
    // A 0 in either dimension byte means 256px in the ICONDIR encoding.
    const width = buffer[off] === 0 ? 256 : buffer[off];
    const height = buffer[off + 1] === 0 ? 256 : buffer[off + 1];
    const bytes = buffer.readUInt32LE(off + 8);
    const offset = buffer.readUInt32LE(off + 12);
    if (!bytes || offset + bytes > buffer.length) continue;
    if (!best || Math.min(width, height) > Math.min(best.width, best.height)) {
      best = { data: buffer.subarray(offset, offset + bytes), width, height };
    }
  }
  return best;
}

/**
 * Decodes an .ico frame to PNG, or returns null. Fails closed: an undecodable frame (a bare DIB frame, a corrupt
 * payload) is a refusal, never a blank or partial image hosted as a logo. The returned dimensions are the PNG's
 * real pixels, so the caller's size check cannot be satisfied by a frame header that lies.
 */
export async function decodeIcoFrameToPng(
  buffer: Buffer
): Promise<{ buffer: Buffer; width: number; height: number } | null> {
  const frame = pickLargestIcoFrame(buffer);
  if (!frame) return null;
  try {
    const png = await sharp(frame.data, { failOn: "error" }).png().toBuffer();
    const meta = await sharp(png).metadata();
    if (!meta.width || !meta.height) return null;
    return { buffer: png, width: meta.width, height: meta.height };
  } catch {
    return null;
  }
}

export function getImageDimensions(
  buffer: Buffer
): { width: number; height: number; type: string } | null {
  if (!buffer || buffer.length < 8) return null;

  // 1. PNG: 89 50 4E 47 0D 0A 1A 0A
  if (
    buffer[0] === 0x89 &&
    buffer[1] === 0x50 &&
    buffer[2] === 0x4e &&
    buffer[3] === 0x47 &&
    buffer[4] === 0x0d &&
    buffer[5] === 0x0a &&
    buffer[6] === 0x1a &&
    buffer[7] === 0x0a
  ) {
    if (buffer.length >= 24) {
      const width = buffer.readUInt32BE(16);
      const height = buffer.readUInt32BE(20);
      return { width, height, type: "png" };
    }
  }

  // 1b. ICO (ICONDIR): 00 00 01 00. An .ico carries several frames; report the largest one's size so a
  // 256px or 96px frame is accepted and a 16/32/48px-only file is refused by the caller's minimum.
  if (
    buffer.length >= 6 &&
    buffer[0] === 0x00 && buffer[1] === 0x00 && buffer[2] === 0x01 && buffer[3] === 0x00
  ) {
    const count = buffer.readUInt16LE(4);
    let best = 0;
    for (let i = 0; i < count; i++) {
      const off = 6 + i * 16;
      if (off + 16 > buffer.length) break;
      const w = buffer[off] === 0 ? 256 : buffer[off];
      const h = buffer[off + 1] === 0 ? 256 : buffer[off + 1];
      best = Math.max(best, Math.min(w, h));
    }
    if (best > 0) return { width: best, height: best, type: "ico" };
  }

  // 2. GIF: GIF87a or GIF89a
  if (
    buffer.length >= 10 &&
    buffer[0] === 0x47 &&
    buffer[1] === 0x49 &&
    buffer[2] === 0x46 &&
    buffer[3] === 0x38
  ) {
    const width = buffer.readUInt16LE(6);
    const height = buffer.readUInt16LE(8);
    return { width, height, type: "gif" };
  }

  // 3. JPEG: FF D8 ...
  if (buffer[0] === 0xff && buffer[1] === 0xd8) {
    let offset = 2;
    while (offset < buffer.length - 1) {
      if (buffer[offset] !== 0xff) {
        offset++;
        continue;
      }
      const marker = buffer[offset + 1];
      if (
        marker >= 0xc0 &&
        marker <= 0xcf &&
        marker !== 0xc4 &&
        marker !== 0xc8 &&
        marker !== 0xcc
      ) {
        if (offset + 8 < buffer.length) {
          const height = buffer.readUInt16BE(offset + 5);
          const width = buffer.readUInt16BE(offset + 7);
          return { width, height, type: "jpg" };
        }
      }
      if (offset + 3 < buffer.length) {
        const len = buffer.readUInt16BE(offset + 2);
        offset += 2 + len;
      } else {
        break;
      }
    }
  }

  // 4. WEBP: RIFF .... WEBP VP8 / VP8L / VP8X
  if (
    buffer.length >= 30 &&
    buffer.toString("ascii", 0, 4) === "RIFF" &&
    buffer.toString("ascii", 8, 12) === "WEBP"
  ) {
    const chunk = buffer.toString("ascii", 12, 16);
    if (chunk === "VP8X" && buffer.length >= 30) {
      const width = 1 + buffer.readUIntLE(24, 3);
      const height = 1 + buffer.readUIntLE(27, 3);
      return { width, height, type: "webp" };
    } else if (chunk === "VP8L" && buffer.length >= 25) {
      if (buffer[20] === 0x2f) {
        const b1 = buffer[21];
        const b2 = buffer[22];
        const b3 = buffer[23];
        const b4 = buffer[24];
        const width = 1 + (((b2 & 0x3f) << 8) | b1);
        const height = 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6));
        return { width, height, type: "webp" };
      }
    } else if (chunk === "VP8 " && buffer.length >= 30) {
      if (buffer[23] === 0x9d && buffer[24] === 0x01 && buffer[25] === 0x2a) {
        const width = buffer.readUInt16LE(26) & 0x3fff;
        const height = buffer.readUInt16LE(28) & 0x3fff;
        return { width, height, type: "webp" };
      }
    }
  }

  return null;
}

/**
 * Validates raster image content type and extension. Strictly rejects SVG.
 */
export function getCleanImageMeta(
  rawContentType: string,
  buffer: Buffer,
  urlStr: string
): { contentType: string; ext: string } | null {
  const ct = rawContentType.toLowerCase().trim();

  // Strictly reject SVG to avoid XSS and malformed vector rendering
  if (
    ct.includes("svg") ||
    urlStr.toLowerCase().endsWith(".svg") ||
    urlStr.toLowerCase().includes(".svg?")
  ) {
    return null;
  }

  const dims = getImageDimensions(buffer);
  if (!dims) return null;

  switch (dims.type) {
    case "png":
      return { contentType: "image/png", ext: "png" };
    case "jpg":
      return { contentType: "image/jpeg", ext: "jpg" };
    case "webp":
      return { contentType: "image/webp", ext: "webp" };
    case "gif":
      return { contentType: "image/gif", ext: "gif" };
    case "ico":
      // Reachable only if a caller inspects an .ico without converting it first; downloadAndValidateImage always
      // converts to PNG before this point so the hosted asset keeps a raster extension.
      return { contentType: "image/x-icon", ext: "ico" };
    default:
      return null;
  }
}

/**
 * Secure HTTP fetch with:
 * - Scheme restriction (only http: and https:)
 * - SSRF mitigation: host resolution & rejection of private, loopback, and link-local IPs
 * - Pinning connection to the resolved IP
 * - Manual redirect loop with max 3 redirects, re-validating each hop
 * - 10s deadline across the entire request sequence
 * - 2MB body size cap enforced during streaming
 */
export async function fetchWithTimeout(
  url: string,
  timeoutMsOrOptions?: number | FetchWithTimeoutOptions
): Promise<Response> {
  const options: FetchWithTimeoutOptions =
    typeof timeoutMsOrOptions === "number"
      ? { timeoutMs: timeoutMsOrOptions }
      : timeoutMsOrOptions || {};

  const timeoutMs = options.timeoutMs ?? REQUEST_TIMEOUT_MS;
  const maxRedirects = options.maxRedirects ?? MAX_REDIRECTS;
  const customLookup = options.customLookup;
  const fetchImpl = options.customFetch ?? globalThis.fetch;

  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);

  let currentUrl = url;
  let redirectsRemaining = maxRedirects;

  try {
    while (true) {
      let parsedUrl: URL;
      try {
        parsedUrl = new URL(currentUrl);
      } catch {
        throw new Error(`Invalid URL: ${currentUrl}`);
      }

      if (parsedUrl.protocol !== "http:" && parsedUrl.protocol !== "https:") {
        throw new Error(
          `Blocked scheme: ${parsedUrl.protocol}. Only http and https are allowed.`
        );
      }

      if (options.isDeniedUrl?.(currentUrl)) {
        throw new Error(`Blocked by URL policy: ${parsedUrl.hostname}`);
      }

      const { resolvedIp, family } = await resolveAndValidateHost(
        parsedUrl.hostname,
        customLookup
      );

      const dispatcher = new Agent({
        connect: {
          lookup: (_originHost, _opts, cb) => {
            cb(null, [{ address: resolvedIp, family }]);
          },
        },
      });

      let res: Response;
      try {
        res = await fetchImpl(currentUrl, {
          dispatcher,
          redirect: "manual",
          headers: {
            "User-Agent": USER_AGENT,
            Accept:
              "text/html,application/xhtml+xml,application/xml;q=0.9,image/png,image/jpeg,image/webp,*/*;q=0.8",
          },
          signal: controller.signal,
        });
      } catch (fetchErr) {
        dispatcher.destroy();
        throw fetchErr;
      }

      // Check for redirect (301, 302, 303, 307, 308)
      if (
        [301, 302, 303, 307, 308].includes(res.status) &&
        res.headers.has("location")
      ) {
        if (res.body) {
          try {
            await res.arrayBuffer();
          } catch {}
        }
        dispatcher.destroy();

        const location = res.headers.get("location");
        if (!location) {
          return res;
        }

        redirectsRemaining--;
        if (redirectsRemaining < 0) {
          throw new Error(
            `Redirect limit exceeded: followed maximum ${maxRedirects} redirects`
          );
        }

        currentUrl = new URL(location, currentUrl).toString();
        continue;
      }

      // Check Content-Length header cap
      const clStr = res.headers.get("content-length");
      if (clStr) {
        const cl = parseInt(clStr, 10);
        if (!isNaN(cl) && cl > MAX_IMAGE_BYTES) {
          dispatcher.destroy();
          throw new Error(
            `Response Content-Length ${cl} exceeds maximum allowed size of ${MAX_IMAGE_BYTES} bytes (2MB)`
          );
        }
      }

      // Read and cap body stream at 2MB
      let bodyBuffer: Buffer;
      if (res.body && ![101, 204, 205, 304].includes(res.status)) {
        const reader = res.body.getReader();
        const chunks: Uint8Array[] = [];
        let totalBytes = 0;

        try {
          while (true) {
            const { done, value } = await reader.read();
            if (done) break;
            if (value) {
              totalBytes += value.length;
              if (totalBytes > MAX_IMAGE_BYTES) {
                await reader.cancel();
                throw new Error(
                  `Response body exceeded maximum allowed size of ${MAX_IMAGE_BYTES} bytes (2MB)`
                );
              }
              chunks.push(value);
            }
          }
        } finally {
          reader.releaseLock();
          dispatcher.destroy();
        }

        bodyBuffer = Buffer.concat(chunks);
      } else {
        dispatcher.destroy();
        bodyBuffer = Buffer.alloc(0);
      }

      const responsePayload = [101, 204, 205, 304].includes(res.status)
        ? null
        : (bodyBuffer as any);

      const wrappedResponse = new Response(responsePayload, {
        status: res.status,
        statusText: res.statusText,
        headers: res.headers,
      });

      Object.defineProperty(wrappedResponse, "url", {
        value: currentUrl,
        writable: false,
      });

      return wrappedResponse;
    }
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Downloads image buffer and performs full validation:
 * - HTTP 200
 * - Non-empty and <= 2MB
 * - Valid raster format (no SVG)
 * - Dimensions >= minSize (default 32px)
 * - Aspect ratio 0.6 <= ratio <= 1.6
 * - ATS/aggregator policy (isAtsImageUrl) on the initial URL, on every redirect hop before it is
 *   requested (via the fetcher's isDeniedUrl option), and on the final response URL
 */
export async function downloadAndValidateImage(
  url: string,
  minSize: number = 32,
  fetcher: (targetUrl: string, options?: FetchWithTimeoutOptions) => Promise<Response> = fetchWithTimeout,
  isDeniedUrl: (targetUrl: string) => boolean = isAtsImageUrl,
  /**
   * Reports the HTTP status of the attempt, or null when the request never produced one. A caller that needs to tell
   * "this domain has no icon" (404) from "the service refused to answer" (429, 5xx) reads it here rather than asking
   * again: a second request to classify a miss would double the load on a tier that is already rate-limiting us.
   */
  onStatus?: (status: number | null) => void
): Promise<ValidatedImage | null> {
  try {
    if (isDeniedUrl(url)) return null;
    const imgRes = await fetcher(url, { isDeniedUrl });
    onStatus?.(imgRes.status);
    // Defense in depth for fetchers that do not apply isDeniedUrl on their hops.
    if (imgRes.url && isDeniedUrl(imgRes.url)) return null;
    if (!imgRes.ok) return null;

    const arrayBuf = await imgRes.arrayBuffer();
    const buffer = Buffer.from(arrayBuf);

    if (buffer.length === 0 || buffer.length > MAX_IMAGE_BYTES) {
      return null;
    }

    const rawType = imgRes.headers.get("content-type") || "";

    // An .ico is a container of frames, not an image. Convert its largest frame to PNG before any validation so the
    // hosted asset stays inside the four-extension contract (png/jpg/webp/gif) and the size check measures the
    // decoded pixels rather than a frame header's claim. An undecodable frame refuses the candidate.
    // Declared as Buffer rather than inferred from Buffer.from(ArrayBuffer): the ICO decode below returns a
    // sharp-owned buffer, which is legitimately Buffer<ArrayBufferLike> and may not be ArrayBuffer-backed. The
    // inferred narrow type is what made `payload = converted.buffer` a type error; the declared type is honest.
    let payload: Buffer = buffer;
    let meta = getCleanImageMeta(rawType, payload, url);
    if (getImageDimensions(payload)?.type === "ico") {
      const converted = await decodeIcoFrameToPng(payload);
      if (!converted) return null;
      payload = converted.buffer;
      if (payload.length === 0 || payload.length > MAX_IMAGE_BYTES) return null;
      meta = { contentType: "image/png", ext: "png" };
    }
    if (!meta) return null;

    const dims = getImageDimensions(payload);
    if (!dims || dims.width < minSize || dims.height < minSize) {
      return null;
    }

    const ratio = dims.width / dims.height;
    if (ratio < 0.6 || ratio > 1.6) {
      return null;
    }

    return {
      buffer: payload,
      contentType: meta.contentType,
      ext: meta.ext,
      width: dims.width,
      height: dims.height,
    };
  } catch {
    onStatus?.(null);
    return null;
  }
}

function decodeHtmlEntities(str: string): string {
  return str
    .replace(/&amp;/g, "&")
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'");
}

/**
 * An og:image is a social card, and on most corporate sites that is a photograph or a wide banner
 * (a roofing before/after shot, a photo of a truck, a video cover). A logo is square within a small
 * tolerance, so a non-square og:image is never used as a company logo: the card keeps its letter tile
 * instead, because a real image of the wrong thing is worse than an honest tile.
 */
export function isSquareishLogo(width: number, height: number, tolerance: number = 0.12): boolean {
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) return false;
  const long = Math.max(width, height);
  const short = Math.min(width, height);
  return (long - short) / long <= tolerance;
}

/**
 * Parses candidate icon URLs and og:image from an HTML document.
 */
export function parsePageImages(
  html: string,
  baseUrl: string
): {
  iconUrls: Array<{ url: string; declaredSize: number }>;
  ogImageUrl: string | null;
} {
  const ogMatch =
    html.match(/<meta[^>]+property=["']og:image["'][^>]+content=["']([^"']+)["']/i) ||
    html.match(/<meta[^>]+content=["']([^"']+)["'][^>]+property=["']og:image["']/i);

  let ogImageUrl: string | null = null;
  if (ogMatch && ogMatch[1]) {
    try {
      const raw = decodeHtmlEntities(ogMatch[1].trim());
      if (raw && !raw.endsWith(".svg") && !raw.includes(".svg?")) {
        ogImageUrl = new URL(raw, baseUrl).toString();
      }
    } catch {
      ogImageUrl = null;
    }
  }

  const iconUrls: Array<{ url: string; declaredSize: number }> = [];
  const linkRegex = /<link[^>]+>/gi;
  let match: RegExpExecArray | null;

  while ((match = linkRegex.exec(html)) !== null) {
    const tag = match[0];
    const relMatch = tag.match(/rel=["']([^"']+)["']/i);
    if (!relMatch) continue;
    const rel = relMatch[1].toLowerCase();
    if (!rel.includes("icon")) continue;

    const hrefMatch = tag.match(/href=["']([^"']+)["']/i);
    if (!hrefMatch) continue;
    const href = decodeHtmlEntities(hrefMatch[1].trim());
    if (!href || href.endsWith(".svg") || href.includes(".svg?")) continue;

    let declaredSize = 0;
    const sizesMatch = tag.match(/sizes=["'](\d+)x(\d+)["']/i);
    if (sizesMatch) {
      declaredSize = Math.min(parseInt(sizesMatch[1], 10), parseInt(sizesMatch[2], 10));
    } else if (rel.includes("apple-touch-icon")) {
      declaredSize = 180;
    }

    try {
      const fullUrl = new URL(href, baseUrl).toString();
      iconUrls.push({ url: fullUrl, declaredSize });
    } catch {}
  }

  iconUrls.sort((a, b) => b.declaredSize - a.declaredSize);
  return { iconUrls, ogImageUrl };
}

/**
 * Inspects company homepage favicon, apple-touch-icon, and root /apple-touch-icon.png.
 */
export async function inspectCompanyHomepage(
  domain: string,
  minSize: number = 32,
  isRejected: (buf: Buffer) => boolean | Promise<boolean> = () => false,
  includeOgImage: boolean = true,
  options: {
    requestTimeoutMs?: number;
    /** Told how each homepage attempt ended, so a caller can tell "no icon here" from "this host never answered". */
    onHomepageFetch?: (outcome: "ok" | "timeout" | "error") => void;
    fetchImpl?: typeof globalThis.fetch;
    lookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
  } = {}
): Promise<ResolvedLogoResult | null> {
  const homeUrls = [`https://${domain}`, `https://www.${domain}`];
  let html = "";
  let finalUrl = "";
  const fetcher = (targetUrl: string) =>
    fetchWithTimeout(targetUrl, {
      timeoutMs: options.requestTimeoutMs,
      customFetch: options.fetchImpl,
      customLookup: options.lookup,
    });

  for (const hUrl of homeUrls) {
    try {
      const res = await fetcher(hUrl);
      options.onHomepageFetch?.(res.ok ? "ok" : "error");
      if (res.ok) {
        html = await res.text();
        finalUrl = res.url || hUrl;
        break;
      }
    } catch (e) {
      const timedOut = (e as Error)?.name === "AbortError" || /abort|timed? ?out/i.test(String((e as Error)?.message));
      options.onHomepageFetch?.(timedOut ? "timeout" : "error");
    }
  }

  // A homepage that redirects onto an ATS/aggregator host is not the company's own site.
  if (!html || !finalUrl || isAtsImageUrl(finalUrl)) {
    return null;
  }

  const { iconUrls, ogImageUrl } = parsePageImages(html, finalUrl);

  try {
    const rootApple = new URL("/apple-touch-icon.png", finalUrl).toString();
    if (!iconUrls.some((i) => i.url === rootApple)) {
      iconUrls.push({ url: rootApple, declaredSize: 180 });
    }
  } catch {}

  // 1. Try icons in order of declared size
  for (const icon of iconUrls) {
    if (isAtsImageUrl(icon.url)) continue;
    const imgData = await downloadAndValidateImage(icon.url, minSize, fetcher);
    if (imgData && !(await isRejected(imgData.buffer))) {
      return {
        imageUrl: icon.url,
        source: "homepage-icon",
        domain,
        buffer: imgData.buffer,
        contentType: imgData.contentType,
        ext: imgData.ext,
        width: imgData.width,
        height: imgData.height,
      };
    }
  }

  // 2. Optional social-image fallback: preserve the durable logo contract's opt-out and host policy.
  if (ogImageUrl && includeOgImage && !isAtsImageUrl(ogImageUrl)) {
    const imgData = await downloadAndValidateImage(ogImageUrl, minSize);
    if (imgData && isSquareishLogo(imgData.width, imgData.height) && !(await isRejected(imgData.buffer))) {
      return {
        imageUrl: ogImageUrl,
        source: "homepage-icon",
        domain,
        buffer: imgData.buffer,
        contentType: imgData.contentType,
        ext: imgData.ext,
        width: imgData.width,
        height: imgData.height,
      };
    }
  }

  return null;
}

/** What a free logo service actually told us. A tier that refused to answer is not a tier that answered "no icon". */
export type FreeLogoOutcome =
  | { result: "found"; logo: ResolvedLogoResult }
  | { result: "not-found"; domain: string }
  | { result: "could-not-ask"; domain: string; status: number | null };

/**
 * Whether a failed free-service request was an answer or a refusal.
 *
 * On 13 Dec 2026 eleven of sixteen probes were rate-limited by the free tier and the resolver recorded every one of
 * them as "no logo", which means the repair run's own conversion rate was partly a measurement of its own rate
 * limiting. 404 and 410 are answers (this domain has no icon); 429, 5xx, 401/403 and a network failure are refusals,
 * and a refusal must be retried rather than recorded as a miss. A 200 whose body failed validation is an answer too:
 * the service responded and the image was unusable.
 */
export function classifyFreeServiceStatus(status: number | null): "not-found" | "could-not-ask" {
  if (status === null) return "could-not-ask"; // network error, timeout, DNS failure: nothing was asked
  if (status === 404 || status === 410) return "not-found";
  if (status === 429 || status === 401 || status === 403 || status >= 500) return "could-not-ask";
  return "not-found";
}

/**
 * Free logo service fallback, with the reason a miss happened.
 *
 * Queries Unavatar -> Google Favicons -> DuckDuckGo with validation. Retry and backoff belong to the caller: this
 * reports the three outcomes and does not sleep, so a run can pace itself instead of one tier deciding the pace.
 */
export async function fetchFreeLogoDetailed(
  domain: string,
  minSize: number = 32,
  fetcher: (targetUrl: string) => Promise<Response> = fetchWithTimeout,
  isRejected: (buf: Buffer) => boolean | Promise<boolean> = () => false
): Promise<FreeLogoOutcome> {
  const missStatuses: (number | null)[] = [];
  const observe = (status: number | null) => missStatuses.push(status);

  // Service 1: Unavatar (returns HTTP 200 image or 404 when fallback=false)
  try {
    const unavUrl = `https://unavatar.io/${domain}?fallback=false`;
    const unavData = await downloadAndValidateImage(unavUrl, minSize, fetcher, isAtsImageUrl, observe);
    if (unavData && !(await isRejected(unavData.buffer))) {
      return {
        result: "found",
        logo: {
          imageUrl: unavUrl,
          source: "free-service",
          serviceName: "unavatar",
          domain,
          buffer: unavData.buffer,
          contentType: unavData.contentType,
          ext: unavData.ext,
          width: unavData.width,
          height: unavData.height,
        },
      };
    }
  } catch {
    missStatuses.push(null);
  }

  // Service 2: Google Favicon service (returns 128x128 PNG or defaults)
  try {
    const gglUrl = `https://www.google.com/s2/favicons?domain=${domain}&sz=128`;
    // This exact constructed free-service endpoint is intentional, not evidence of a company domain.
    // Keep the default deny policy for every other URL, including redirect hops and final responses.
    const googleFaviconPolicy = (targetUrl: string) => targetUrl !== gglUrl && isAtsImageUrl(targetUrl);
    const gglData = await downloadAndValidateImage(gglUrl, minSize, fetcher, googleFaviconPolicy, observe);
    if (gglData && !(await isRejected(gglData.buffer))) {
      return {
        result: "found",
        logo: {
          imageUrl: gglUrl,
          source: "free-service",
          serviceName: "google",
          domain,
          buffer: gglData.buffer,
          contentType: gglData.contentType,
          ext: gglData.ext,
          width: gglData.width,
          height: gglData.height,
        },
      };
    }
  } catch {
    missStatuses.push(null);
  }

  // Service 3: DuckDuckGo icons (via the existing path below), same classification.
  try {
    const ddgUrl = `https://icons.duckduckgo.com/ip3/${domain}.ico`;
    const ddgData = await downloadAndValidateImage(ddgUrl, minSize, fetcher, isAtsImageUrl, observe);
    if (ddgData && !(await isRejected(ddgData.buffer))) {
      return {
        result: "found",
        logo: {
          imageUrl: ddgUrl,
          source: "free-service",
          serviceName: "duckduckgo",
          domain,
          buffer: ddgData.buffer,
          contentType: ddgData.contentType,
          ext: ddgData.ext,
          width: ddgData.width,
          height: ddgData.height,
        },
      };
    }
  } catch {
    missStatuses.push(null);
  }

  // One refusal among the three is enough to make this "could not ask": we cannot claim the domain has no icon when a
  // tier declined to answer. Reporting the most informative status keeps the reason actionable in a dry run.
  const refusal = missStatuses.find((st) => classifyFreeServiceStatus(st) === "could-not-ask");
  if (refusal !== undefined) {
    return { result: "could-not-ask", domain, status: refusal };
  }
  return { result: "not-found", domain };
}

/**
 * Free logo service fallback:
 * Queries Unavatar -> Google Favicons -> DuckDuckGo with validation.
 *
 * Kept as the null-or-logo signature every existing caller uses; it delegates to `fetchFreeLogoDetailed` so the tier
 * has one implementation. Callers that need to tell "no icon" from "refused to answer" should call that instead.
 */
export async function fetchFreeLogoService(
  domain: string,
  minSize: number = 32,
  fetcher: (targetUrl: string) => Promise<Response> = fetchWithTimeout,
  isRejected: (buf: Buffer) => boolean | Promise<boolean> = () => false
): Promise<ResolvedLogoResult | null> {
  const outcome = await fetchFreeLogoDetailed(domain, minSize, fetcher, isRejected);
  return outcome.result === "found" ? outcome.logo : null;
}

/**
 * Unified company logo resolver combining all tiers.
 */
export interface ResolveLogoOptions {
  /**
   * Per-request deadline for this caller's work, in milliseconds. Defaults to REQUEST_TIMEOUT_MS. A bulk backfill
   * that walks thousands of companies passes a shorter deadline: the sites that cost the most are the ones that will
   * never answer, and waiting the full default on each of their several requests is what makes a sweep crawl.
   */
  requestTimeoutMs?: number;
  /**
   * Test seams: a caller's own fetch implementation and DNS lookup. Both default to the real ones, so production
   * behaviour is unchanged; they exist so the tier-skipping rules can be asserted without touching the network.
   */
  fetchImpl?: typeof globalThis.fetch;
  lookup?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
  /** Vendor/default images (e.g. an ATS board's own mark) are skipped and the next tier is tried. */
  /** Rejected images are skipped and the chain continues (vendor defaults, bytes that do not decode). */
  isRejected?: (buf: Buffer) => boolean | Promise<boolean>;
  /**
   * Only look for a wordmark-bearing candidate (the ATS board tier) and return null if there is none. Used when
   * revisiting a stored homepage icon: the point is to replace a letter-tile favicon with something better, not to
   * swap it for another favicon from a different service.
   */
  wordmarkOnly?: boolean;
}

export async function resolveCompanyLogo(
  company: CompanyRecord,
  jobsForCompany: JobUrlInfo[] = [],
  options: ResolveLogoOptions = {}
): Promise<ResolvedLogoResult | null> {
  const isRejected = options.isRejected ?? (() => false);
  // A stored self-hosted logo is terminal - except a homepage icon, which is a placeholder a later pass may
  // replace (see isReplaceableHomepageIcon). Without that exception a letter-tile favicon is stored once and never
  // revisited, which is how AECOM kept a green "A" on 3,084 jobs while a wordmark was available.
  const replaceHomepageIcon = Boolean(options.wordmarkOnly) || isReplaceableHomepageIcon(company);
  if (company.logo_url && company.logo_url.includes("company-logos") && !replaceHomepageIcon) {
    return null;
  }

  let boardHtml: string | null = null;
  let ashbyPublicWebsite: string | null = null;

  // Tier 1: ATS Board probe (Greenhouse, Ashby, Lever)
  const ats = (company.ats_type || "").toLowerCase().trim();
  const slug = (company.slug || "").trim();

  if (slug && ["greenhouse", "ashby", "lever"].includes(ats)) {
    const candidateUrls: string[] = [];
    if (ats === "greenhouse") {
      candidateUrls.push(`https://job-boards.greenhouse.io/${slug}`);
      candidateUrls.push(`https://boards.greenhouse.io/${slug}`);
    } else if (ats === "ashby") {
      candidateUrls.push(`https://jobs.ashbyhq.com/${slug}`);
    } else if (ats === "lever") {
      candidateUrls.push(`https://jobs.lever.co/${slug}`);
    }

    let activeBoardUrl = "";
    for (const url of candidateUrls) {
      try {
        const res = await fetchWithTimeout(url);
        if (res.ok) {
          boardHtml = await res.text();
          activeBoardUrl = url;
          break;
        }
      } catch {}
    }

    if (boardHtml && activeBoardUrl) {
      if (ats === "ashby") {
        const m = boardHtml.match(/"publicWebsite":\s*"([^"]+)"/);
        if (m && m[1]) {
          ashbyPublicWebsite = decodeHtmlEntities(m[1].trim());
        }
      }

      const { iconUrls, ogImageUrl } = parsePageImages(boardHtml, activeBoardUrl);

      // Check board icon >= 128px
      for (const icon of iconUrls) {
        if (isAtsImageUrl(icon.url)) continue;
        const imgData = await downloadAndValidateImage(icon.url, 128);
        if (imgData && !(await isRejected(imgData.buffer))) {
          return {
            imageUrl: icon.url,
            source: "ats-board",
            buffer: imgData.buffer,
            contentType: imgData.contentType,
            ext: imgData.ext,
            width: imgData.width,
            height: imgData.height,
          };
        }
      }

      // Check board og:image
      if (ogImageUrl && !isAtsImageUrl(ogImageUrl)) {
        const imgData = await downloadAndValidateImage(ogImageUrl, 128);
        if (imgData && isSquareishLogo(imgData.width, imgData.height) && !(await isRejected(imgData.buffer))) {
          return {
            imageUrl: ogImageUrl,
            source: "ats-board",
            buffer: imgData.buffer,
            contentType: imgData.contentType,
            ext: imgData.ext,
            width: imgData.width,
            height: imgData.height,
          };
        }
      }
    }
  }

  // Derive domain from all available signals
  const domain = deriveCompanyDomain(company, jobsForCompany, ashbyPublicWebsite, boardHtml);
  if (!domain) {
    return null;
  }

  // A homepage icon is only ever replaced by a wordmark-bearing candidate from the board tier above. Falling
  // through to the favicon tiers would swap one icon for another and cost a fetch, so it stops here and keeps
  // what it already has.
  if (replaceHomepageIcon) return null;

  // Tier 2: Company website homepage favicon / apple-touch-icon
  let homepageTimedOut = false;
  const homepageLogo = await inspectCompanyHomepage(domain, 32, isRejected, false, {
    requestTimeoutMs: options.requestTimeoutMs,
    fetchImpl: options.fetchImpl,
    lookup: options.lookup,
    onHomepageFetch: (outcome) => {
      if (outcome === "timeout") homepageTimedOut = true;
    },
  });
  if (homepageLogo) {
    return homepageLogo;
  }

  // A host that never answered us will not answer the favicon services either, and each of their tiers costs another
  // request. Skip them for this run; a later run that gets a homepage answer takes the normal path again.
  if (homepageTimedOut) return null;

  // Tier 3: Free logo service fallback
  const freeServiceLogo = await fetchFreeLogoService(
    domain,
    32,
    (targetUrl: string) =>
      fetchWithTimeout(targetUrl, {
        timeoutMs: options.requestTimeoutMs,
        customFetch: options.fetchImpl,
        customLookup: options.lookup,
      }),
    isRejected
  );
  if (freeServiceLogo) {
    return freeServiceLogo;
  }

  return null;
}
