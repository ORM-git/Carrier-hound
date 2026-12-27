/**
 * Shared cache contract (checklist row 73). Pure and UNWIRED: nothing imports it; it connects to no cache, reads no
 * env or credential, and reads no clock. #935 sharedCacheEvidence checks spec completeness; this adds the key model,
 * cross-user safety, TTL staleness, a DRY_RUN_ONLY invalidation planner and miss-caching policy.
 * Key identity mirrors the row 68 snapshot (#974): inputs hash + versions + caller-supplied computedAt.
 * Every output is contract_only: never a live cache, latency proof or activation evidence.
 * See docs/proposed/shared_cache_schema.md. Existing runtime caches (cache/redis.ts, cache/swr.ts, service.ts) are untouched.
 */

export const CONTRACT_VERSION = "shared-cache-contract-v1";
export const KEY_PREFIX = "cc:v1";
export const CLAIM = "contract_only" as const;

// shortcut: same EvidenceState as #938 dataEvidence.ts; import from there once #938 merges.
export type EvidenceState = "present" | "unknown" | "conflicting" | "stale" | "blocked";

interface KeyBase {
  /** e.g. "ranking" or "job". */
  namespace: string;
  /** What the entry is about: a job id, a query hash. */
  subjectId: string;
  inputsHash: string;
  /** Retriever, score and mapping versions; all part of the key. */
  versions: Record<string, string>;
  /** Caller-supplied; never read from a clock here. */
  computedAt: string;
}
/** Non-personalized: no user or preference input can be attached (type level). */
export interface SharedKeyInput extends KeyBase { scope: "shared"; userId?: never; prefsHash?: never }
/** Anything user-scoped or preference-derived. Always carries its owner. */
export interface UserKeyInput extends KeyBase { scope: "user"; userId: string; prefsHash?: string }
export type CacheKeyInput = SharedKeyInput | UserKeyInput;

export class CacheKeyError extends Error {
  constructor(public readonly code: "PERSONALIZED_SHARED_KEY" | "INVALID_KEY_PART", message: string) { super(`${code}: ${message}`); this.name = "CacheKeyError"; }
}

const str = (v: unknown): v is string => typeof v === "string" && v.trim().length > 0;
const time = (v: unknown) => (str(v) ? Date.parse(v) : NaN);
// ':' separates key parts and '*', '?', '[', ']' are Redis glob characters, so none may appear inside a part.
const UNSAFE = /[:*?[\]\s]/;
const part = (name: string, v: unknown) => {
  if (!str(v) || UNSAFE.test(v)) throw new CacheKeyError("INVALID_KEY_PART", `${name} must be non-empty without ':', '*', '?', '[', ']' or whitespace`);
  return v;
};

/** Builds a deterministic key. A personalized input with scope "shared" is rejected at runtime as well as by type. */
export function buildCacheKey(input: CacheKeyInput): string {
  const raw = input as unknown as Record<string, unknown>;
  if (raw.scope !== "user" && (raw.userId !== undefined || raw.prefsHash !== undefined))
    throw new CacheKeyError("PERSONALIZED_SHARED_KEY", "user or preference input cannot be stored under a shared key");
  if (raw.scope !== "shared" && raw.scope !== "user") throw new CacheKeyError("INVALID_KEY_PART", "scope must be shared or user");
  const t = time(input.computedAt);
  if (!Number.isFinite(t)) throw new CacheKeyError("INVALID_KEY_PART", "computedAt must be a timestamp");
  const versions = Object.entries(input.versions ?? {}).sort(([a], [b]) => a.localeCompare(b)).map(([k, v]) => `${part("version name", k)}=${part(`version ${k}`, v)}`);
  if (!versions.length) throw new CacheKeyError("INVALID_KEY_PART", "at least one version is required");
  // Owner and prefs are separate parts so no userId/prefsHash pair can spell another user's key.
  const scope = input.scope === "user" ? `u-${part("userId", input.userId)}` : "shared";
  const prefs = input.scope === "user" && input.prefsHash !== undefined ? `p-${part("prefsHash", input.prefsHash)}` : "p-none";
  return [KEY_PREFIX, part("namespace", input.namespace), scope, prefs, part("subjectId", input.subjectId), part("inputsHash", input.inputsHash), versions.join(","), new Date(t).toISOString().replace(/:/g, "")].join(":");
}

