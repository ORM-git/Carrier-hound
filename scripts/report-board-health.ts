/**
 * scripts/report-board-health.ts
 *
 * READ-ONLY, informational: lists every board that is red (failing or quarantined) from ingest_runs board_health state
 * written by scripts/ingest.ts when BOARD_SELF_HEAL_ENABLED is on. One line per red board; healthy boards are not listed
 * and one red board never changes another board's row. Always exits 0 on a readable result (it is not a CI gate), 2 when
 * the evidence cannot be read. Not wired into any workflow. Needs service-role env, like check-source-health.ts.
 *
 * Usage: npx tsx scripts/report-board-health.ts
 */
import fs from "fs";
import { createClient } from "@supabase/supabase-js";
import { loadSelfHealConfig, readBoardHistory, redBoards, type BoardHealthRow, type SelfHealConfig } from "../src/lib/ingest/boardSelfHeal";

export function renderBoardHealth(rows: BoardHealthRow[], cfg: SelfHealConfig): string {
  if (rows.length === 0) return "Board health: no board is red.";
  const lines = [`Board health: ${rows.length} red board(s). Each is judged alone; all other boards keep running.`];
  for (const r of rows) {
    lines.push(
      `🔴 ${r.boardId}: ${r.state.toUpperCase()} (${r.consecutiveFailures} consecutive failed run(s)` +
        `${r.state === "quarantined" ? `, quarantined at ${r.quarantinedAt}, next re-probe ${r.nextProbeAt}` : ""}` +
        `${r.lastOkAt ? `, last ok ${r.lastOkAt}` : ", never ok in recorded history"}${r.lastError ? `, last error: ${r.lastError}` : ""})`
    );
  }
  lines.push(`Quarantine after ${cfg.quarantineAfter} consecutive failed runs; automatic re-probe every ${cfg.probeEveryHours}h.`);
  return lines.join("\n");
}

async function main() {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) throw new Error("Supabase service-role env is required.");
  const client = createClient(url, key);
  const { data, error } = await client.from("ingest_runs").select("per_source_counts,finished_at").order("finished_at", { ascending: false }).limit(300);
  if (error) throw new Error(`ingest_runs query failed: ${error.message}`);
  const cfg = loadSelfHealConfig(process.env);
  const out = renderBoardHealth(redBoards(readBoardHistory(data ?? []), cfg), cfg);
  console.log(out);
  if (process.env.GITHUB_STEP_SUMMARY) fs.appendFileSync(process.env.GITHUB_STEP_SUMMARY, out + "\n");
}

if (process.argv[1] && process.argv[1].endsWith("report-board-health.ts")) {
  main().catch((e) => {
    console.error("[BOARD-HEALTH-UNAVAILABLE]", e.message || e);
    process.exit(2);
  });
}
