/**
 * Measure the city extractor against real rows. Read-only: it consumes dumps taken with SELECT and prints counts.
 *
 * Usage: npx tsx scripts/measure-city-extraction.ts /tmp/locs.json /tmp/sample.json
 */
import { readFileSync } from "node:fs";
import { extractCity } from "../src/lib/geo/extractCity";
import { CITY_GAZETTEER } from "../src/lib/geo/cityGazetteer";

type LocRow = { location: string | null; n: number };
type SampleRow = { location: string | null; title: string | null; description: string | null };

const locs: LocRow[] = JSON.parse(readFileSync(process.argv[2], "utf8"));
const sample: SampleRow[] = JSON.parse(readFileSync(process.argv[3], "utf8"));

const bump = (m: Map<string, number>, k: string, n = 1) => m.set(k, (m.get(k) ?? 0) + n);
const top = (m: Map<string, number>, k = 12) =>
  [...m.entries()].sort((a, b) => b[1] - a[1]).slice(0, k).map(([key, n]) => `${key} ${n.toLocaleString()}`).join(" | ");

console.log(`gazetteer: ${CITY_GAZETTEER.length.toLocaleString()} cities\n`);

const byStatus = new Map<string, number>();
const bySource = new Map<string, number>();
const byReason = new Map<string, number>();
const wave = { comma: { rows: 0, extracted: 0 }, single: { rows: 0, extracted: 0 } };
let rows = 0;
for (const row of locs) {
  const result = extractCity({ location: row.location });
  rows += row.n;
  bump(byStatus, result.status, row.n);
  if (result.cityId) bump(bySource, result.source ?? "none", row.n);
  else bump(byReason, result.reason, row.n);
  const isComma = String(row.location ?? "").includes(",");
  const bucket = isComma ? wave.comma : wave.single;
  bucket.rows += row.n;
  if (result.cityId) bucket.extracted += row.n;
}
console.log(`distinct locations: ${locs.length.toLocaleString()} covering ${rows.toLocaleString()} active rows\n`);
console.log("status:", top(byStatus));
console.log("source:", top(bySource));
console.log("nulls by reason:", top(byReason));
console.log(
  `wave 1 (comma format): ${wave.comma.extracted.toLocaleString()} of ${wave.comma.rows.toLocaleString()} rows -> ${((100 * wave.comma.extracted) / Math.max(1, wave.comma.rows)).toFixed(1)}%`
);
console.log(
  `wave 2 (single token): ${wave.single.extracted.toLocaleString()} of ${wave.single.rows.toLocaleString()} rows -> ${((100 * wave.single.extracted) / Math.max(1, wave.single.rows)).toFixed(1)}%\n`
);

const sampleStatus = new Map<string, number>();
const sampleSource = new Map<string, number>();
const sampleReason = new Map<string, number>();
let withDescription = 0;
for (const row of sample) {
  if (row.description && row.description.trim()) withDescription++;
  const result = extractCity(row);
  bump(sampleStatus, result.status);
  if (result.cityId) bump(sampleSource, result.source ?? "none");
  else bump(sampleReason, result.reason);
}
console.log(`sample: ${sample.length.toLocaleString()} rows, ${withDescription.toLocaleString()} with a description`);
console.log("status:", top(sampleStatus));
console.log("source:", top(sampleSource));
console.log("nulls by reason:", top(sampleReason));

console.log("\nexamples of the weaker sources:");
let shown = 0;
for (const row of sample) {
  const result = extractCity(row);
  if ((result.source === "title" || result.source === "description") && shown < 8) {
    console.log(`  [${result.source}] ${JSON.stringify(row.location)} + ${String(row.title ?? "").slice(0, 55)} -> ${result.cityName}`);
    shown++;
  }
}
