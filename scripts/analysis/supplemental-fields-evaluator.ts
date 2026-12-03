/**
 * Benefits / why-join / recruiter / easy-apply extraction evaluator (86-list row 84). OFFLINE and UNWIRED.
 * Runs the merged row 84 contract (src/lib/jobs/supplementalJobFields.ts, #930) over repo fixtures and reports, per job,
 * field -> value + evidence quote, or null with reason "not stated in source". Design note: docs/supplemental-job-fields.md.
 *
 *   npx tsx scripts/analysis/supplemental-fields-evaluator.ts
 *
 * Structured fields count only through an explicit caller mapping (source field name -> supplemental field); there is
 * no built-in guess of which ATS field means "recruiter" or "easy apply".
 */
import fs from "node:fs";
import path from "node:path";
import { extractSupplementalFields, FIELDS, type Evidence, type StructuredField, type SupplementalField } from "../../src/lib/jobs/supplementalJobFields";

export const PARSER_VERSION = "row84-eval-v1";
export const NOT_STATED = "not stated in source";
export interface EvalJob { id: string; source: string; description?: string | null; structured?: Array<{ name: string; value: unknown }> | null; [k: string]: unknown }
export type Cell = { value: unknown; evidence: string } | { value: null; reason: string; detail: string };
export type JobOut = { id: string; fields: Record<SupplementalField, Cell> };

/** Exact quote of what the source stated: the structured name/value, or the heading and its bullets. */
export const quote = (e: Evidence) =>
  e.kind === "structured" ? `${e.name}: ${typeof e.value === "string" ? e.value : JSON.stringify(e.value)}` : `${e.heading ?? "(benefits heading)"}: ${e.items.join(" | ")}`;

export function evaluateJob(job: EvalJob, mapping: Record<string, SupplementalField>): JobOut {
  const structured: StructuredField[] = (job.structured ?? []).flatMap((s) => (mapping[s.name] ? [{ field: mapping[s.name], name: s.name, value: s.value }] : []));
  const r = extractSupplementalFields({ source: job.source, sourceJobId: job.id, sourceRowId: job.id, parserVersion: PARSER_VERSION, description: job.description ?? null, structured });
  if (r.status !== "ok") throw new Error(`invalid input for ${job.id}: ${r.reason}`);
  const fields = Object.fromEntries(FIELDS.map((f) => {
    const x = r.fields[f];
    if (x.status === "present") return [f, { value: x.value, evidence: x.evidence.map(quote).join(" || ") }];
    return [f, { value: null, reason: x.status === "conflicting" ? "conflicting source values" : NOT_STATED, detail: x.status === "conflicting" ? x.evidence.map(quote).join(" || ") : x.reason ?? "" }];
  })) as Record<SupplementalField, Cell>;
  return { id: job.id, fields };
}

export function coverage(out: JobOut[]) {
  return Object.fromEntries(FIELDS.map((f) => [f, out.filter((o) => o.fields[f].value !== null).length])) as Record<SupplementalField, number>;
}

/** Greenhouse metadata is the only structured custom-field list in the repo fixtures; its names map to nothing today. */
export const FIXTURE_MAPPING: Record<string, SupplementalField> = {};

export function adapterFixtureJobs(root: string): EvalJob[] {
  const read = (f: string) => JSON.parse(fs.readFileSync(path.join(root, "scripts/fixtures", f), "utf8"));
  const gh = (f: string) => (read(f).jobs as any[]).map((j) => ({ id: `${f}#${j.id}`, source: "greenhouse", description: j.content, structured: j.metadata ?? null }));
  return [
    ...gh("greenhouse-response.json"), ...gh("python-greenhouse-canary.json"),
    ...(read("lever-response.json") as any[]).map((j) => ({ id: `lever-response.json#${j.id}`, source: "lever", description: j.description ?? j.descriptionPlain })),
    ...(read("ashby-response.json").jobs as any[]).map((j) => ({ id: `ashby-response.json#${j.id}`, source: "ashby", description: j.descriptionHtml ?? j.descriptionPlain })),
  ];
}

if (process.argv[1] && /supplemental-fields-evaluator\.[cm]?[tj]s$/.test(process.argv[1])) {
  const root = path.resolve(__dirname, "..", "..");
  const synth = JSON.parse(fs.readFileSync(path.join(__dirname, "fixtures", "supplemental-fields-corpus.json"), "utf8"));
  for (const [name, jobs, mapping] of [["raw adapter fixtures (scripts/fixtures)", adapterFixtureJobs(root), FIXTURE_MAPPING], ["synthetic corpus", synth.jobs, synth.mapping]] as const) {
    const out = jobs.map((j: EvalJob) => evaluateJob(j, mapping));
    process.stdout.write(`${name}: jobs=${out.length} extracted=${JSON.stringify(coverage(out))}\n`);
    for (const o of out) for (const f of FIELDS) { const c = o.fields[f]; if (c.value !== null) process.stdout.write(`  ${o.id} ${f}: ${JSON.stringify(c.value)} <- "${(c as { evidence: string }).evidence}"\n`); }
  }
}