/** TTL staleness from caller-supplied timestamps only. Input changes need no check here: they yield a new key. */
export function entryFreshness(entry: { computedAt: string; ttlSeconds: number } | null | undefined, now: string | null | undefined) {
  const out = (state: EvidenceState, reason: string) => ({ contractVersion: CONTRACT_VERSION, row: "73", claim: CLAIM, state, reason });
  if (!entry || !Number.isFinite(time(entry.computedAt)) || !(Number.isSafeInteger(entry.ttlSeconds) && entry.ttlSeconds > 0)) return out("unknown", "entry needs computedAt and ttlSeconds > 0");
  if (!Number.isFinite(time(now))) return out("blocked", "caller must supply now");
  const age = time(now) - time(entry.computedAt);
  if (age < 0) return out("conflicting", "computedAt is after the supplied now");
  return age >= entry.ttlSeconds * 1000 ? out("stale", "older than ttlSeconds") : out("present", "within ttlSeconds");
}

// ---------------------------------------------------------------------------------------------------------------
// Invalidation planner: DRY_RUN_ONLY. It names key patterns; it never deletes, writes or connects.

export type WriteEvent =
  | { type: "job_update"; jobId: string }
  | { type: "job_expiry"; jobId: string }
  | { type: "profile_change"; userId: string }
  | { type: "mapping_version_bump"; mappingVersion: string }
  | { type: "ingestion_wave"; poolVersion: string }
  | { type: "score_revision_bump"; scoreRevision: string };

export type PlanAction = "would_invalidate" | "superseded_by_new_key" | "unknown";

export function planInvalidation(events: WriteEvent[]) {
  const steps = (Array.isArray(events) ? events : []).flatMap((e, i) => {
    const s = (pattern: string | null, action: PlanAction, reason: string) => ({ event: i, type: (e as { type?: string })?.type ?? null, pattern, action, reason });
    const id = (v: unknown) => (str(v) && !UNSAFE.test(v) ? v : null);
    switch (e?.type) {
      case "job_update":
        if (!id(e.jobId)) return [s(null, "unknown", "job_update without a valid jobId")];
        return [
          s(`${KEY_PREFIX}:job:*:p-*:${e.jobId}:*`, "would_invalidate", "per-job entries for the updated job"),
          s(`${KEY_PREFIX}:ranking:*`, "superseded_by_new_key", "ranking inputsHash changes with job content, so new reads miss old keys; old entries age out by TTL"),
        ];
      case "job_expiry":
        if (!id(e.jobId)) return [s(null, "unknown", "job_expiry without a valid jobId")];
        return [
          s(`${KEY_PREFIX}:job:*:p-*:${e.jobId}:*`, "would_invalidate", "per-job entries for the expired job"),
          s(`${KEY_PREFIX}:ranking:*`, "would_invalidate", "ranking entries do not index member jobs, so an expired job can only be removed by dropping them; refill is the row 71 drop/backfill"),
        ];
      case "profile_change":
        if (!id(e.userId)) return [s(null, "unknown", "profile_change without a valid userId")];
        return [s(`${KEY_PREFIX}:*:u-${e.userId}:p-*`, "would_invalidate", "every entry owned by this user; shared entries are untouched")];
      case "mapping_version_bump":
        if (!id(e.mappingVersion)) return [s(null, "unknown", "mapping_version_bump without a version")];
        return [s(`${KEY_PREFIX}:*`, "superseded_by_new_key", `versions are part of every key, so ${e.mappingVersion} reads miss old keys; old entries age out by TTL`)];
      case "ingestion_wave":
        if (!id(e.poolVersion)) return [s(null, "unknown", "ingestion_wave without a valid poolVersion")];
        return [s(`${KEY_PREFIX}:ranking:*`, "superseded_by_new_key", `pool version is a ranked-list key part, so reads after wave ${e.poolVersion} miss old keys; old entries age out by TTL`)];
      case "score_revision_bump":
        if (!id(e.scoreRevision)) return [s(null, "unknown", "score_revision_bump without a valid scoreRevision")];
        return [s(`${KEY_PREFIX}:ranking:*`, "superseded_by_new_key", `score revision is a ranked-list key part, so reads at ${e.scoreRevision} miss old keys; old entries age out by TTL`)];
      default:
        return [s(null, "unknown", "unrecognised write event; nothing planned")];
    }
  });
  return { contractVersion: CONTRACT_VERSION, row: "73", claim: CLAIM, mode: "DRY_RUN_ONLY" as const, steps };
}

