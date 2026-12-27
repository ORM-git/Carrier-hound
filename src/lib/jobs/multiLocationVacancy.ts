/**
 * Row 20 offline multi-location vacancy contract. Pure and UNWIRED: nothing imports it, and it writes, dedupes
 * and serves nothing. It groups explicit source listings into canonical vacancy CANDIDATES with one child entry
 * per location. Grouping is exact-match only (no thresholds) and conservative: anything missing, ambiguous or
 * conflicting is returned as unknown with provenance, never merged.
 *
 * Source identity is (source, source_job_id): jobs_source_source_job_id_unique.
 * Repost / cross-board semantics follow the row 39 contract (PR #915), re-expressed here, not imported.
 */
import { cleanLocationKey, cleanTitle } from "@/lib/jobs/highVolumeEnrichment";

export const CONTRACT_VERSION = "row20-multi-location-v1";

export interface SourceListing {
  rowId: string;
  source: string;
  sourceJobId: string;
  /** Explicit employer identity (e.g. a company id). Compared exactly; never inferred from name or industry. */
  employerKey: string | null;
  normalizedTitle: string | null;
  /** Optional explicit canonical vacancy id from the source (e.g. a requisition id). */
  canonicalVacancyId?: string | null;
  locationText: string | null;
  /** Explicit single-location key. Required: a key is never derived from free text. */
  locationKey: string | null;
  workModel: string | null;
  isActive: boolean;
  status: string;
  postedAt: string | null;
  firstSeenAt: string;
  lastSeenAt: string | null;
  applyUrl: string | null;
}

/** Explicit matching inputs. No defaults. */
export interface GroupingPolicy {
  policyVersion: string;
  /** Location keys that are not one place (e.g. "unspecified", "multiple locations"). */
  ambiguousLocationKeys: string[];
  /** Titles too generic to group on. */
  ambiguousTitles: string[];
}

export interface LocationEntry {
  /** Normalized with cleanLocationKey (NFC, lowercase, whitespace); only used to compare. */
  locationKey: string;
  /** Source-provided values, unchanged. */
  sourceLocationKey: string;
  locationText: string | null;
  workModel: string | null;
  row: SourceListing;
}

export interface VacancyCandidate {
  employerKey: string;
  normalizedTitle: string;
  canonicalVacancyId: string | null;
  locations: LocationEntry[];
}

export type UnknownReason =
  | "missing_evidence"
  | "ambiguous_location"
  | "ambiguous_title"
  | "conflicting_work_model"
  | "conflicting_canonical_identity";

export interface GroupingResult {
  contractVersion: string;
  policyVersion: string | null;
  status: "ok" | "invalid";
  reason?: string;
  vacancies: VacancyCandidate[];
  /** Same (source, source_job_id) seen again: an update, not a new vacancy or location. */
  exactDuplicates: Array<{ row: SourceListing; ofRowId: string }>;
  /** Same employer/title/location already live on a different source. */
  crossBoardDuplicates: Array<{ row: SourceListing; ofRowId: string; priorRowIds: string[] }>;
  /** Same employer/title/location existed before: expired, or same source under a new source_job_id. */
  repostCandidates: Array<{ row: SourceListing; priorRowIds: string[] }>;
  /** Not grouped. conflictsWith names the rejected grouping candidates. */
  unknown: Array<{ row: SourceListing; reason: UnknownReason; detail: string; conflictsWith: string[] }>;
}

const str = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const live = (r: SourceListing) => r.isActive && r.status === "active";

function missing(r: SourceListing): string | null {
  if (!r || typeof r !== "object") return "row is not an object";
  for (const k of ["rowId", "source", "sourceJobId", "employerKey", "normalizedTitle", "locationKey", "status"] as const)
    if (!str(r[k])) return `${k} is missing`;
  if (typeof r.isActive !== "boolean") return "isActive is missing";
  if (!Number.isFinite(Date.parse(String(r.firstSeenAt)))) return "firstSeenAt is missing or unparseable";
  return null;
}

