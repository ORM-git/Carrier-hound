"use client";

import AdminDataView, { DataTable, Stat } from "../AdminDataView";

interface Usage {
  windowDays: number; truncated: boolean; totalTokens: number;
  limits: { dailyTokenCap: number; maxConcurrency: number; globallyDisabled: boolean; source: string };
  byDay: Record<string, { calls: number; tokens: number; failed: number }>;
  byFeature: Record<string, { calls: number; tokens: number }>;
  topUsers: { userId: string; calls: number; tokens: number }[];
}

export default function AiUsagePage() {
  return (
    <AdminDataView<Usage>
      title="AI usage and cost controls"
      subtitle="Last 7 days of generations. Limits are read from the environment; changing them needs a deploy."
      url="/api/admin/ai-usage?days=7"
      render={(d) => (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Stat label="Tokens (7 days)" value={d.totalTokens.toLocaleString("en-IN")} />
            <Stat label="Daily token cap" value={d.limits.dailyTokenCap.toLocaleString("en-IN")} />
            <Stat label="Max concurrency" value={d.limits.maxConcurrency} />
            <Stat label="AI kill switch" value={d.limits.globallyDisabled ? "ON (AI disabled)" : "off"} />
          </div>
          {d.truncated && <p className="text-xs text-amber-700">More than 10,000 generations in the window; totals cover the latest 10,000.</p>}
          <h2 className="text-sm font-semibold text-slate-700">By day</h2>
          <DataTable rows={Object.entries(d.byDay).sort((a, b) => b[0].localeCompare(a[0])).map(([day, v]) => ({ day, ...v }))} />
          <h2 className="text-sm font-semibold text-slate-700">By feature</h2>
          <DataTable rows={Object.entries(d.byFeature).map(([feature, v]) => ({ feature, ...v }))} />
          <h2 className="text-sm font-semibold text-slate-700">Top users by tokens</h2>
          <DataTable rows={d.topUsers} />
        </>
      )}
    />
  );
}
