"use client";

import { staticLogoFor, withStaticCandidate } from "@/lib/companies/staticLogoFallback";
import React, { useCallback, useEffect, useState } from "react";
import { isAtsHost, isAtsImageUrl } from "../lib/companies/atsImageHosts";

export interface CompanyLogoProps {
  company: string;
  applyUrl?: string;
  sourceUrl?: string;
  logoUrl?: string | null;
  /** Stored companies.logo_url; tried before the job-level logoUrl. */
  companyLogoUrl?: string | null;
  /** Company website domain from companies.domain */
  domain?: string | null;
  className?: string;
  /** Locked (free/guest) job: render a neutral silhouette built only from constants, so no company
   * name, initial, logo URL or alt text reaches the DOM or the network. */
  locked?: boolean;
  /** Locked tiles only: an opaque job id that picks one of the fixed masked gradients so a feed is not one flat
   * colour. Never pass company-derived text. Without it the tile uses the first gradient. */
  maskSeed?: string | number | null;
  /** Opt-in approved palette for job-list tiles only; other surfaces keep their palette. */
  maskedPalette?: "default" | "job-list-preview";
  /** Called when no logo candidate is left to show (none supplied, or every one failed to load). */
  onUnresolved?: () => void;
}

// Masked-company tile palette. Constants only: the pick depends on the opaque job id, never on the hidden employer.
export const MASKED_TILE_GRADIENTS = [
  "from-blue-600 to-indigo-700",
  "from-violet-500 to-fuchsia-500",
  "from-teal-500 to-cyan-600",
  "from-indigo-500 to-purple-600",
  "from-sky-500 to-blue-700",
  "from-emerald-500 to-teal-600",
];

// Exact .t1 through .t8 backgrounds from the approved company preview. No fog/letters added.
export const JOB_LIST_MASKED_GRADIENTS = ["linear-gradient(160deg,#8ec5fc,#4a7de0)", "linear-gradient(160deg,#f6d365,#e0653a)", "linear-gradient(160deg,#a8e063,#3f9d4f)", "linear-gradient(160deg,#fbc2eb,#a64ac9)", "linear-gradient(160deg,#89f7fe,#3a8fd9)", "linear-gradient(160deg,#fda085,#d4456f)", "linear-gradient(160deg,#cfd9ff,#5d6ee0)", "linear-gradient(160deg,#ffe29f,#e08a2e)"] as const;

export function maskedTileIndex(seed: string | number | null | undefined, count = MASKED_TILE_GRADIENTS.length): number {
  const text = seed === null || seed === undefined ? "" : String(seed);
  let h = 0;
  for (let i = 0; i < text.length; i++) h = (h * 31 + text.charCodeAt(i)) >>> 0;
  return h % count;
}

/** A logo smaller than this, rendered at 62px inside the card's 72px tile, is an upscale of ~2x or worse and reads
 * as a smudge rather than a mark. A 15x15 favicon (Nebius, observed live) was a 4.1x upscale. Below the threshold
 * the image is treated as failed, so the tile falls through to the next candidate and then to the company initial.
 * 32px is kept: that is a 1.94x upscale and still legible. */
export const MIN_LOGO_EDGE_PX = 32;

/** Both edges, not just the width: a 200x8 wordmark strip clears a width-only floor and renders as a thin band in a
 * square tile, which is the same defect as the favicon - the rule has to check the dimension it is measuring. */
const isTooSmall = (width: number, height: number) => width < MIN_LOGO_EDGE_PX || height < MIN_LOGO_EDGE_PX;

export function extractDomainFromUrl(urlStr?: string): string {
  if (!urlStr) return "";
  try {
    const parsed = new URL(urlStr);
    const hostname = parsed.hostname.toLowerCase().replace(/^www\./, "");
    if (!hostname || hostname.length < 3 || !hostname.includes(".")) return "";

    // One host policy, shared with the image-slot rule (#795). The local list this replaces had already drifted
    // from it: no arbeitnow, himalayas, jobicy or adzuna, which is how a job feed's own domain became the
    // employer's "logo" on the live feed.
    if (isAtsHost(hostname)) return "";

    return hostname;
  } catch {
    return "";
  }
}

// Logo URLs that failed (error, CSP block, cached failure or zero-size load) -> when. A failed URL stays on the
// next candidate / letter tile, including on remount, until the TTL passes; then one remount may retry it, so a
// transient network failure is not a page-lifetime trap and a broken URL is retried at most once per TTL.
export const FAILED_LOGO_TTL_MS = 10 * 60 * 1000;
const failedLogoSrcs = new Map<string, number>();
const hasFailed = (u: string) => {
  const at = failedLogoSrcs.get(u);
  if (at === undefined) return false;
  if (Date.now() - at < FAILED_LOGO_TTL_MS) return true;
  failedLogoSrcs.delete(u);
  return false;
};

export interface LogoCandidateInput {
  company?: string;
  applyUrl?: string;
  sourceUrl?: string;
  logoUrl?: string | null;
  companyLogoUrl?: string | null;
  domain?: string | null;
}

/**
 * The single logo candidate chain: stored company logo -> job-level logo_url -> domain mark (unavatar) ->
 * mirrored same-origin fallback. Domain comes from the stored companies.domain first, then a non-ATS
 * apply/source URL; never a name-slug guess.
 */
