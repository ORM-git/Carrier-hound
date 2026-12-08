"use client";

import { adminAuthHeaders } from "../adminAuthHeaders";
import { useEffect, useState } from "react";

interface Info { tableReady: boolean; keys: string[]; env: Record<string, boolean | number>; overrides: { key: string; value: boolean | number }[] }
const LABELS: Record<string, string> = { ai_disabled: "AI kill switch (true = AI off)", ai_daily_token_cap: "AI daily token cap", ai_max_concurrency: "AI max concurrency" };

export default function RuntimeControls() {
  const [info, setInfo] = useState<Info | null>(null);
  const [msg, setMsg] = useState("");
  const load = () => adminAuthHeaders().then((headers) => fetch("/api/admin/runtime-controls", { credentials: "same-origin", headers })).then((r) => r.json()).then(setInfo).catch(() => setMsg("Could not load controls"));
  useEffect(() => { load(); }, []);
  async function save(key: string, raw: string | null) {
    setMsg("");
    let value: unknown = null;
    if (raw !== null) value = key === "ai_disabled" ? raw === "true" : Number(raw);
    const res = await fetch("/api/admin/runtime-controls", { method: "PUT", credentials: "same-origin", headers: { "Content-Type": "application/json", ...(await adminAuthHeaders()) }, body: JSON.stringify({ key, value }) });
    const body = await res.json().catch(() => ({}));
    setMsg(res.ok ? `Saved ${key}. ${body.note ?? ""}` : body.error || `Failed (${res.status})`);
    load();
  }
  if (!info) return <p className="text-sm text-slate-500">Loading controls...</p>;
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
      <h2 className="text-sm font-semibold text-slate-700">Runtime controls</h2>
      {!info.tableReady && <p className="text-xs text-amber-700">The admin_runtime_controls table is not applied yet. Values below are the environment values.</p>}
      {info.keys.map((k) => {
        const ov = info.overrides.find((o) => o.key === k);
        return <ControlRow key={k} k={k} env={info.env[k]} override={ov?.value} onSave={save} disabled={!info.tableReady} />;
      })}
      {msg && <p className="text-xs text-slate-600">{msg}</p>}
    </div>
  );
}

function ControlRow({ k, env, override, onSave, disabled }: { k: string; env: boolean | number; override?: boolean | number; onSave: (k: string, v: string | null) => void; disabled: boolean }) {
  const [val, setVal] = useState(String(override ?? env));
  return (
    <div className="flex flex-wrap items-center gap-2 text-xs">
      <span className="w-64 text-slate-700">{LABELS[k] ?? k}</span>
      <span className="text-slate-500">env: {String(env)} | override: {override === undefined ? "none" : String(override)}</span>
      {k === "ai_disabled" ? (
        <select className="border rounded px-2 py-1" value={val} onChange={(e) => setVal(e.target.value)}><option value="false">false</option><option value="true">true</option></select>
      ) : (
        <input aria-label={LABELS[k] ?? k} className="border rounded px-2 py-1 w-32" value={val} onChange={(e) => setVal(e.target.value)} inputMode="numeric" />
      )}
      <button disabled={disabled} className="border rounded px-2 py-1 disabled:opacity-40" onClick={() => onSave(k, val)}>Set</button>
      <button disabled={disabled || override === undefined} className="border rounded px-2 py-1 disabled:opacity-40" onClick={() => onSave(k, null)}>Clear</button>
    </div>
  );
}
