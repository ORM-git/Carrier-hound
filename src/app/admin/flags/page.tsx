"use client";

import RuntimeControls from "./RuntimeControls";
import FlagControls from "./FlagControls";
import AdminDataView, { DataTable } from "../AdminDataView";

interface Flags { source: string; flags: { flag: string; enabled: boolean; scope: string; rule: string; description: string }[] }

export default function FlagsPage() {
  return (
    <AdminDataView<Flags>
      title="Feature flags and kill switches"
      subtitle="The five platform switches at the top can be flipped here and take effect within 30 seconds. The rest of the list is the host environment and changes with a redeploy."
      url="/api/admin/flags"
      render={(d) => (
        <>
        <FlagControls />
        <RuntimeControls />
        <DataTable rows={d.flags.map((f) => ({ flag: f.flag, state: f.enabled ? "ON" : "off", scope: f.scope, description: f.description }))} />
        </>
      )}
    />
  );
}
