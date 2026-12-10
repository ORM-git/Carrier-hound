"use client";

import { adminAuthHeaders } from "../adminAuthHeaders";
import { useEffect, useState } from "react";

interface Editable { flag: string; label: string; kind: "kill" | "enable"; description: string }
interface Override { flag: string; enabled: boolean; reason: string | null; updated_at: string | null }
interface Info {
  tableReady: boolean;
  editable: Editable[];
  overrides: Override[];
  flags: { flag: string; enabled: boolean; effective: boolean; runtime: boolean }[];
}

export default function FlagControls() {
  const [info, setInfo] = useState<Info | null>(null);
  const [msg, setMsg] = useState("");
  const load = () =>
    adminAuthHeaders()
      .then((headers) => fetch("/api/admin/flags", { credentials: "same-origin", headers }))
      .then((r) => r.json())
      .then(setInfo)
      .catch(() => setMsg("Could not load switches"));
  useEffect(() => { load(); }, []);

  async function save(flag: string, value: boolean | null, reason: string) {
    setMsg("");
    const res = await fetch("/api/admin/flags", {
      method: "PUT",
      credentials: "same-origin",
      headers: { "Content-Type": "application/json", ...(await adminAuthHeaders()) },
      body: JSON.stringify({ flag, value, reason: reason || undefined }),
    });
    const body = await res.json().catch(() => ({}));
    setMsg(res.ok ? `Saved ${flag}. ${body.note ?? ""}` : body.error || `Failed (${res.status})`);
    load();
  }

  if (!info) return <p className="text-sm text-slate-500">Loading switches...</p>;
  return (
    <div className="rounded-lg border border-slate-200 bg-white p-4 space-y-3">
      <h2 className="text-sm font-semibold text-slate-700">Platform switches (live, no redeploy)</h2>
      {!info.tableReady && (
        <p className="text-xs text-amber-700">The admin_flag_overrides table is not applied yet, so nothing can be changed here. The values shown are the environment values.</p>
      )}
      {info.editable.map((f) => {
        const row = info.flags.find((x) => x.flag === f.flag);
        const ov = info.overrides.find((o) => o.flag === f.flag);
        return (
          <SwitchRow
            key={f.flag}
            def={f}
            envOn={row?.enabled === true}
            override={ov ? ov.enabled === true : undefined}
            overrideReason={ov?.reason ?? null}
            effective={row?.effective === true}
            disabled={!info.tableReady || row?.enabled === true}
            envLocked={row?.enabled === true}
            onSave={save}
          />
        );
      })}
      {msg && <p className="text-xs text-slate-600">{msg}</p>}
    </div>
  );
}

function SwitchRow({ def, envOn, override, overrideReason, effective, disabled, envLocked, onSave }: {
  def: Editable; envOn: boolean; override?: boolean; overrideReason: string | null; effective: boolean; disabled: boolean;
  envLocked: boolean; onSave: (flag: string, value: boolean | null, reason: string) => void;
}) {
  const [reason, setReason] = useState(overrideReason ?? "");
  // effective comes from the API, which applies the same resolver the routes use. Never recompute it here.
  const state = effective ? "ON" : "off";
  return (
    <div className="border-t border-slate-100 pt-2 space-y-1">
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <span className="w-56 font-medium text-slate-700">{def.label}</span>
        <span className={`rounded px-1.5 py-0.5 font-semibold ${effective ? "bg-red-100 text-red-700" : "bg-slate-100 text-slate-600"}`}>{state}</span>
        <span className="text-slate-500">env: {envOn ? "true" : "false"} | override: {override === undefined ? "none" : String(override)}</span>
        <button disabled={disabled} className="border rounded px-2 py-1 disabled:opacity-40" onClick={() => onSave(def.flag, true, reason)}>Switch on</button>
        <button disabled={disabled} className="border rounded px-2 py-1 disabled:opacity-40" onClick={() => onSave(def.flag, false, reason)}>Switch off</button>
        <button disabled={disabled || override === undefined} className="border rounded px-2 py-1 disabled:opacity-40" onClick={() => onSave(def.flag, null, "")}>Clear</button>
      </div>
      <div className="flex flex-wrap items-center gap-2 text-xs">
        <input
          aria-label={`Reason for ${def.label}`}
          className="border rounded px-2 py-1 w-96"
          placeholder="Reason (required to switch on)"
          value={reason}
          maxLength={300}
          onChange={(e) => setReason(e.target.value)}
        />
        <span className="text-slate-400">{def.description}</span>
      </div>
      {envLocked && <p className="text-xs text-amber-700">The environment sets this switch on. A row cannot cancel it; clear the environment value first.</p>}
      {overrideReason && <p className="text-xs text-slate-500">Set with: {overrideReason}</p>}
    </div>
  );
}
