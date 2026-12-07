/** Flag SEARCH_CACHE_BEFORE_LIMITER_ENABLED, default OFF: strict "true" only. */
export const SEARCH_CACHE_BEFORE_LIMITER_FLAG = "SEARCH_CACHE_BEFORE_LIMITER_ENABLED";
export const searchCacheBeforeLimiterEnabled = (v: string | undefined | null): boolean => v === "true";
