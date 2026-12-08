"use client";

import { useState } from "react";
import AdminDataView, { DataTable, Stat } from "../AdminDataView";
import type { UsageAbuse } from "@/lib/admin/usageAbuse";

export default function UsageAbusePage() {
  const [hours, setHours] = useState(24);
  return (
    <div className="space-y-3">
      <label className="text-sm text-slate-600">
        Window{" "}
        <select className="border rounded px-2 py-1 text-sm" value={hours} onChange={(e) => setHours(Number(e.target.value))} aria-label="Window in hours">
          {[1, 6, 24, 72, 168].map((h) => <option key={h} value={h}>{h === 168 ? "7 days" : `${h} h`}</option>)}
        </select>
      </label>
      <AdminDataView<UsageAbuse>
        title="Usage and abuse"
        subtitle="Read-only. Visitors and rate-limit buckets show short hashes, never raw IPs or emails."
        url={`/api/admin/usage-abuse?hours=${hours}`}
        render={(d) => (
          <div className="space-y-6">
            <section className="space-y-2">
              <h2 className="text-sm font-semibold text-slate-700">Traffic (page views)</h2>
              {!d.traffic.available ? <p className="text-sm text-amber-700">The page_views table is not available.</p> : (
                <>
                  <div className="grid grid-cols-2 sm:grid-cols-3 gap-3">
                    <Stat label="Page views" value={d.traffic.totalViews} />
                    <Stat label="Unique visitors (by hash)" value={d.traffic.uniqueVisitors} />
                    <Stat label="Heavy visitors" value={d.traffic.heavyVisitors.length} />
                  </div>
                  {d.traffic.truncated && <p className="text-xs text-amber-700">Showing the newest 20,000 views only. Pick a shorter window for exact counts.</p>}
                  <h3 className="text-xs font-semibold text-slate-600">Heavy visitors (120 or more views per hour on average, a heuristic)</h3>
                  <DataTable rows={d.traffic.heavyVisitors} empty="None in this window." />
                  <h3 className="text-xs font-semibold text-slate-600">Top visitors</h3>
                  <DataTable rows={d.traffic.topVisitors} empty="No views." />
                  <h3 className="text-xs font-semibold text-slate-600">Top paths</h3>
                  <DataTable rows={d.traffic.topPaths} empty="No views." />
                  <h3 className="text-xs font-semibold text-slate-600">Views per hour (UTC)</h3>
                  <DataTable rows={d.traffic.byHour} empty="No views." />
                </>
              )}
            </section>
            <section className="space-y-2">
              <h2 className="text-sm font-semibold text-slate-700">Rate limits (live buckets)</h2>
              {!d.rateLimits.available ? <p className="text-sm text-amber-700">The rate_limits table is not available.</p> : (
                <>
                  <Stat label="Active buckets" value={d.rateLimits.activeBuckets} />
                  <DataTable rows={d.rateLimits.byClass} empty="No active buckets." />
                  <h3 className="text-xs font-semibold text-slate-600">Hottest buckets</h3>
                  <DataTable rows={d.rateLimits.hottest} empty="None." />
                </>
              )}
            </section>
            <section className="space-y-2">
              <h2 className="text-sm font-semibold text-slate-700">Blocked users</h2>
              {!d.blocked.available ? <p className="text-sm text-amber-700">The blocked_users table is not available.</p> : (
                <>
                  <Stat label="Blocked in total" value={d.blocked.total} />
                  <DataTable rows={d.blocked.recent} empty="No blocked users." />
                </>
              )}
            </section>
          </div>
        )}
      />
    </div>
  );
}
