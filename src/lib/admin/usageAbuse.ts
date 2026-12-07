// Read-only usage and abuse overview for the admin console. Pure functions over a Supabase admin client
// (callers must already have passed verifyAdminSession). Raw IPs are never returned: page_views stores a hash
// already, and rate-limit keys (which can embed an IP) are shown only as a class plus a short hash.
import { getKeyClass } from "@/lib/api/sharedRateLimit";

const HOUR_MS = 3_600_000;
const ROW_CAP = 20000;
/** A visitor hash averaging at least this many page views per hour in the window is listed as "heavy". Heuristic only. */
export const HEAVY_VIEWS_PER_HOUR = 120;

const missingTable = (err: any) => {
  const msg = String(err?.message || "").toLowerCase();
  return err?.code === "PGRST205" || err?.code === "42P01" || msg.includes("does not exist") || msg.includes("schema cache");
};

export async function shortHash(input: string): Promise<string> {
  const digest = await crypto.subtle.digest("SHA-256", new TextEncoder().encode(input));
  return Array.from(new Uint8Array(digest)).map((b) => b.toString(16).padStart(2, "0")).join("").slice(0, 8);
}

export function clampHours(raw: string | null | undefined): number {
  const n = parseInt(String(raw ?? ""), 10);
  return Number.isFinite(n) ? Math.min(168, Math.max(1, n)) : 24;
}

export interface UsageAbuse {
  windowHours: number;
  traffic: {
    available: boolean;
    totalViews: number;
    uniqueVisitors: number;
    truncated: boolean;
    byHour: Array<{ hour: string; views: number }>;
    topPaths: Array<{ path: string; views: number }>;
    heavyVisitors: Array<{ visitor: string; views: number; viewsPerHour: number; signedIn: boolean }>;
    topVisitors: Array<{ visitor: string; views: number; signedIn: boolean }>;
  };
  rateLimits: {
    available: boolean;
    activeBuckets: number;
    byClass: Array<{ keyClass: string; buckets: number; totalCount: number; maxCount: number }>;
    hottest: Array<{ keyClass: string; bucket: string; count: number; windowStart: string }>;
  };
  blocked: { available: boolean; total: number; recent: Array<{ userId: string; reason: string | null; blockedAt: string }> };
}

export async function getUsageAbuse(admin: any, hours = 24, now = Date.now()): Promise<UsageAbuse> {
  const since = new Date(now - hours * HOUR_MS).toISOString();
  const out: UsageAbuse = {
    windowHours: hours,
    traffic: { available: true, totalViews: 0, uniqueVisitors: 0, truncated: false, byHour: [], topPaths: [], heavyVisitors: [], topVisitors: [] },
    rateLimits: { available: true, activeBuckets: 0, byClass: [], hottest: [] },
    blocked: { available: true, total: 0, recent: [] },
  };

  // Traffic from page_views.
  const pv = await admin.from("page_views").select("path, user_id, ip_hash, created_at").gte("created_at", since).order("created_at", { ascending: false }).limit(ROW_CAP);
  if (pv.error) {
    if (!missingTable(pv.error)) throw new Error(pv.error.message);
    out.traffic.available = false;
  } else {
    const rows = (pv.data || []) as Array<{ path: string; user_id: string | null; ip_hash: string | null; created_at: string }>;
    const byHour = new Map<string, number>();
    const byPath = new Map<string, number>();
    const byVisitor = new Map<string, { views: number; signedIn: boolean }>();
    for (const r of rows) {
      const h = String(r.created_at).slice(0, 13);
      byHour.set(h, (byHour.get(h) || 0) + 1);
      byPath.set(r.path, (byPath.get(r.path) || 0) + 1);
      const v = r.ip_hash ? String(r.ip_hash).slice(0, 8) : "unknown";
      const cur = byVisitor.get(v) || { views: 0, signedIn: false };
      cur.views++;
      if (r.user_id) cur.signedIn = true;
      byVisitor.set(v, cur);
    }
    const visitors = Array.from(byVisitor.entries()).map(([visitor, x]) => ({ visitor, ...x }));
    out.traffic.totalViews = rows.length;
    out.traffic.truncated = rows.length >= ROW_CAP;
    out.traffic.uniqueVisitors = byVisitor.size;
    out.traffic.byHour = Array.from(byHour.entries()).sort((a, b) => a[0].localeCompare(b[0])).map(([hour, views]) => ({ hour: `${hour}:00Z`, views }));
    out.traffic.topPaths = Array.from(byPath.entries()).sort((a, b) => b[1] - a[1]).slice(0, 15).map(([path, views]) => ({ path, views }));
    out.traffic.topVisitors = visitors.sort((a, b) => b.views - a.views).slice(0, 15);
    out.traffic.heavyVisitors = out.traffic.topVisitors
      .map((v) => ({ ...v, viewsPerHour: Math.round((v.views / hours) * 10) / 10 }))
      .filter((v) => v.viewsPerHour >= HEAVY_VIEWS_PER_HOUR && v.visitor !== "unknown");
  }

  // Rate-limit buckets that are live right now.
  const rl = await admin.from("rate_limits").select("key, count, window_start").gt("expires_at", new Date(now).toISOString()).order("count", { ascending: false }).limit(2000);
  if (rl.error) {
    if (!missingTable(rl.error)) throw new Error(rl.error.message);
    out.rateLimits.available = false;
  } else {
    const rows = (rl.data || []) as Array<{ key: string; count: number; window_start: string }>;
    const classes = new Map<string, { buckets: number; totalCount: number; maxCount: number }>();
    for (const r of rows) {
      const c = getKeyClass(String(r.key));
      const cur = classes.get(c) || { buckets: 0, totalCount: 0, maxCount: 0 };
      cur.buckets++; cur.totalCount += Number(r.count) || 0; cur.maxCount = Math.max(cur.maxCount, Number(r.count) || 0);
      classes.set(c, cur);
    }
    out.rateLimits.activeBuckets = rows.length;
    out.rateLimits.byClass = Array.from(classes.entries()).map(([keyClass, v]) => ({ keyClass, ...v })).sort((a, b) => b.maxCount - a.maxCount);
    out.rateLimits.hottest = await Promise.all(rows.slice(0, 10).map(async (r) => ({ keyClass: getKeyClass(String(r.key)), bucket: await shortHash(String(r.key)), count: Number(r.count) || 0, windowStart: r.window_start })));
  }

  // Blocked users (ids and reasons only, no email).
  const bl = await admin.from("blocked_users").select("user_id, reason, blocked_at", { count: "exact" }).order("blocked_at", { ascending: false }).limit(10);
  if (bl.error) {
    if (!missingTable(bl.error)) throw new Error(bl.error.message);
    out.blocked.available = false;
  } else {
    out.blocked.total = typeof bl.count === "number" ? bl.count : (bl.data || []).length;
    out.blocked.recent = ((bl.data || []) as any[]).map((r) => ({ userId: r.user_id, reason: r.reason ?? null, blockedAt: r.blocked_at }));
  }
  return out;
}
