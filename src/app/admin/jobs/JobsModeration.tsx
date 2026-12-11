"use client";

import { useState } from "react";
import AdminDataView, { fmtCell } from "../AdminDataView";
import { adminAuthHeaders } from "../adminAuthHeaders";

type JobRow = Record<string, unknown> & {
  id: string;
  title?: string | null;
  status?: string | null;
  is_active?: boolean | null;
};

const isHidden = (r: JobRow) => r.status === "hidden";

/**
 * The jobs moderation table. A hide is a moderation state, not a delete: the row keeps its data and stops
 * appearing in the public feed. Every action needs a typed reason, the route refuses without one, and the
 * result is written to the admin audit log before anything changes.
 */
export default function JobsModeration({ query }: { query: string }) {
  const [reloadToken, setReloadToken] = useState(0);
  const [pendingId, setPendingId] = useState<string | null>(null);
  const [reason, setReason] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [actionError, setActionError] = useState("");

  async function submit(row: JobRow, action: "hide" | "unhide") {
    setBusyId(row.id);
    setActionError("");
    setNotice("");
    try {
      const headers = { "Content-Type": "application/json", ...(await adminAuthHeaders()) };
      const res = await fetch("/api/admin/jobs/hide", {
        method: "POST",
        credentials: "same-origin",
        headers,
        body: JSON.stringify({ jobId: row.id, action, reason: reason.trim() }),
      });
      const body = await res.json().catch(() => ({}));
      if (!res.ok) throw new Error(body?.error || `Request failed (${res.status})`);
      setNotice(action === "hide" ? `Hidden ${row.title ?? row.id}` : `Restored ${row.title ?? row.id}`);
      setPendingId(null);
      setReason("");
      setReloadToken((n) => n + 1);
    } catch (e) {
      setActionError((e as Error).message);
    } finally {
      setBusyId(null);
    }
  }

  return (
    <AdminDataView<{ rows: JobRow[] }>
      title="Jobs"
      subtitle="Newest seen first (up to 50). Hiding takes a listing out of the public feed without deleting it; unhide puts it back the way it was."
      url={`/api/admin/jobs?limit=50&q=${encodeURIComponent(query)}`}
      reloadToken={reloadToken}
      render={(d) => (
        <div className="space-y-2">
          {notice && <p className="text-sm text-emerald-700" role="status">{notice}</p>}
          {actionError && <p className="text-sm text-red-600" role="alert">{actionError}</p>}
          {d.rows.length === 0 ? (
            <p className="text-sm text-slate-500 py-2">No jobs match.</p>
          ) : (
            <div className="overflow-x-auto rounded-lg border border-slate-200 bg-white">
              <table className="min-w-full text-xs">
                <thead>
                  <tr className="text-left text-slate-500 border-b border-slate-200 bg-slate-50">
                    {["title", "company", "status", "is_active", "location", "last_seen_at"].map((c) => (
                      <th key={c} className="px-3 py-2 font-semibold whitespace-nowrap">{c}</th>
                    ))}
                    <th className="px-3 py-2 font-semibold whitespace-nowrap">Moderation</th>
                  </tr>
                </thead>
                <tbody>
                  {d.rows.map((r) => (
                    <tr key={r.id} className="border-b border-slate-100 align-top">
                      {["title", "company", "status", "is_active", "location", "last_seen_at"].map((c) => (
                        <td key={c} className="px-3 py-2 text-slate-700 max-w-xs break-words">{fmtCell(r[c])}</td>
                      ))}
                      <td className="px-3 py-2 whitespace-nowrap">
                        {pendingId === r.id ? (
                          <span className="inline-flex items-center gap-2">
                            <input
                              className="border rounded px-2 py-1 text-xs w-56"
                              placeholder="Why? (required)"
                              aria-label={`Reason for hiding ${r.title ?? r.id}`}
                              value={reason}
                              onChange={(e) => setReason(e.target.value)}
                            />
                            <button
                              type="button"
                              className="border rounded px-2 py-1 text-xs font-semibold disabled:opacity-50"
                              disabled={busyId === r.id || reason.trim().length === 0}
                              onClick={() => void submit(r, "hide")}
                            >
                              {busyId === r.id ? "Hiding..." : "Confirm hide"}
                            </button>
                            <button type="button" className="text-xs text-slate-600 underline" onClick={() => { setPendingId(null); setReason(""); }}>
                              Cancel
                            </button>
                          </span>
                        ) : isHidden(r) ? (
                          <button
                            type="button"
                            className="border rounded px-2 py-1 text-xs font-semibold disabled:opacity-50"
                            disabled={busyId === r.id}
                            onClick={() => void submit(r, "unhide")}
                          >
                            {busyId === r.id ? "Restoring..." : "Unhide"}
                          </button>
                        ) : (
                          <button
                            type="button"
                            className="border rounded px-2 py-1 text-xs font-semibold disabled:opacity-50"
                            disabled={busyId === r.id || r.is_active !== true || (r.status ?? "") !== "active"}
                            title={r.is_active !== true || (r.status ?? "") !== "active" ? "Only a live job can be hidden" : undefined}
                            onClick={() => { setPendingId(r.id); setReason(""); setActionError(""); }}
                          >
                            Hide
                          </button>
                        )}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    />
  );
}
