"use client";

import { adminAuthHeaders } from "../adminAuthHeaders";
import { useState } from "react";
import AdminDataView, { fmtCell } from "../AdminDataView";

type Row = { id: string; code: string; percent: number; active: boolean; max_redemptions: number | null; note: string | null; created_at: string; open_orders: number; paid_orders: number };

export default function AdminPromoCodesPage() {
  const [tick, setTick] = useState(0);
  const [msg, setMsg] = useState("");
  const [newCode, setNewCode] = useState("");
  const [newLimit, setNewLimit] = useState("");

  async function call(method: "POST" | "PATCH", body: Record<string, unknown>, ok: string) {
    setMsg("");
    const res = await fetch("/api/admin/promo-codes", { method, credentials: "same-origin", headers: { "Content-Type": "application/json", ...(await adminAuthHeaders()) }, body: JSON.stringify(body) });
    const out = await res.json().catch(() => ({}));
    setMsg(res.ok ? `${ok}${out.code ? `: ${out.code}` : ""}` : out.error || `Failed (${res.status})`);
    setTick((n) => n + 1);
  }

  return (
    <div className="space-y-3">
      <div className="flex flex-wrap items-end gap-2 text-sm">
        <label className="space-y-1"><span className="block text-xs text-slate-500">Code (empty = generate)</span>
          <input className="border rounded px-3 py-2 w-48" value={newCode} onChange={(e) => setNewCode(e.target.value)} placeholder="CM-XXXXXXXX" aria-label="New code" /></label>
        <label className="space-y-1"><span className="block text-xs text-slate-500">Max uses in total (empty = no limit)</span>
          <input className="border rounded px-3 py-2 w-40" value={newLimit} onChange={(e) => setNewLimit(e.target.value)} inputMode="numeric" aria-label="Max uses" /></label>
        <button className="border rounded px-3 py-2" onClick={() => { void call("POST", { code: newCode || undefined, percent: 40, maxRedemptions: newLimit || null }, "Created"); setNewCode(""); setNewLimit(""); }}>Create 40% code</button>
      </div>
      {msg && <p className="text-sm text-slate-700" role="status">{msg}</p>}
      <AdminDataView<{ tableReady: boolean; rows: Row[] }>
        title="Promo codes"
        subtitle="40% off the first payment on any plan. One use per user. A code and the spin offer are never combined. Rename or regenerate changes the text at once; the old text stops working."
        url={`/api/admin/promo-codes?r=${tick}`}
        render={(d) => (
          <>
            {!d.tableReady && <p className="text-xs text-amber-700">The promo_codes table is not applied yet.</p>}
            {d.rows.length === 0 ? <p className="text-sm text-slate-500 py-2">No codes.</p> : (
              <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
                <table className="min-w-full text-xs">
                  <thead><tr className="text-left text-slate-500 border-b border-slate-200 bg-slate-50">
                    {["code", "percent", "status", "max uses", "unpaid checkouts", "paid", "created", ""].map((c) => <th key={c} className="px-3 py-2 font-semibold whitespace-nowrap">{c}</th>)}
                  </tr></thead>
                  <tbody>
                    {d.rows.map((r) => (
                      <tr key={r.id} className="border-b border-slate-100 align-top">
                        <td className="px-3 py-2 font-mono">{r.code}</td><td className="px-3 py-2">{r.percent}%</td>
                        <td className="px-3 py-2">{r.active ? "active" : "disabled"}</td><td className="px-3 py-2">{r.max_redemptions ?? "no limit"}</td>
                        <td className="px-3 py-2">{r.open_orders}</td><td className="px-3 py-2">{r.paid_orders}</td><td className="px-3 py-2">{fmtCell(r.created_at)}</td>
                        <td className="px-3 py-2 space-x-1 whitespace-nowrap">
                          <button className="border rounded px-2 py-1" onClick={() => { const c = window.prompt("New name for this code (letters, digits, dash; 4 to 24)", r.code); if (c) void call("PATCH", { id: r.id, code: c }, "Renamed"); }}>Rename</button>
                          <button className="border rounded px-2 py-1" onClick={() => { if (window.confirm(`Replace ${r.code} with a new random name? The old text stops working.`)) void call("PATCH", { id: r.id, regenerate: true }, "New name"); }}>New name</button>
                          <button className="border rounded px-2 py-1" onClick={() => void call("PATCH", { id: r.id, active: !r.active }, r.active ? "Disabled" : "Enabled")}>{r.active ? "Disable" : "Enable"}</button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </>
        )}
      />
    </div>
  );
}
