/**
 * The prepool reads, cached (23 Dec).
 *
 * A signed-in feed request reads four things before it can rank anything: the reader's entitlement, the onboarding
 * preferences row, and the two resume doors. They run together, so the group's wall time is the SLOWEST of the four -
 * which is the fact this cache exists to exploit and the one a naive version gets wrong: caching two of the three
 * saves nothing at all, because the uncached one still sets the wall. All four have to be cached for the group to
 * collapse, which is why entitlement is cached here too and why its TTL is the shortest of the three.
 *
 * Measured 23 Dec on a warm pool: the prepool phase is about 478ms, of which the auth round trip is about 230 and the
 * read group about 245. Caching the group removes the 245; it does not touch auth. So this is worth roughly 240ms off
 * a 1.24s page - a fifth, not half - and nothing here should be described as fixing the whole page.
 *
 * Every failure is a miss. `getRedis` returns a no-op adapter when no credentials are configured, and this module
 * treats a throwing adapter exactly like an empty cache: the read falls through to the database and the request
 * serves. The two are logged differently, once per deployment, because a no-op adapter in an environment without
 * Redis is expected and an adapter that throws in an environment with Redis is not.
 */
import { getRedis } from "@/lib/cache/redis";

/** Bumping this invalidates every cached prepool entry at once, the way the ranked-list cache carries its own version. */
export const PREPOOL_CACHE_VERSION = "v1";

/**
 * Entitlement is the only one of the three that changes for a reason the reader did not do: a plan change, a
 * cancellation or a dunning event. 45 seconds bounds a downgrade to under a minute; an upgrade is immediate through
 * invalidateFeedPrepool() rather than through expiry.
 */
export const PREPOOL_ENTITLEMENT_TTL_SECONDS = 45;

/** Preferences and the resume profile change when the reader edits them, so they can sit longer than entitlement. */
export const PREPOOL_PROFILE_TTL_SECONDS = 300;

export type FeedPrepoolKind = "entitlement" | "profile";

type RedisAdapter = ReturnType<typeof getRedis>;

const entitlementKey = (userId: string) => `cm:prepool:ent:${PREPOOL_CACHE_VERSION}:${userId}`;
const profileKey = (userId: string) => `cm:prepool:profile:${PREPOOL_CACHE_VERSION}:${userId}`;

const keyFor = (kind: FeedPrepoolKind, userId: string) =>
  kind === "entitlement" ? entitlementKey(userId) : profileKey(userId);

const ttlFor = (kind: FeedPrepoolKind) =>
  kind === "entitlement" ? PREPOOL_ENTITLEMENT_TTL_SECONDS : PREPOOL_PROFILE_TTL_SECONDS;

/**
 * Once per deployment per kind of failure. A cache that throws on every request must not write a log line on every
 * request, and the line it does write has to be distinguishable from the no-op adapter's silence.
 */
const warned = new Set<string>();
function warnOnce(reason: string, detail: unknown) {
  if (warned.has(reason)) return;
  warned.add(reason);
  const message = detail instanceof Error ? detail.message : String(detail);
  // eslint-disable-next-line no-console
  console.warn(`[feedPrepoolCache] ${reason}: falling back to the database for the rest of this deployment`, { error: message });
}

/** The adapter the route already builds, so the cache rides the same credentials as the ranked list. */
function defaultRedis(): RedisAdapter {
  return getRedis();
}

function usable(redis: RedisAdapter): boolean {
  try {
    // A no-op adapter is the expected shape in an environment without Redis: quiet, and every read a miss.
    return typeof redis?.isEnabled === "function" ? redis.isEnabled() : true;
  } catch (err) {
    warnOnce("adapter-unavailable", err);
    return false;
  }
}

/**
 * Returns the cached value, or null for a miss, a disabled adapter, a corrupt entry, or any failure. A cached value
 * that no longer parses is dropped rather than served: a shape change under a stale key must not reach a reader.
 */
export async function readFeedPrepool<T>(kind: FeedPrepoolKind, userId: string, redis?: RedisAdapter): Promise<T | null> {
  if (!userId) return null;
  const adapter = redis ?? defaultRedis();
  if (!usable(adapter)) return null;
  const key = keyFor(kind, userId);
  try {
    const raw = await adapter.get(key);
    if (!raw) return null;
    const parsed = JSON.parse(raw) as { v?: string; value?: T };
    if (!parsed || parsed.v !== PREPOOL_CACHE_VERSION || !("value" in parsed)) {
      // Not ours any more (or half-written): drop it and read through.
      await adapter.del(key).catch(() => false);
      return null;
    }
    return (parsed.value ?? null) as T | null;
  } catch (err) {
    warnOnce(`read-failed:${kind}`, err);
    return null;
  }
}

/** Writes the value with its kind's TTL. A failure is silent beyond the once-per-deployment warning. */
export async function writeFeedPrepool<T>(kind: FeedPrepoolKind, userId: string, value: T, redis?: RedisAdapter): Promise<boolean> {
  if (!userId) return false;
  const adapter = redis ?? defaultRedis();
  if (!usable(adapter)) return false;
  try {
    const payload = JSON.stringify({ v: PREPOOL_CACHE_VERSION, value });
    return await adapter.set(keyFor(kind, userId), payload, { exSeconds: ttlFor(kind) });
  } catch (err) {
    warnOnce(`write-failed:${kind}`, err);
    return false;
  }
}

/**
 * Drops both entries for a reader. Called from the paths that change entitlement state, so an upgrade is visible on
 * the reader's next request rather than after the TTL - and a cancellation is visible just as fast, which is the
 * direction that costs money when it is missed.
 */
export async function invalidateFeedPrepool(userId: string, redis?: RedisAdapter): Promise<boolean> {
  if (!userId) return false;
  const adapter = redis ?? defaultRedis();
  if (!usable(adapter)) return false;
  try {
    const results = await Promise.all([adapter.del(entitlementKey(userId)), adapter.del(profileKey(userId))]);
    return results.some(Boolean);
  } catch (err) {
    warnOnce("invalidate-failed", err);
    return false;
  }
}
