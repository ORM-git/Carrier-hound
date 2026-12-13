"use client";

import { useState } from "react";
import AdminDataView, { DataTable } from "../AdminDataView";
import JobModerationSection from "./JobModerationSection";

export default function AdminJobsPage() {
  const [q, setQ] = useState("");
  const [applied, setApplied] = useState("");
  return (
    <div className="space-y-3">
      <form className="flex gap-2" onSubmit={(e) => { e.preventDefault(); setApplied(q.trim()); }}>
        <input className="border rounded px-3 py-2 text-sm w-72" placeholder="Search title or company" value={q} onChange={(e) => setQ(e.target.value)} aria-label="Search jobs" />
        <button className="border rounded px-3 py-2 text-sm" type="submit">Search</button>
      </form>
      <AdminDataView<{ rows: Record<string, unknown>[] }>
        title="Jobs"
        subtitle="Read-only lookup, newest seen first (up to 50). Copy a job id from here into the moderation section below."
        url={`/api/admin/jobs?limit=50&q=${encodeURIComponent(applied)}`}
        render={(d) => <DataTable rows={d.rows} empty="No jobs match." />}
      />
      <JobModerationSection />
    </div>
  );
}
