"use client";

import AdminDataView, { DataTable, Stat } from "../AdminDataView";

interface Scrapers {
  health: { status: string; reason?: string; lastSuccessAt?: string; lastFailureAt?: string; consecutiveFailures?: number };
  latest: Record<string, unknown> | null;
  perSourceLatest: Record<string, unknown>;
  recentRuns: Record<string, unknown>[];
}

export default function ScrapersPage() {
  return (
    <AdminDataView<Scrapers>
      title="Scraper health"
      subtitle="Ingest runs and overall status (3 failures in the window or no success in 30 hours is degraded)."
      url="/api/admin/scrapers"
      render={(d) => (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Stat label="Status" value={d.health.status} />
            <Stat label="Last success" value={d.health.lastSuccessAt ? new Date(d.health.lastSuccessAt).toLocaleString("en-IN", { timeZone: "Asia/Kolkata" }) : "none"} />
            <Stat label="Consecutive failures" value={d.health.consecutiveFailures ?? 0} />
            <Stat label="Jobs active (latest run)" value={String(d.latest?.total_active ?? "n/a")} />
          </div>
          {d.health.reason && <p className="text-sm text-amber-700">{d.health.reason}</p>}
          <h2 className="text-sm font-semibold text-slate-700">Latest run, per source</h2>
          <DataTable rows={Object.entries(d.perSourceLatest).filter(([, v]) => typeof v !== "object").map(([source, count]) => ({ source, count }))} empty="No per-source counts recorded." />
          <h2 className="text-sm font-semibold text-slate-700">Recent runs</h2>
          <DataTable rows={d.recentRuns} />
        </>
      )}
    />
  );
}
