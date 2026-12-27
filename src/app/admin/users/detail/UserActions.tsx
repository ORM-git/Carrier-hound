"use client";

import { adminAuthHeaders } from "../../adminAuthHeaders";
import { useState } from "react";

/** Force logout, export and delete for one user. Delete needs the user's exact email typed as confirmation. */
export default function UserActions({ userId, email }: { userId: string; email: string }) {
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState("");
  const [showDelete, setShowDelete] = useState(false);

  async function post(url: string, body: Record<string, unknown>, okText: string) {
    setBusy(true); setMsg(null);
    try {
      const res = await fetch(url, { method: "POST", credentials: "same-origin", headers: { "Content-Type": "application/json", ...(await adminAuthHeaders()) }, body: JSON.stringify(body) });
      const data = await res.json().catch(() => ({}));
      setMsg(res.ok ? { ok: true, text: okText } : { ok: false, text: data?.error || `Failed (${res.status})` });
      return res.ok;
    } catch (e: any) {
      setMsg({ ok: false, text: e?.message || "Request failed" });
      return false;
    } finally { setBusy(false); }
  }

  // A plain link would send the cookie only (stale token gives 403), so fetch with the Bearer header and save the file.
  async function exportData() {
    setBusy(true); setMsg(null);
    try {
      const res = await fetch(`/api/admin/users/export?userId=${encodeURIComponent(userId)}`, { credentials: "same-origin", headers: { ...(await adminAuthHeaders()) } });
      if (!res.ok) {
        const data = await res.json().catch(() => ({}));
        setMsg({ ok: false, text: data?.error || `Export failed (${res.status})` });
        return;
      }
      const url = URL.createObjectURL(await res.blob());
      const a = document.createElement("a");
      a.href = url; a.download = `user-${userId}.json`;
      document.body.appendChild(a); a.click(); a.remove();
      URL.revokeObjectURL(url);
      setMsg({ ok: true, text: "Export downloaded." });
    } catch (e: any) {
      setMsg({ ok: false, text: e?.message || "Export failed" });
    } finally { setBusy(false); }
  }

  return (
    <div className="mt-3 flex flex-wrap items-center gap-2" data-testid="user-actions">
      <button type="button" disabled={busy} onClick={() => { if (window.confirm(`Sign ${email} out of every device?`)) void post("/api/admin/users/force-logout", { userId }, "All sessions revoked."); }}
        className="px-3 py-1.5 text-xs font-semibold rounded-md border border-slate-300 text-slate-700 hover:bg-slate-50 disabled:opacity-50">Force logout</button>
      <button type="button" disabled={busy} onClick={() => void exportData()}
        className="px-3 py-1.5 text-xs font-semibold rounded-md border border-slate-300 text-slate-700 hover:bg-slate-50 disabled:opacity-50">Export data (JSON)</button>
      <button type="button" onClick={() => setShowDelete((v) => !v)} className="px-3 py-1.5 text-xs font-semibold rounded-md border border-red-300 text-red-700 hover:bg-red-50">Delete user</button>
      {showDelete && (
        <span className="flex items-center gap-2">
          <input value={confirm} onChange={(e) => setConfirm(e.target.value)} placeholder="Type the user's email to confirm" aria-label="Confirm email" className="border border-red-300 rounded px-2 py-1 text-xs w-64" />
          <button type="button" disabled={busy || confirm.trim().toLowerCase() !== email.toLowerCase()}
            onClick={async () => { if (await post("/api/admin/users/delete", { userId, confirmEmail: confirm }, "User deleted.")) setShowDelete(false); }}
            className="px-3 py-1.5 text-xs font-semibold rounded-md bg-red-600 text-white disabled:opacity-40">Delete permanently</button>
        </span>
      )}
      {msg && <span className={`text-xs ${msg.ok ? "text-emerald-700" : "text-red-600"}`} role="status">{msg.text}</span>}
    </div>
  );
}
