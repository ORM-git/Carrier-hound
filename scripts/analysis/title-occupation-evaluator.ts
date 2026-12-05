/**
 * Normalized title + occupation code evaluator (86-list row 24). OFFLINE and UNWIRED.
 * Applies the explicit table scripts/analysis/title-occupation-map.v1.json on top of the merged row 24 contract's
 * normalizeTitle (src/lib/jobs/titleOccupation.ts, #919): strip bracketed noise, a trailing location segment after a
 * separator, and leading/trailing seniority tokens; then look the core title up in the table. Only codes the table
 * defines can be emitted; unmapped => null with reason. Design note: docs/title-occupation-normalization.md.
 *
 *   npx tsx scripts/analysis/title-occupation-evaluator.ts
 */
import fs from "node:fs";
import path from "node:path";
import { normalizeTitle } from "../../src/lib/jobs/titleOccupation";
import { COUNTRY_CODE_TO_NAME } from "../../src/lib/countries";

export interface OccupationMap {
  version: string;
  seniorityLeading: string[];
  seniorityTrailing: string[];
  locationTerms: string[];
  occupations: Array<{ code: string; system: string; label: string; titles: string[] }>;
}
export interface TitleResult {
  rawTitle: string | null;
  coreTitle: string | null;
  stripped: { brackets: string[]; location: string | null; seniority: string[] };
  occupation: { code: string; system: string; label: string; validated: false } | null;
  reason: string | null;
}

export function loadMap(file = path.join(__dirname, "title-occupation-map.v1.json")): OccupationMap {
  return JSON.parse(fs.readFileSync(file, "utf8"));
}
const norm = (s: string) => normalizeTitle(s).normalized ?? "";

export function evaluateTitle(raw: unknown, map: OccupationMap): TitleResult {
  const empty = (reason: string): TitleResult => ({ rawTitle: typeof raw === "string" ? raw : null, coreTitle: null, stripped: { brackets: [], location: null, seniority: [] }, occupation: null, reason });
  if (!map || !Array.isArray(map.occupations) || !Array.isArray(map.seniorityLeading) || !Array.isArray(map.seniorityTrailing) || !Array.isArray(map.locationTerms)) throw new Error("occupation map is required");
  if (typeof raw !== "string" || !raw.trim()) return empty("no title stated");
  const brackets: string[] = [];
  let t = raw.replace(/\s*[([{]([^)\]}]*)[)\]}]/g, (_m, inner: string) => { brackets.push(inner.trim()); return " "; }).trim();
  // Trailing segment after " - ", " – ", " | ", " / " or ", " counts as a location only when every word set is a known location term.
  const locations = new Set([...map.locationTerms, ...Object.values(COUNTRY_CODE_TO_NAME), ...Object.keys(COUNTRY_CODE_TO_NAME)].map(norm));
  let location: string | null = null;
  const seg = t.match(/^(.*?\S)\s*(?:\s[-–|/]\s|,\s*)(.+)$/);
  if (seg && seg[2].split(/\s*(?:,|\/|\bor\b|\band\b)\s*/i).filter(Boolean).every((p) => locations.has(norm(p)))) { location = seg[2].trim(); t = seg[1]; }
  const tokens = norm(t).split(" ").filter(Boolean);
  const seniority: string[] = [];
  const lead = new Set(map.seniorityLeading.map(norm)), trail = new Set(map.seniorityTrailing.map(norm));
  while (tokens.length > 1 && lead.has(tokens[0])) seniority.push(tokens.shift()!);
  while (tokens.length > 1 && trail.has(tokens[tokens.length - 1])) seniority.push(tokens.pop()!);
  const core = tokens.join(" ") || null;
  if (!core) return { ...empty("title empty after normalization"), stripped: { brackets, location, seniority } };
  const hit = map.occupations.find((o) => o.titles.map(norm).includes(core));
  return {
    rawTitle: raw, coreTitle: core, stripped: { brackets, location, seniority },
    occupation: hit ? { code: hit.code, system: hit.system, label: hit.label, validated: false } : null,
    reason: hit ? null : `core title "${core}" is not in ${map.version}`,
  };
}

export function coverageOf(results: TitleResult[]) {
  return {
    titles: results.length,
    changedByNormalization: results.filter((r) => r.rawTitle && r.coreTitle && r.coreTitle !== norm(r.rawTitle)).length,
    bracketsStripped: results.filter((r) => r.stripped.brackets.length).length,
    locationStripped: results.filter((r) => r.stripped.location).length,
    seniorityStripped: results.filter((r) => r.stripped.seniority.length).length,
    mapped: results.filter((r) => r.occupation).length,
    unmapped: results.filter((r) => !r.occupation).length,
  };
}

export function fixtureTitles(root: string): string[] {
  const read = (f: string) => JSON.parse(fs.readFileSync(path.join(root, "scripts/fixtures", f), "utf8"));
  return [
    ...read("greenhouse-response.json").jobs.map((j: any) => j.title), ...read("python-greenhouse-canary.json").jobs.map((j: any) => j.title),
    ...read("lever-response.json").map((j: any) => j.text), ...read("ashby-response.json").jobs.map((j: any) => j.title),
  ];
}

if (process.argv[1] && /title-occupation-evaluator\.[cm]?[tj]s$/.test(process.argv[1])) {
  const root = path.resolve(__dirname, "..", "..");
  const map = loadMap();
  const synth = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "title-occupation-corpus.json"), "utf8")).cases.map((c: { title: string }) => c.title);
  for (const [name, titles] of [["raw adapter fixture titles (scripts/fixtures)", fixtureTitles(root)], ["synthetic corpus", synth]] as const) {
    const res = titles.map((t: string) => evaluateTitle(t, map));
    process.stdout.write(`${name} (${map.version}): ${JSON.stringify(coverageOf(res))}\n`);
    for (const r of res) process.stdout.write(`  ${JSON.stringify(r.rawTitle)} -> ${JSON.stringify(r.coreTitle)} ${r.occupation ? `${r.occupation.system} ${r.occupation.code}` : `null (${r.reason})`}\n`);
  }
}