// ---------------------------------------------------------------------------------------------------------------
// Negative caching: a miss is cached only when the source policy says so, with its own TTL.

export function missCachePolicy(policy: { source: string; cacheMisses: boolean; missTtlSeconds?: number } | null | undefined) {
  const out = (state: EvidenceState, reason: string, cacheMiss: boolean | null, missTtlSeconds: number | null = null) =>
    ({ contractVersion: CONTRACT_VERSION, row: "73", claim: CLAIM, state, reason, cacheMiss, missTtlSeconds });
  if (!policy || !str(policy.source) || typeof policy.cacheMisses !== "boolean") return out("unknown", "source policy does not state whether a miss may be cached; misses are not cached", null);
  if (!policy.cacheMisses) return out("present", `${policy.source}: misses are never cached`, false);
  if (!(Number.isSafeInteger(policy.missTtlSeconds) && policy.missTtlSeconds! > 0)) return out("unknown", `${policy.source} allows miss caching but states no missTtlSeconds`, null);
  return out("present", `${policy.source}: misses cached for ${policy.missTtlSeconds}s under the same key scope`, true, policy.missTtlSeconds!);
}

// ---------------------------------------------------------------------------------------------------------------
// Ranked-list entries (personalized feed ranking): key schema, value schema and invalidation causes.
// Unlike buildCacheKey, computedAt is NOT a key part: a reader must be able to build the key before reading.
// scoredAt lives in the value.

export type FilterValue = string | number | boolean | null | undefined | Array<string | number>;
export interface RankedListKeyInput {
  /** Owner. Ranked lists are always personalized, so they always carry their user. */
  userId: string;
  /** e.g. candidateProfileVersion(). */
  profileVersion: string;
  filters: Record<string, FilterValue>;
  /** The ingestion wave / job pool the list was ranked from. */
  poolVersion: string;
  /** Score revision, e.g. MATCH_SCORE_VERSION plus the paid/free input tier. */
  scoreRevision: string;
  /** Who may see salary in this list; caller-supplied and opaque here (no audience values are invented). */
  salaryAudience: string;
  /**
   * The ranking SHAPE this list was ordered and marked under: the relaxation ladder's rungs, their order, labels, the
   * pill, the salary-floor wording and the score revision (src/lib/jobs/rankingShape.ts). A change to any of those makes
   * a stored page wrong in the same way a new data wave does, so it belongs in the key beside the data version.
   */
  ladderConfigVersion: string;
}

/**
 * Canonical, order-independent and collision-free: keys sorted; null, undefined, "" and [] mean "no filter" and are
 * dropped; arrays are sets (deduped, sorted by typed JSON so 1 and "1" stay distinct). The result is the exact JSON,
 * URI-encoded, not a hash: two different filter sets can never share a key.
 */
export function filterSignature(filters: Record<string, FilterValue>): string {
  const entries: Array<[string, unknown]> = [];
  for (const k of Object.keys(filters ?? {}).sort()) {
    const v = filters[k];
    if (v === null || v === undefined || v === "" || (Array.isArray(v) && v.length === 0)) continue;
    const scalars = Array.isArray(v) ? v : [v];
    if (scalars.some((x) => typeof x === "number" && !Number.isFinite(x))) throw new CacheKeyError("INVALID_KEY_PART", `filter ${k} has a non-finite number`);
    entries.push([k, Array.isArray(v) ? Array.from(new Set(v.map((x) => JSON.stringify(x)))).sort().map((x) => JSON.parse(x)) : v]);
  }
  return encodeURIComponent(JSON.stringify(entries)).replace(/\*/g, "%2A");
}