export function groupMultiLocationVacancies(rows: SourceListing[], policy: unknown): GroupingResult {
  const p = policy as GroupingPolicy | null;
  const result: GroupingResult = {
    contractVersion: CONTRACT_VERSION, policyVersion: str(p?.policyVersion) ? p!.policyVersion : null, status: "ok",
    vacancies: [], exactDuplicates: [], crossBoardDuplicates: [], repostCandidates: [], unknown: [],
  };
  if (!str(p?.policyVersion) || !Array.isArray(p!.ambiguousLocationKeys) || !Array.isArray(p!.ambiguousTitles))
    return { ...result, status: "invalid", reason: "policy needs policyVersion, ambiguousLocationKeys[] and ambiguousTitles[]" };
  if (!Array.isArray(rows)) return { ...result, status: "invalid", reason: "rows must be an array" };

  const badLocs = new Set(p!.ambiguousLocationKeys.map(cleanLocationKey));
  const badTitles = new Set(p!.ambiguousTitles.map(cleanTitle));
  const unknown = (row: SourceListing, reason: UnknownReason, detail: string, conflictsWith: string[] = []) =>
    result.unknown.push({ row, reason, detail, conflictsWith });

  const valid: SourceListing[] = [];
  for (const r of rows) {
    const gap = missing(r);
    if (gap) unknown(r, "missing_evidence", gap);
    else valid.push(r);
  }
  valid.sort((a, b) => Date.parse(a.firstSeenAt) - Date.parse(b.firstSeenAt) || a.rowId.localeCompare(b.rowId));

  const identities = new Map<string, string>();
  const vacancies = new Map<string, { v: VacancyCandidate; rowIds: string[]; history: Map<string, SourceListing[]> }>();
  for (const r of valid) {
    const id = `${r.source}\u0000${r.sourceJobId}`;
    const seen = identities.get(id);
    if (seen) { result.exactDuplicates.push({ row: r, ofRowId: seen }); continue; }
    identities.set(id, r.rowId);

    const loc = cleanLocationKey(r.locationKey);
    const title = cleanTitle(r.normalizedTitle);
    // A combined multi-location string (Lever joins allLocations with "; ", scripts/adapters/lever.ts) is not one place.
    if (!loc || badLocs.has(loc) || loc.includes(";")) { unknown(r, "ambiguous_location", `location key "${r.locationKey}" is not one place`); continue; }
    if (!title || badTitles.has(title)) { unknown(r, "ambiguous_title", `title "${r.normalizedTitle}" is too generic to group`); continue; }

    const vk = JSON.stringify([r.employerKey!.trim(), title]);
    let g = vacancies.get(vk);
    if (!g) {
      g = { v: { employerKey: r.employerKey!.trim(), normalizedTitle: title, canonicalVacancyId: null, locations: [] }, rowIds: [], history: new Map() };
      vacancies.set(vk, g);
    }
    const cid = str(r.canonicalVacancyId) ? r.canonicalVacancyId : null;
    if (cid && g.v.canonicalVacancyId && cid !== g.v.canonicalVacancyId) {
      unknown(r, "conflicting_canonical_identity", `canonical id ${cid} differs from ${g.v.canonicalVacancyId}`, [...g.rowIds]);
      continue;
    }
    const prior = g.history.get(loc);
    if (!prior) {
      if (cid) g.v.canonicalVacancyId = cid;
      g.v.locations.push({ locationKey: loc, sourceLocationKey: r.locationKey!, locationText: r.locationText, workModel: r.workModel, row: r });
      g.rowIds.push(r.rowId);
      g.history.set(loc, [r]);
      continue;
    }
    const entry = g.v.locations.find((e) => e.locationKey === loc)!;
    if (entry.workModel !== r.workModel) {
      unknown(r, "conflicting_work_model", `work model ${r.workModel} vs ${entry.workModel} at ${loc}`, [entry.row.rowId]);
      continue;
    }
    const priorRowIds = prior.map((x) => x.rowId);
    const liveElsewhere = prior.find((x) => live(x) && x.source !== r.source);
    if (liveElsewhere) result.crossBoardDuplicates.push({ row: r, ofRowId: liveElsewhere.rowId, priorRowIds });
    else result.repostCandidates.push({ row: r, priorRowIds });
    prior.push(r);
  }
  result.vacancies = Array.from(vacancies.values()).filter((g) => g.v.locations.length > 0).map((g) => g.v);
  return result;
}
