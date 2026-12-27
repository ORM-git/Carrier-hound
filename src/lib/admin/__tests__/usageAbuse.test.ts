import { describe, expect, it } from "vitest";
import { clampHours, getUsageAbuse, HEAVY_VIEWS_PER_HOUR } from "../usageAbuse";

const NOW = Date.parse("2026-12-07T10:00:00Z");

function fake(tables: Record<string, { data?: any[]; error?: any; count?: number }>) {
  return {
    from(t: string) {
      const r = tables[t] ?? { data: [] };
      const b: any = { select: () => b, gte: () => b, gt: () => b, order: () => b, limit: async () => ({ data: r.data ?? null, error: r.error ?? null, count: r.count }) };
      return b;
    },
  };
}

describe("usage and abuse overview", () => {
  it("clamps the window", () => {
    expect(clampHours(null)).toBe(24);
    expect(clampHours("0")).toBe(1);
    expect(clampHours("9999")).toBe(168);
    expect(clampHours("6")).toBe(6);
  });

  it("aggregates traffic, flags heavy visitors and never returns a full hash or raw IP", async () => {
    const heavy = Array.from({ length: HEAVY_VIEWS_PER_HOUR * 2 }, (_, i) => ({ path: "/jobs", user_id: null, ip_hash: "abcdef1234567890", created_at: `2026-12-07T09:${String(i % 60).padStart(2, "0")}:00Z` }));
    const light = [{ path: "/", user_id: "u1", ip_hash: "ffffffff00000000", created_at: "2026-12-07T08:10:00Z" }];
    const out = await getUsageAbuse(fake({
      page_views: { data: [...heavy, ...light] },
      rate_limits: { data: [{ key: "events:ip:203.0.113.9", count: 40, window_start: "2026-12-07T09:59:00Z" }, { key: "search:1.2.3.4", count: 3, window_start: "2026-12-07T09:59:30Z" }] },
      blocked_users: { data: [{ user_id: "u9", reason: "abuse", blocked_at: "2026-12-06T00:00:00Z" }], count: 4 },
    }), 1, NOW);
    expect(out.traffic.totalViews).toBe(heavy.length + 1);
    expect(out.traffic.uniqueVisitors).toBe(2);
    expect(out.traffic.heavyVisitors.map((v) => v.visitor)).toEqual(["abcdef12"]);
    expect(out.rateLimits.activeBuckets).toBe(2);
    expect(out.rateLimits.hottest[0].count).toBe(40);
    expect(out.blocked.total).toBe(4);
    const json = JSON.stringify(out);
    expect(json).not.toContain("203.0.113.9");
    expect(json).not.toContain("1.2.3.4");
    expect(json).not.toContain("abcdef1234567890");
    expect(json).not.toContain("@");
  });

  it("marks a missing table unavailable and throws on other errors", async () => {
    const out = await getUsageAbuse(fake({ page_views: { error: { code: "42P01", message: "relation does not exist" } } }), 24, NOW);
    expect(out.traffic.available).toBe(false);
    expect(out.rateLimits.available).toBe(true);
    await expect(getUsageAbuse(fake({ page_views: { error: { code: "57014", message: "timeout" } } }), 24, NOW)).rejects.toThrow("timeout");
  });
});
