"use client";

import { useState } from "react";
import AdminDataView, { DataTable } from "../AdminDataView";

export default function AdminCompaniesPage() {
  const [q, setQ] = useState("");
  const [applied, setApplied] = useState("");
  return (
    <div className="space-y-3">
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); setApplied(q.trim()); }}>
        <input className="border rounded px-3 py-2 text-sm w-72" placeholder="Search company or slug" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search companies" />
        <button className="border rounded px-3 py-2 text-sm" type="submit">Search</button>
      </form>
      <AdminDataView<{ rows: Record<string, unknown>[] }>
        title="Companies and sources"
        subtitle="Read-only, most failing first (up to 50)."
        url={`/api/admin/companies?limit=50&q=${encodeURIComponent(applied)}`}
        render={(d) => <DataTable rows={d.rows} empty="No companies match." />}
      />
    </div>
  );
}
