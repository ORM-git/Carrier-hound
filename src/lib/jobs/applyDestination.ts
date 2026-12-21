/**
 * Where an apply link GOES, decided from the URL alone (checklist #37). The job's source / provider is
 * deliberately not an input: an aggregator-sourced job can link to an employer board, and an ATS-sourced
 * job's destination is proven by its URL, not by its source field. Pure, and on the product path: JobCardContent
 * and JobDetailView both call it, so everything this module imports lands in the signed-in route's first-load
 * chunk. This line used to read "Pure; not wired into any product path" - true when it was written, false from the
 * moment the card started using it, and that is how a 65 KB registry JSON rode into the card's chunk unnoticed.
 *
 * - employer_board: exact ATS board host + first path segment equal to a registry token for that ATS.
 * - aggregator_platform: host equals, or is a dot-boundary subdomain of, an aggregator we ingest.
 * - unknown: everything else, incl. unknown tokens on shared ATS hosts, non-http(s), credentials,
 *   unparseable input. Unknown is never assumed employer.
 */
import { ATS_BOARD_TOKENS } from "./atsBoardTokens";

export type ApplyDestinationKind = "employer_board" | "aggregator_platform" | "unknown";

export interface ApplyDestination {
  kind: ApplyDestinationKind;
  domain: string | null;
  matchedToken?: string;
}

/** Aggregator sites the pipelines ingest: scripts/adapters/{adzuna,arbeitnow,remotive,remoteok,weworkremotely}.ts
 * and JobSpy sites in scripts/scraper/fetch_aggregators_and_india.py (JOBSPY_SITES). */
export const AGGREGATOR_DOMAINS = [
  "adzuna.com",
  "adzuna.in",
  "arbeitnow.com",
  "remotive.com",
  "remoteok.com",
  "weworkremotely.com",
  "linkedin.com",
  "indeed.com",
  "naukri.com",
] as const;

/** Board hosts in the documented shape <host>/<token>/... (scripts/test-board-discovery.ts fixtures). */
const ATS_BOARD_HOSTS: Record<string, string> = {
  "boards.greenhouse.io": "greenhouse",
  // Greenhouse's current board host; same <host>/<token>/... shape as boards.greenhouse.io.
  "job-boards.greenhouse.io": "greenhouse",
  "jobs.lever.co": "lever",
  "jobs.ashbyhq.com": "ashby",
};

// Same set the registry file used to be read for, from a 5 KB string instead of a 65 KB JSON: this module is
// imported by the job card, so the registry used to ride in the route's first-load chunk for two fields of it.
// data/ats-company-registry.json stays the source of truth; atsBoardTokenDrift.test.ts fails if the two disagree.
const REGISTRY_TOKENS = new Set(ATS_BOARD_TOKENS.split(","));

export function classifyApplyDestination(applyUrl: string | null | undefined): ApplyDestination {
  let url: URL;
  try {
    url = new URL(String(applyUrl ?? "").trim());
  } catch {
    return { kind: "unknown", domain: null };
  }
  if ((url.protocol !== "https:" && url.protocol !== "http:") || url.username || url.password || !url.hostname) {
    return { kind: "unknown", domain: null };
  }
  const host = url.hostname; // already lowercased by URL

  const ats = ATS_BOARD_HOSTS[host];
  if (ats) {
    // Raw segment, not decoded: registry tokens are plain slugs, so an encoded segment stays unknown.
    const token = (url.pathname.split("/")[1] || "").toLowerCase();
    return token && REGISTRY_TOKENS.has(`${ats}:${token}`)
      ? { kind: "employer_board", domain: host, matchedToken: token }
      : { kind: "unknown", domain: host };
  }

  if (AGGREGATOR_DOMAINS.some((d) => host === d || host.endsWith(`.${d}`))) {
    return { kind: "aggregator_platform", domain: host };
  }
  return { kind: "unknown", domain: host };
}

/** The unknown-kind label. Owner (3 Dec): never rendered to users; renderers compare against this. */
export const UNVERIFIED_APPLY_LABEL = "Unverified apply link";

/** Honest display of the INITIAL URL only. Never proof of employer ownership or the final redirect. */
export function applyDestinationLabel(applyUrl: string | null | undefined): string {
  const { kind } = classifyApplyDestination(applyUrl);
  return kind === "employer_board" ? "Registered ATS link" : kind === "aggregator_platform" ? "Aggregator link" : UNVERIFIED_APPLY_LABEL;
}

const ATTRIBUTION_SOURCES: Array<{ domain: string; name: string }> = [
  { domain: "remoteok.com", name: "Remote OK" },
  { domain: "weworkremotely.com", name: "We Work Remotely" },
  { domain: "arbeitnow.com", name: "Arbeitnow" },
];

/** Source credit for the feeds whose terms ask for a followed link back. Derived from the URL host only. */
export function feedSourceAttribution(applyUrl: string | null | undefined): { name: string; href: string } | null {
  const d = classifyApplyDestination(applyUrl);
  if (d.kind !== "aggregator_platform" || !d.domain) return null;
  const hit = ATTRIBUTION_SOURCES.find((s) => d.domain === s.domain || d.domain!.endsWith(`.${s.domain}`));
  return hit ? { name: hit.name, href: String(applyUrl).trim() } : null;
}
