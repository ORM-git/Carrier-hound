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
// ':' separates key parts and '*' is the planner's wildcard, so neither may appear inside a part.
const part = (name: string, v: unknown) => {
  if (!str(v) || /[:*\s]/.test(v)) throw new CacheKeyError("INVALID_KEY_PART", `${name} must be non-empty without ':', '*' or whitespace`);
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
  | { type: "mapping_version_bump"; mappingVersion: string };

export type PlanAction = "would_invalidate" | "superseded_by_new_key" | "unknown";

export function planInvalidation(events: WriteEvent[]) {
  const steps = (Array.isArray(events) ? events : []).flatMap((e, i) => {
    const s = (pattern: string | null, action: PlanAction, reason: string) => ({ event: i, type: (e as { type?: string })?.type ?? null, pattern, action, reason });
    const id = (v: unknown) => (str(v) && !/[:*\s]/.test(v) ? v : null);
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

/** Row 73 verification matrix entry. Never closed by this bundle. */
export const ROW73_MATRIX = {
  row: "73",
  closeout: "Partial",
  provenOffline: ["deterministic key model tied to inputs hash, versions and computedAt", "cross-user share of personalized entries rejected by type and at runtime",
    "TTL staleness from supplied timestamps", "DRY_RUN_ONLY invalidation plan per write event", "miss caching unknown without a source rule"],
  activationNeeds: ["owner storage choice (docs/proposed/shared_cache_schema.md)", "credential provisioning in the vault", "route wiring by the route owners"],
  unprovenLive: ["any live cache hit or miss", "latency improvement", "production capacity and eviction behaviour", "invalidation delivery on real writes"],
  claim: CLAIM,
} as const;
