"use client";

import { adminAuthHeaders } from "./adminAuthHeaders";
import { useEffect, useState } from "react";

type Row = Record<string, unknown>;
const ist = (v: string) => new Date(v).toLocaleString("en-IN", { timeZone: "Asia/Kolkata", hour12: false });
export const fmtCell = (v: unknown): string =>
  v == null ? "" : typeof v === "object" ? JSON.stringify(v) : /^\d{4}-\d\d-\d\dT/.test(String(v)) && !Number.isNaN(Date.parse(String(v))) ? ist(String(v)) : String(v);

export function DataTable({ rows, empty = "No rows." }: { rows: Row[]; empty?: string }) {
  if (rows.length === 0) return <p className="text-sm text-slate-500 py-2">{empty}</p>;
  const cols = Array.from(new Set(rows.flatMap((r) => Object.keys(r))));
  return (
    <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
      <table className="min-w-full text-xs">
        <thead>
          <tr className="text-left text-slate-500 border-b border-slate-200 bg-slate-50">
            {cols.map((c) => <th key={c} className="px-3 py-2 font-semibold whitespace-nowrap">{c}</th>)}
          </tr>
        </thead>
        <tbody>
          {rows.map((r, i) => (
            <tr key={i} className="border-b border-slate-100 align-top">
              {cols.map((c) => <td key={c} className="px-3 py-2 text-slate-700 max-w-xs break-words">{fmtCell(r[c])}</td>)}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function Stat({ label, value }: { label: string; value: string | number | null | undefined }) {
  return (
    <div className="rounded-lg border border-slate-200 bg-white px-4 py-3">
      <p className="text-xs text-slate-500">{label}</p>
      <p className="text-lg font-bold text-slate-900">{value ?? "n/a"}</p>
    </div>
  );
}

/** Fetches an admin JSON endpoint (cookie session) and hands the parsed body to a render function. */
export default function AdminDataView<T>({ title, subtitle, url, render, reloadToken = 0 }: { title: string; subtitle?: string; url: string; render: (data: T) => React.ReactNode; reloadToken?: number }) {
  const [data, setData] = useState<T | null>(null);
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  useEffect(() => {
    let cancelled = false;
    setLoading(true);
    adminAuthHeaders().then((headers) => fetch(url, { credentials: "same-origin", headers }))
      .then(async (res) => {
        const body = await res.json().catch(() => ({}));
        if (!res.ok) throw new Error(body?.error || `Request failed (${res.status})`);
        if (!cancelled) { setData(body as T); setError(""); }
      })
      .catch((e: Error) => { if (!cancelled) setError(e.message); })
      .finally(() => { if (!cancelled) setLoading(false); });
    return () => { cancelled = true; };
  }, [url, reloadToken]);
  return (
    <div className="max-w-7xl mx-auto px-4 sm:px-6 lg:px-8 py-6 space-y-4">
      <div>
        <h1 className="text-xl font-bold text-slate-900">{title}</h1>
        {subtitle && <p className="text-sm text-slate-500">{subtitle}</p>}
      </div>
      {loading && <p className="text-sm text-slate-500">Loading...</p>}
      {error && <p className="text-sm text-red-600" role="alert">{error}</p>}
      {data && !error && render(data)}
    </div>
  );
}
