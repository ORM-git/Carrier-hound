/**
 * The admin client cache, in its own module so a test setup can clear it without loading supabase-js (22 Dec 2026).
 *
 * Why it is separate: `tests/setup.ts` has to clear this between tests, and importing `serviceHandler` there would load
 * `@supabase/supabase-js` before a test file's `vi.mock` is registered, which silently disables the mock for every file
 * that mocks it. This module has no imports, so the setup can depend on it and nothing else.
 */
const cache = new Map<string, unknown>();
export const ADMIN_CLIENT_CACHE_MAX = 8;

export function readCachedAdminClient(key: string): unknown {
  return cache.get(key);
}

export function writeCachedAdminClient(key: string, client: unknown): void {
  // Bounded: a process handed many distinct envs (tests) must not grow this without limit.
  if (cache.size >= ADMIN_CLIENT_CACHE_MAX) cache.clear();
  cache.set(key, client);
}

/** Test seam: forget every cached client, so a cell can assert what a second call returns. */
export function _resetSupabaseAdminClientCache(): void {
  cache.clear();
}
