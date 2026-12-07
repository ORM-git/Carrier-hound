import { STATIC_LOGO_FILES } from "./staticLogoFiles";

/**
 * Same-origin fallback logo (checklist: mirrored logos). Candidate order in CompanyLogo stays
 * stored logo -> job logo -> [static mirror] -> domain service -> letter tile; the static file is only offered
 * when the domain is in the generated file list, so no 404 probing. Off unless NEXT_PUBLIC_STATIC_LOGO_FALLBACK=true.
 */
const BY_DOMAIN: ReadonlyMap<string, string> = new Map(
  STATIC_LOGO_FILES.map((f) => [f.replace(/\.png$/, ""), f] as [string, string])
);

export function staticLogoFor(domain: string | null | undefined): string | null {
  const d = (domain || "").trim().toLowerCase().replace(/^www\./, "");
  const file = d ? BY_DOMAIN.get(d) : undefined;
  return file ? `/company-logos-static/${file}` : null;
}

/** Puts the static candidate just before the domain-service candidate (or last), never ahead of stored/job logos. */
export function withStaticCandidate(candidates: string[], staticUrl: string | null, domainServiceUrl: string | null): string[] {
  if (!staticUrl || candidates.includes(staticUrl)) return candidates;
  const at = domainServiceUrl ? candidates.indexOf(domainServiceUrl) : -1;
  if (at < 0) return [...candidates, staticUrl];
  return [...candidates.slice(0, at), staticUrl, ...candidates.slice(at)];
}
