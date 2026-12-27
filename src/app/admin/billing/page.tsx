"use client";

import AdminDataView, { DataTable, Stat } from "../AdminDataView";

interface Billing {
  windowDays: number; truncated: boolean; paidPaise: number; failedCount: number; activeSubscriptions: number | null;
  byStatus: Record<string, { count: number; amountPaise: number }>;
  byPlan: Record<string, { paidCount: number; paidPaise: number }>;
  recent: Record<string, unknown>[];
}
const inr = (paise: number) => `₹${(paise / 100).toLocaleString("en-IN")}`;

export default function BillingPage() {
  return (
    <AdminDataView<Billing>
      title="Billing"
      subtitle="Payment orders from the last 30 days. Amounts in INR."
      url="/api/admin/billing?days=30"
      render={(d) => (
        <>
          <div className="grid grid-cols-2 md:grid-cols-4 gap-3">
            <Stat label="Paid (30 days)" value={inr(d.paidPaise)} />
            <Stat label="Failed or expired orders" value={d.failedCount} />
            <Stat label="Active subscriptions" value={d.activeSubscriptions} />
            <Stat label="Paid orders" value={d.byStatus.paid?.count ?? 0} />
          </div>
          <h2 className="text-sm font-semibold text-slate-700">Paid by plan</h2>
          <DataTable rows={Object.entries(d.byPlan).map(([plan, v]) => ({ plan, orders: v.paidCount, amount: inr(v.paidPaise) }))} empty="No paid orders in this window." />
          <h2 className="text-sm font-semibold text-slate-700">Recent orders</h2>
          {d.truncated && <p className="text-xs text-amber-700">More than 2,000 orders in the window; totals cover the latest 2,000.</p>}
          <DataTable rows={d.recent} />
        </>
      )}
    />
  );
}
