"use client";

import RuntimeControls from "./RuntimeControls";
import AdminDataView, { DataTable } from "../AdminDataView";

interface Flags { source: string; flags: { flag: string; enabled: boolean; scope: string; rule: string; description: string }[] }

export default function FlagsPage() {
  return (
    <AdminDataView<Flags>
      title="Feature flags and kill switches"
      subtitle="The flag list is read-only (host environment, changes with a redeploy). The AI controls above can be edited here."
      url="/api/admin/flags"
      render={(d) => (
        <>
        <RuntimeControls />
        <DataTable rows={d.flags.map((f) => ({ flag: f.flag, state: f.enabled ? "ON" : "off", scope: f.scope, description: f.description }))} />
        </>
      )}
    />
  );
}