/** cc:v1:ranking:u-{userId}:p-{filterSignature}:pv-{profileVersion}:pool-{poolVersion}:sr-{scoreRevision}:aud-{salaryAudience} */
export function buildRankedListKey(i: RankedListKeyInput): string {
  return [KEY_PREFIX, "ranking", `u-${part("userId", i?.userId)}`, `p-${filterSignature(i.filters)}`, `pv-${part("profileVersion", i.profileVersion)}`,
    `pool-${part("poolVersion", i.poolVersion)}`, `sr-${part("scoreRevision", i.scoreRevision)}`, `aud-${part("salaryAudience", i.salaryAudience)}`,
    `cfg-${part("ladderConfigVersion", i.ladderConfigVersion)}`].join(":");
}

/** Where a row came from: the tier it was ranked in, and which filters gave way to admit it. */
export interface RankedRowProvenance {
  id: string;
  /** 0 = the strict pool, 1+ = a wider tier. Ordering is tier-first, so this is not decoration: without it a replayed
   *  page cannot reproduce the order or the "Broader match" pill it was served with. */
  tier: number;
  /** The relaxations that admitted the row, in the ladder's own vocabulary. Empty for a strict-pool row. */
  relaxations: string[];
}

export interface RankedListValue {
  contractVersion: string;
  /** Ranked order, best-first as the ranker returned it. */
  jobIds: string[];
  /**
   * One entry per id, in the same order as jobIds. This is what makes a replayed page identical to the page that was
   * computed: the tier decides position, the relaxations decide the pill and the served `relaxed.rungs` line.
   */
  provenance: RankedRowProvenance[];
  /** Caller-supplied instant the list was scored at. */
  scoredAt: string;
  ttlSeconds: number;
  /** The revisions the list was computed with; must equal the key's parts. */
  revisions: { profileVersion: string; filterSignature: string; poolVersion: string; scoreRevision: string; salaryAudience: string; ladderConfigVersion: string };
}

const valueGaps = (v: Partial<RankedListValue> | null | undefined) => [
  !(Array.isArray(v?.jobIds) && v!.jobIds.every(str)) && "jobIds",
  Array.isArray(v?.jobIds) && new Set(v!.jobIds).size !== v!.jobIds.length && "jobIds (duplicates)",
  !Number.isFinite(time(v?.scoredAt)) && "scoredAt",
  !(Number.isSafeInteger(v?.ttlSeconds) && v!.ttlSeconds! > 0) && "ttlSeconds",
  !(v?.revisions && ["profileVersion", "filterSignature", "poolVersion", "scoreRevision", "salaryAudience", "ladderConfigVersion"].every((k) => str((v.revisions as Record<string, unknown>)[k]))) && "revisions",
  // Provenance is not optional and not partial: a value whose tiers are missing, short or in a different order from its
  // ids cannot reproduce the page, so it is unknown rather than served with a guessed tier.
  !(Array.isArray(v?.provenance) && Array.isArray(v?.jobIds) && v!.provenance.length === v!.jobIds.length) && "provenance (one entry per id)",
  Array.isArray(v?.provenance) && !v!.provenance.every((p) => str(p?.id) && Number.isSafeInteger(p?.tier) && (p!.tier as number) >= 0 && Array.isArray(p?.relaxations) && p!.relaxations.every(str)) && "provenance (entries)",
  Array.isArray(v?.provenance) && Array.isArray(v?.jobIds) && v!.provenance.map((p) => p?.id).join("\u0000") !== v!.jobIds.join("\u0000") && "provenance (order or ids differ from jobIds)",
].filter(Boolean) as string[];

export function encodeRankedListValue(v: RankedListValue): string {
  const gaps = valueGaps(v);
  if (gaps.length) throw new CacheKeyError("INVALID_KEY_PART", `ranked-list value missing or invalid: ${gaps.join(", ")}`);
  return JSON.stringify(v);
}

