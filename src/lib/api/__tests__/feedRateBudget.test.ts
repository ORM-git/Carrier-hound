// The feed page fans out: one to three recommended calls on load, then one per scroll step of the endless list.
// Measured on live, 13 Dec, from one IP: 58 of 70 rapid requests answered 200 and the first 429 landed at request
// 59, so the cap was exactly SEARCH_RATE_LIMIT's 60 per minute. Scrolling hard produced 15 page requests in 20
// seconds (45/min) before the load bursts and the client's single retry - a reader, not a scraper. FEED_RATE_LIMIT
// is the feed-sized budget; the suggestion routes keep their own smaller caps and their own keys.
import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";

import {
  FEED_RATE_LIMIT,
  SEARCH_RATE_LIMIT,
  checkSharedRateLimit,
  searchRateLimitStore,
} from "@/lib/api/sharedRateLimit";

const root = resolve(__dirname, "../../../..");
const route = (p: string) => readFileSync(resolve(root, p), "utf8");

// No Supabase client in this suite: checkSharedRateLimit falls back to the in-memory store when a memoryFallback is
// supplied, which is the same code path the routes take when the RPC is unavailable.
const memory = (key: string, max: number, windowSeconds: number) =>
  checkSharedRateLimit(key, max, windowSeconds, () => {
    const now = Date.now();
    const cur = searchRateLimitStore.get(key);
    if (!cur || cur.resetAt <= now) {
      searchRateLimitStore.set(key, { count: 1, resetAt: now + windowSeconds * 1000 });
      return { allowed: true, retryAfter: 0, currentCount: 1 };
    }
    cur.count += 1;
    return {
      allowed: cur.count <= max,
      retryAfter: Math.ceil((cur.resetAt - now) / 1000),
      currentCount: cur.count,
    };
  });

beforeEach(() => {
  searchRateLimitStore.clear();
  delete process.env.NEXT_PUBLIC_SUPABASE_URL;
  delete process.env.SUPABASE_URL;
  delete process.env.SUPABASE_SERVICE_ROLE_KEY;
  delete process.env.SUPABASE_SERVICE_KEY;
});

describe("the feed's rate-limit budget", () => {
  it("is four times the measured reader rate and above the old cap", () => {
    expect(FEED_RATE_LIMIT.windowSeconds).toBe(60);
    expect(FEED_RATE_LIMIT.maxRequests).toBe(180);
    expect(FEED_RATE_LIMIT.maxRequests).toBeGreaterThan(SEARCH_RATE_LIMIT.maxRequests);
    // 45/min measured while scrolling, so 180 is 4x with the retry and the load burst inside the margin.
    expect(FEED_RATE_LIMIT.maxRequests).toBe(45 * 4);
  });

  it("lets a fast scroll through and still stops the request after the budget", async () => {
    const allowed = [];
    for (let i = 1; i <= FEED_RATE_LIMIT.maxRequests; i++) {
      allowed.push((await memory("recommended:ip:1.2.3.4", FEED_RATE_LIMIT.maxRequests, FEED_RATE_LIMIT.windowSeconds)).allowed);
    }
    expect(allowed.every(Boolean)).toBe(true);

    const over = await memory("recommended:ip:1.2.3.4", FEED_RATE_LIMIT.maxRequests, FEED_RATE_LIMIT.windowSeconds);
    expect(over.allowed).toBe(false);
    expect(over.retryAfter).toBeGreaterThan(0);
  });

  it("would have blocked a reader's scroll under the old 60 cap, which is the defect", async () => {
    let firstBlocked = null;
    for (let i = 1; i <= 70; i++) {
      const r = await memory("recommended:ip:5.6.7.8", SEARCH_RATE_LIMIT.maxRequests, SEARCH_RATE_LIMIT.windowSeconds);
      if (!r.allowed && firstBlocked === null) firstBlocked = i;
    }
    // The live measurement put it at request 59; in-memory counting is exact, so it is the 61st.
    expect(firstBlocked).toBe(61);
  });

  it("is what both feed routes pass to the limiter, and the suggestion routes keep their own budgets", () => {
    for (const p of ["src/app/api/jobs/search/route.ts", "src/app/api/jobs/recommended/route.ts"]) {
      const src = route(p);
      expect(src, p).toContain("FEED_RATE_LIMIT.maxRequests");
      expect(src, p).not.toContain("SEARCH_RATE_LIMIT");
    }
    for (const p of ["src/app/api/jobs/suggested-searches/route.ts", "src/app/api/jobs/suggest/route.ts"]) {
      expect(route(p), p).not.toContain("FEED_RATE_LIMIT");
    }
  });
});
