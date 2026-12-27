"use client";

import { useEffect, useState } from "react";
import { adminAuthHeaders } from "../adminAuthHeaders";
import { fmtCell } from "../AdminDataView";

interface Source {
  atsType: string; boards: number; enabledBoards: number; disabledBoards: number; failingBoards: number;
  lastSuccessAt: string | null; lastJobCount: number; paused: boolean; reason: string | null; pausedAt: string | null;
}
interface Payload { tableReady: boolean; truncated: boolean; sources: Source[] }

export default function SourcesPage() {
  const [data, setData] = useState<Payload | null>(null);
  const [err, setErr] = useState("");
  const [msg, setMsg] = useState("");
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState("");

  async function load() {
    setErr("");
    try {
      const res = await fetch("/api/admin/sources", { credentials: "same-origin", headers: await adminAuthHeaders() });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) { setErr(body.error || `Failed (${res.status})`); return; }
      setData(body);
    } catch {
      setErr("Could not load sources");
    }
  }
  useEffect(() => { load(); }, []);

  async function setPaused(atsType: string, paused: boolean) {
    setMsg("");
    setBusy(atsType);
    try {
      const res = await fetch("/api/admin/sources", {
        method: "PUT", credentials: "same-origin",
        headers: { "Content-Type": "application/json", ...(await adminAuthHeaders()) },
        body: JSON.stringify({ atsType, paused, reason: reasons[atsType] ?? "" }),
      });
      const body = await res.json().catch(() => ({}));
      setMsg(res.ok ? `${paused ? "Paused" : "Resumed"} ${atsType}. ${body.note ?? ""}` : body.error || `Failed (${res.status})`);
      if (res.ok) setReasons((r) => ({ ...r, [atsType]: "" }));
      await load();
    } finally {
      setBusy("");
    }
  }

  return (
    <div className="max-w-6xl mx-auto px-4 py-6 space-y-4">
      <div>
        <h1 className="text-xl font-bold text-slate-900">Sources</h1>
        <p className="text-sm text-slate-500">Pause a source type so the next ingest run skips it. Every change is written to the audit log first. A run already in progress is not stopped.</p>
      </div>
      {err && <p className="text-sm text-red-600" role="alert">{err}</p>}
      {!data && !err && <p className="text-sm text-slate-500">Loading sources...</p>}
      {data && !data.tableReady && <p className="text-xs text-amber-700">The source_controls table is not applied yet, so pausing is unavailable. Nothing is paused.</p>}
      {data?.truncated && <p className="text-xs text-amber-700">More than 20,000 boards; counts cover the first 20,000.</p>}
      {msg && <p className="text-xs text-slate-600" role="status">{msg}</p>}
      {data && data.sources.length === 0 && <p className="text-sm text-slate-500">No sources found.</p>}
      {data && data.sources.length > 0 && (
        <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
          <table className="min-w-full text-xs">
            <thead>
              <tr className="text-left text-slate-500 border-b border-slate-200 bg-slate-50">
                {["Source", "Status", "Boards", "Enabled", "Auto-disabled", "Failing", "Jobs (last run)", "Last success", "Action"].map((c) => (
                  <th key={c} className="px-3 py-2 font-semibold whitespace-nowrap">{c}</th>
                ))}
              </tr>
            </thead>
            <tbody>
              {data.sources.map((s) => (
                <tr key={s.atsType} className="border-b border-slate-100 align-top">
                  <td className="px-3 py-2 font-semibold text-slate-800">{s.atsType}</td>
                  <td className="px-3 py-2">
                    {s.paused ? <span className="text-amber-700 font-semibold">Paused{s.reason ? `: ${s.reason}` : ""}</span> : <span className="text-emerald-700">Running</span>}
                    {s.paused && s.pausedAt && <div className="text-slate-500">since {fmtCell(s.pausedAt)}</div>}
                  </td>
                  <td className="px-3 py-2">{s.boards}</td>
                  <td className="px-3 py-2">{s.enabledBoards}</td>
                  <td className="px-3 py-2">{s.disabledBoards}</td>
                  <td className="px-3 py-2">{s.failingBoards}</td>
                  <td className="px-3 py-2">{s.lastJobCount.toLocaleString("en-IN")}</td>
                  <td className="px-3 py-2 whitespace-nowrap">{s.lastSuccessAt ? fmtCell(s.lastSuccessAt) : "never"}</td>
                  <td className="px-3 py-2">
                    {s.paused ? (
                      <button disabled={!data.tableReady || busy === s.atsType} className="border rounded px-2 py-1 disabled:opacity-40" onClick={() => setPaused(s.atsType, false)}>Resume</button>
                    ) : (
                      <div className="flex gap-2">
                        <input
                          aria-label={`Reason to pause ${s.atsType}`} placeholder="Reason (required)" maxLength={300}
                          className="border rounded px-2 py-1 w-44" value={reasons[s.atsType] ?? ""}
                          onChange={(e) => setReasons((r) => ({ ...r, [s.atsType]: e.target.value }))}
                        />
                        <button
                          disabled={!data.tableReady || busy === s.atsType || !(reasons[s.atsType] ?? "").trim()}
                          className="border rounded px-2 py-1 disabled:opacity-40" onClick={() => setPaused(s.atsType, true)}
                        >Pause</button>
                      </div>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}
