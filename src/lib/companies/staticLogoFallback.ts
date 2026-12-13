import { STATIC_LOGO_FILES, STATIC_LOGO_NON_SQUARE } from "./staticLogoFiles";

/**
 * Same-origin fallback logo (checklist: mirrored logos). Candidate order in CompanyLogo stays
 * stored logo -> job logo -> domain service -> [static mirror] -> letter tile; the static file is only offered
 * when the domain is in the generated file list, so no 404 probing. Off unless NEXT_PUBLIC_STATIC_LOGO_FALLBACK=true.
 *
 * The mirror is the LAST candidate: the domain service is tried first, and the mirror only shows when that
 * fails. A mirrored file that is a wordmark rather than a mark is never offered at all (STATIC_LOGO_NON_SQUARE),
 * because a 7:1 wordmark in a 22px square tile reads as a smear.
 */
const BY_DOMAIN: ReadonlyMap<string, string> = new Map(
  STATIC_LOGO_FILES.map((f) => [f.replace(/\.png$/, ""), f] as [string, string])
);

const NON_SQUARE: ReadonlySet<string> = new Set(STATIC_LOGO_NON_SQUARE);

/** Widest pixel aspect ratio a mirrored file may have and still be used as a tile logo. */
export const STATIC_LOGO_MAX_ASPECT = 1.6;

export function staticLogoFor(domain: string | null | undefined): string | null {
  const d = (domain || "").trim().toLowerCase().replace(/^www\./, "");
  const file = d ? BY_DOMAIN.get(d) : undefined;
  if (!file || NON_SQUARE.has(file)) return null;
  return `/company-logos-static/${file}`;
}

/** Appends the static candidate last, after the domain service, never ahead of stored/job logos or the domain service. */
export function withStaticCandidate(candidates: string[], staticUrl: string | null): string[] {
  if (!staticUrl || candidates.includes(staticUrl)) return candidates;
  return [...candidates, staticUrl];
}
