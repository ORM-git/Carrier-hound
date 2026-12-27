/**
 * Replays the per-source freshness verdict against a saved ingest_runs export, offline and read-only.
 *
 * Usage: npx tsx scripts/replay-source-freshness.ts /path/to/ingest-runs.json
 *
 * The file is the gate's own input shape: { read_utc, rows: [{ started_at, finished_at, status, per_source_counts }] }.
 * It exists because a freshness rule has to be shown against real rows before it is allowed to decide a gate: the
 * 2026-12-16 replay is what showed that success-only evidence left 36 of 37 real families unjudgeable.
 */
import fs from "fs";
import { aggregateRunsByFamily } from "../src/lib/observability/sourceFamilyAggregation";
import { evaluateSourceFreshness } from "../src/lib/observability/sourceHealth";

const file = process.argv[2];
const payload = JSON.parse(fs.readFileSync(file, "utf8"));
const rows = payload.rows ?? payload;
const ref: string = payload.read_utc;
const families = Array.from(
  new Set(
    rows.flatMap((r: any) =>
      Object.keys(r.per_source_counts ?? {})
        .filter((k) => !["coverage", "ai_enrichment"].includes(k.toLowerCase()))
        .map((k) => k.split(/[-:]/)[0].toLowerCase())
    )
  )
).sort() as string[];
const { runs, unknownKeys, boardKeysByFamily } = aggregateRunsByFamily(rows, families);
console.log("rows", rows.length, "ref", ref, "families", families.length, "unknown", unknownKeys.length);
console.log("board keys per family", JSON.stringify(boardKeysByFamily).slice(0, 400));
for (const hours of [24]) {
  const f = evaluateSourceFreshness(runs, { expectedSources: families, sourceStaleAfterHours: hours, visitEvidence: "success_or_warning" }, ref);
  console.log(
    `window ${hours}h -> ${f.status}: fresh ${families.length - f.staleSources.length - f.neverSeenSources.length - f.insufficientEvidenceSources.length}`,
    `stale ${f.staleSources.length}`, `neverSeen ${f.neverSeenSources.length}`, `insufficient ${f.insufficientEvidenceSources.length}`
  );
  if (f.neverSeenSources.length) console.log("  neverSeen:", f.neverSeenSources.join(","));
  if (f.insufficientEvidenceSources.length) console.log("  insufficient:", f.insufficientEvidenceSources.join(","));
  if (f.staleSources.length) console.log("  stale:", f.staleSources.map((s) => `${s.source}@${s.lastSuccessAt}`).join(","));
}