/** Never throws: unreadable or foreign values are unknown or stale, never served as present. */
export function decodeRankedListValue(raw: string | null | undefined) {
  const out = (state: EvidenceState, reason: string, value?: RankedListValue) => ({ contractVersion: CONTRACT_VERSION, row: "73", claim: CLAIM, state, reason, ...(value ? { value } : {}) });
  if (!str(raw)) return out("unknown", "no stored value");
  let v: RankedListValue;
  try { v = JSON.parse(raw); } catch { return out("unknown", "stored value is not JSON"); }
  const gaps = valueGaps(v);
  if (gaps.length) return out("unknown", `stored value missing or invalid: ${gaps.join(", ")}`);
  if (v.contractVersion !== CONTRACT_VERSION) return out("stale", `written by contract ${String(v.contractVersion)}`, v);
  return out("present", "valid ranked-list value", v);
}

/** A value may only be served under the key built from the same revisions. */
export function valueMatchesKey(i: RankedListKeyInput, v: RankedListValue) {
  const expected = { profileVersion: i.profileVersion, filterSignature: filterSignature(i.filters), poolVersion: i.poolVersion, scoreRevision: i.scoreRevision, salaryAudience: i.salaryAudience, ladderConfigVersion: i.ladderConfigVersion };
  const diff = (Object.keys(expected) as Array<keyof typeof expected>).filter((k) => v.revisions?.[k] !== expected[k]);
  return { contractVersion: CONTRACT_VERSION, row: "73", claim: CLAIM, state: (diff.length ? "conflicting" : "present") as EvidenceState,
    reason: diff.length ? `value revisions differ from key on ${diff.join(", ")}` : "value revisions equal key parts", diff };
}

export type InvalidationCause =
  | { type: "profile_change"; profileVersion: string }
  | { type: "ingestion_wave"; poolVersion: string }
  | { type: "score_revision_bump"; scoreRevision: string }
  | { type: "ttl_expiry"; now: string };

/** Each cause maps to exactly one defined effect: a new key (old entry unreachable, ages out) or TTL expiry of the same key. */
export function applyInvalidationCause(i: RankedListKeyInput, v: RankedListValue, cause: InvalidationCause) {
  const oldKey = buildRankedListKey(i);
  const next: RankedListKeyInput =
    cause.type === "profile_change" ? { ...i, profileVersion: cause.profileVersion }
    : cause.type === "ingestion_wave" ? { ...i, poolVersion: cause.poolVersion }
    : cause.type === "score_revision_bump" ? { ...i, scoreRevision: cause.scoreRevision }
    : i;
  const newKey = buildRankedListKey(next);
  const effect = cause.type === "ttl_expiry"
    ? { effect: "expiry" as const, entry: entryFreshness({ computedAt: v.scoredAt, ttlSeconds: v.ttlSeconds }, cause.now).state }
    : { effect: "new_key" as const, entry: "unreachable" as const };
  return { contractVersion: CONTRACT_VERSION, row: "73", claim: CLAIM, cause: cause.type, oldKey, newKey, keyChanged: oldKey !== newKey, ...effect };
}

/** Row 73 verification matrix entry. Never closed by this bundle. */
export const ROW73_MATRIX = {
  row: "73",
  closeout: "Partial",
  provenOffline: ["deterministic key model tied to inputs hash, versions and computedAt", "cross-user share of personalized entries rejected by type and at runtime",
    "TTL staleness from supplied timestamps", "DRY_RUN_ONLY invalidation plan per write event", "miss caching unknown without a source rule",
    "ranked-list key over profile version, canonical filter signature, pool version, score revision and salary audience",
    "ranked-list value schema round-trip with scoredAt and revisions", "profile change, ingestion wave, score revision bump and TTL expiry each map to a defined effect"],
  activationNeeds: ["owner storage choice (docs/proposed/shared_cache_schema.md)", "credential provisioning in the vault", "route wiring by the route owners", "activation by the owner", "observability (hit/miss/error dashboards)"],
  unprovenLive: ["any live cache hit or miss", "live hit-rate", "latency improvement", "production capacity and eviction behaviour", "invalidation delivery on real writes"],
  claim: CLAIM,
} as const;
