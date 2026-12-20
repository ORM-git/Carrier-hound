import { RipplingAdapter } from "./scripts/adapters/rippling";
import { isBlockedError, recordSourceOutcome, shouldCountBoardFailure, reportSourceRow, partitionReportRows } from "./scripts/ingest";

const stats: any = { sourceId: "s1", sourceName: "Iconic", type: "rippling", fetched: 0, normalized: 0, inserted: 0, updated: 0, skipped: 0, failed: 0 };
const a = new RipplingAdapter();
try {
  await a.fetchJobs({ name: "Iconic", type: "rippling", target: "iconic", category: null } as any, undefined as any);
  console.log("NO THROW (unexpected)");
} catch (e: any) {
  console.log("challenge flag on the thrown error:", isBlockedError(e));
  console.log("message:", e.message?.slice(0, 90));
  console.log("outcome:", recordSourceOutcome(stats, e));
  console.log("counts toward disable:", shouldCountBoardFailure(stats));
  const row = reportSourceRow(stats);
  console.log("report row:", JSON.stringify({ name: row.name, type: row.type, blocked: row.blocked, errors: row.errors, warnings: row.warnings, error: row.error }));
  const parts = partitionReportRows([row as any]);
  console.log("lands in:", { blocked: parts.blocked.length, failed: parts.failed.length, silent: parts.silent.length });
}
