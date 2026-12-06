"use client";

import { useState } from "react";
import AdminDataView, { DataTable } from "../AdminDataView";

export default function AuditLogPage() {
  const [action, setAction] = useState("");
  const url = `/api/admin/audit-log?limit=200${action ? `&action=${encodeURIComponent(action)}` : ""}`;
  return (
    <AdminDataView<{ rows: Record<string, unknown>[]; nextBefore: string | null }>
      title="Audit log"
      subtitle="Append-only record of admin actions. Read-only here: rows cannot be edited or deleted."
      url={url}
      render={(d) => (
        <>
          <label className="text-xs text-slate-600 flex items-center gap-2">
            Filter by action
            <input value={action} onChange={(e) => setAction(e.target.value.trim())} placeholder="e.g. user.block" className="border border-slate-300 rounded px-2 py-1 text-sm" />
          </label>
          <DataTable rows={d.rows} empty="No audit entries." />
          {d.nextBefore && <p className="text-xs text-slate-500">Showing the latest 200. Older entries exist.</p>}
        </>
      )}
    />
  );
}