export function logoCandidatesFor(input: LogoCandidateInput): { domain: string; candidates: string[] } {
  const { applyUrl, sourceUrl, logoUrl, companyLogoUrl, domain: companyDomain } = input;
  const domain =
    (companyDomain ? extractDomainFromUrl(`https://${companyDomain.trim()}`) : "") ||
    extractDomainFromUrl(applyUrl) ||
    extractDomainFromUrl(sourceUrl);
  const unavatarUrl = domain ? `https://unavatar.io/${domain}?fallback=false` : null;
  const candidates = withStaticCandidate(
    [companyLogoUrl, logoUrl, unavatarUrl]
      .map((u) => (u && u === logoUrl && isAtsImageUrl(u) ? null : u))
      .filter((u): u is string => Boolean(u)),
    process.env.NEXT_PUBLIC_STATIC_LOGO_FALLBACK === "true" ? staticLogoFor(domain) : null
  );
  return { domain, candidates };
}

export default function CompanyLogo({
  company,
  applyUrl,
  sourceUrl,
  logoUrl,
  companyLogoUrl,
  domain: companyDomain,
  className = "w-10 h-10",
  locked = false,
  maskSeed = null,
  maskedPalette = "default",
  onUnresolved,
}: CompanyLogoProps) {
  const cleanCompany = (company || "").trim();
  const initial = cleanCompany ? cleanCompany.charAt(0).toUpperCase() : "?";

  // Domain and candidates come from the one resolver below, shared with any non-React surface that has to
  // draw the same mark (the radar drawer). Two logo resolvers drift; this is the same contract.
  const { candidates } = logoCandidatesFor({ applyUrl, sourceUrl, logoUrl, companyLogoUrl, domain: companyDomain });

  // Order: stored company logo (resolver-validated, self-hosted, same for every job of the employer and what the
  // detail page shows) -> job-level logo_url (ingest-supplied, may be a CSP-blocked host) -> domain logo (unavatar)
  // -> letter tile. The first candidate that has not failed is shown; no reset effect, so a failure can never be
  // raced back to a broken image.
  // #795: a job-level logo_url hosted on an ATS/aggregator host is never rendered, even on rows ingested
  // before the resolver policy existed.
  // The array literal is the fallback contract (stored -> job -> domain); the #795 policy then
  // nulls the job-logo slot when it is ATS-hosted. Keep the literal intact (guard-grepped).
  // Mirrored same-origin logo (NEXT_PUBLIC_STATIC_LOGO_FALLBACK, OFF by default): the LAST candidate, after the
  // domain service, so it is only tried when that mark fails to load. staticLogoFor also refuses mirrored files
  // that are wordmarks rather than marks, so a wide banner can never land in the tile.
  const [, bumpFailures] = useState(0);
  const src = candidates.find((u) => !hasFailed(u)) ?? null;
  // Always re-render this instance: another instance may already have recorded the same URL as failed.
  const markFailed = useCallback((u: string) => {
    failedLogoSrcs.set(u, Date.now());
    bumpFailures((n) => n + 1);
  }, []);
  // Catches failures that happened before React attached onError (CSP block, cached failure).
  // shortcut: an SVG without intrinsic size also reports naturalWidth 0; resolver stores raster only.
  const checkImage = useCallback(
    (img: HTMLImageElement | null) => {
      // The same predicate as onLoad: an image that finished before React attached (SSR markup, or a cached URL on
      // remount) never fires onLoad, so this is the fastest path to a 15x15 favicon staying on screen.
      if (img && img.complete && src && (img.naturalWidth === 0 || isTooSmall(img.naturalWidth, img.naturalHeight))) markFailed(src);
    },
    [markFailed, src]
  );

  const unresolved = !locked && !src;
  useEffect(() => {
    if (unresolved) onUnresolved?.();
  }, [unresolved, onUnresolved]);

  // Deterministic gradient for fallback
  const gradients = [
    "from-blue-600 to-indigo-600",
    "from-indigo-600 to-purple-600",
    "from-sky-600 to-cyan-600",
    "from-violet-600 to-pink-600",
    "from-blue-700 to-teal-600",
  ];
  const charCode = (cleanCompany.charCodeAt(0) || 0) + (cleanCompany.charCodeAt(1) || 0);
  const gradient = gradients[charCode % gradients.length];

  if (locked) {
    return (
      <div
        data-testid="company-logo-locked"
        aria-hidden="true"
        style={maskedPalette === "job-list-preview" ? { backgroundImage: JOB_LIST_MASKED_GRADIENTS[maskedTileIndex(maskSeed, JOB_LIST_MASKED_GRADIENTS.length)] } : undefined}
        className={`rounded-xl bg-gradient-to-br ${MASKED_TILE_GRADIENTS[maskedTileIndex(maskSeed)]} shrink-0 select-none ${className}`}
      />
    );
  }

  if (!src) {
    return (
      <div
        className={`rounded-xl bg-gradient-to-br ${gradient} text-white font-black flex items-center justify-center shrink-0 shadow-2xs select-none border border-white/20 ${className}`}
      >
        <span className="text-xs sm:text-xl font-bold leading-none">{initial}</span>
      </div>
    );
  }

  return (
    <div
      className={`rounded-xl overflow-hidden bg-white border border-slate-200/90 p-1 flex items-center justify-center shrink-0 shadow-2xs ${className}`}
    >
      <img
        key={src}
        ref={checkImage}
        src={src}
        alt={`${cleanCompany} logo`}
        className="w-full h-full object-contain rounded-lg"
        loading="lazy"
        onError={() => markFailed(src)}
        onLoad={(e) => {
          const { naturalWidth: w, naturalHeight: h } = e.currentTarget;
          // Zero is a broken decode; under the floor on either edge is a favicon (or a wordmark strip) that cannot
          // serve as the mark. Both fall through to the next candidate / the letter tile.
          if (w === 0 || isTooSmall(w, h)) markFailed(src);
        }}
      />
    </div>
  );
}
