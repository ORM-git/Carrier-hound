/**
 * The title map's source file (row 385). public.job_function_title_map decides the category of every new job, it was built in
 * production in December 2026, and the classifier that built it is not in this repository. So the export IS the source: the
 * file goes to a private bucket, and the repository keeps only data/job-function-title-map.manifest.json, which says what the
 * file must contain. This repository is public. Never commit the file, and never attach it to a workflow run.
 *
 *   npx tsx scripts/export-job-function-title-map.ts --out /tmp/map --upload    # read the table, write and upload the file, write the manifest
 *   npx tsx scripts/export-job-function-title-map.ts --check /tmp/map/<file>     # does this file match the manifest? Reads no database
 *   npx tsx scripts/export-job-function-title-map.ts --compare                   # does the table still match the manifest? Writes nothing
 *   npx tsx scripts/export-job-function-title-map.ts --restore /tmp/map/<file>   # counts. With --apply, fills an EMPTY table
 *
 * Without --upload it only writes the file and the manifest here. Commit the manifest after an upload.
 *
 * The file is one JSON row per line, sorted by title, then compressed. The checksum is of the uncompressed lines, so it does not
 * depend on the compressor. After a deliberate change to the map, export again: a manifest that no longer matches is the sign
 * that something wrote to the table.
 *
 * Cost: about 440 reads of 1,000 rows, each by primary key and far inside the service role's 150 seconds.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";
import { pathToFileURL } from "node:url";
import { createClient } from "@supabase/supabase-js";
import taxonomy from "../data/jobright-job-function-taxonomy.json";
import { titleMapHasRuleVersion } from "./utils/jobFunctionTitleMap";

export const MANIFEST = "data/job-function-title-map.manifest.json";
export const BUCKET = "internal-exports";
const TABLE = "job_function_title_map";
const PAGE = 1000;
const COLUMNS = ["title_key", "category", "section", "rule", "rule_version", "created_at"] as const;

type Row = Record<(typeof COLUMNS)[number], string | null>;
type Client = { from: (table: string) => any; storage?: any };
type Counts = Record<string, number>;
export type Manifest = {
  table: string;
  exported_at: string;
  file: string;
  rows: number;
  sha256: string;
  has_rule_version: boolean;
  no_category: number;
  outside_the_taxonomy: number;
  by_rule_version: Counts;
  by_category: Counts;
  by_rule: Counts;
};

export async function readMap(client: Client): Promise<{ rows: Row[]; hasRuleVersion: boolean }> {
  const hasRuleVersion = await titleMapHasRuleVersion(client);
  const columns = COLUMNS.filter((c) => hasRuleVersion || c !== "rule_version").join(", ");
  const rows: Row[] = [];
  for (let after = ""; ; ) {
    const { data, error } = await client.from(TABLE).select(columns).gt("title_key", after).order("title_key").limit(PAGE);
    if (error) throw new Error(`reading ${TABLE} after ${JSON.stringify(after)}: ${error.message}`);
    if (!data?.length) break;
    rows.push(...data);
    after = data[data.length - 1].title_key;
  }
  return { rows, hasRuleVersion };
}

/** The same rows give the same bytes, whatever order and whatever key order they were read in. */
export function serialize(rows: Row[]): string {
  return rows
    .map((row) => [row.title_key as string, JSON.stringify(Object.fromEntries(COLUMNS.map((c) => [c, row[c] ?? null])))] as const)
    .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
    .map(([, line]) => `${line}\n`)
    .join("");
}

export function parse(text: string): Row[] {
  return text.split("\n").filter(Boolean).map((line) => JSON.parse(line));
}

const tree = taxonomy.taxonomy as Record<string, Record<string, unknown>>;
const outsideTaxonomy = ({ category, section }: Row) => category !== null && (!tree[category] || (section !== null && !(section in tree[category])));
const sorted = (counts: Map<string, number>): Counts => Object.fromEntries([...counts].sort(([a, n], [b, m]) => m - n || (a < b ? -1 : 1)));

export function describe(rows: Row[], hasRuleVersion: boolean, exportedAt: string): Manifest {
  const count = (of: (row: Row) => string) => {
    const counts = new Map<string, number>();
    for (const row of rows) counts.set(of(row), (counts.get(of(row)) ?? 0) + 1);
    return sorted(counts);
  };
  const sha256 = createHash("sha256").update(serialize(rows)).digest("hex");
  return {
    table: `public.${TABLE}`,
    exported_at: exportedAt,
    file: `${BUCKET}/${TABLE}/${exportedAt.slice(0, 10)}-${sha256.slice(0, 12)}.jsonl.gz`,
    rows: rows.length,
    sha256,
    has_rule_version: hasRuleVersion,
    no_category: rows.filter((r) => r.category === null).length,
    outside_the_taxonomy: rows.filter(outsideTaxonomy).length,
    by_rule_version: count((r) => r.rule_version ?? "(not said)"),
    by_category: count((r) => r.category ?? "(none)"),
    by_rule: count((r) => r.rule ?? "(none)"),
  };
}

/** What is different between a set of rows and the manifest. Empty means they are the same rows. */
export function differences(rows: Row[], manifest: Manifest): string[] {
  const now = describe(rows, manifest.has_rule_version, manifest.exported_at);
  const found: string[] = [];
  const keys = new Set(rows.map((r) => r.title_key));
  if (keys.size !== rows.length) found.push(`${rows.length - keys.size} titles appear twice`);
  if (now.rows !== manifest.rows) found.push(`rows: ${now.rows}, manifest ${manifest.rows}`);
  for (const by of ["by_rule_version", "by_category", "by_rule"] as const) {
    for (const key of new Set([...Object.keys(now[by]), ...Object.keys(manifest[by])])) {
      if ((now[by][key] ?? 0) !== (manifest[by][key] ?? 0)) found.push(`${by} ${key}: ${now[by][key] ?? 0}, manifest ${manifest[by][key] ?? 0}`);
    }
  }
  if (now.sha256 !== manifest.sha256) found.push(`sha256: ${now.sha256}, manifest ${manifest.sha256}`);
  return found;
}

/** Uploads to a bucket that must be private, and reads the file back before anyone relies on it. */
export async function upload(client: Client, manifest: Manifest, file: Buffer): Promise<void> {
  const found = await client.storage.getBucket(BUCKET);
  if (found.error) {
    const made = await client.storage.createBucket(BUCKET, { public: false });
    if (made.error) throw new Error(`creating the private bucket ${BUCKET}: ${made.error.message}`);
  } else if (found.data.public !== false) {
    throw new Error(`the bucket ${BUCKET} is public. Nothing was uploaded. Make it private first.`);
  }
  const name = manifest.file.slice(BUCKET.length + 1);
  const bucket = client.storage.from(BUCKET);
  const sent = await bucket.upload(name, file, { contentType: "application/gzip", upsert: true });
  if (sent.error) throw new Error(`uploading ${manifest.file}: ${sent.error.message}`);
  const back = await bucket.download(name);
  if (back.error) throw new Error(`reading ${manifest.file} back: ${back.error.message}`);
  const wrong = differences(parse(gunzipSync(Buffer.from(await back.data.arrayBuffer())).toString("utf8")), manifest);
  if (wrong.length) throw new Error(`${manifest.file} does not read back as it was written: ${wrong.join("; ")}`);
}

/** Fills an empty table, and only an empty one: this is for a rebuilt database, not for undoing a change. */
export async function restore(client: Client, rows: Row[], manifest: Manifest, apply: boolean): Promise<{ rows: number; written: number }> {
  const wrong = differences(rows, manifest);
  if (wrong.length) throw new Error(`this file is not the one in the manifest: ${wrong.join("; ")}`);
  const first = await client.from(TABLE).select("title_key").limit(1);
  if (first.error) throw new Error(first.error.message);
  if (first.data.length) throw new Error(`${TABLE} is not empty. Nothing was written.`);
  if (!apply) return { rows: rows.length, written: 0 };
  if (manifest.has_rule_version && !(await titleMapHasRuleVersion(client))) throw new Error("apply 20270101p first: the file has a rule_version for each row");
  let written = 0;
  for (let i = 0; i < rows.length; i += PAGE) {
    const batch = rows.slice(i, i + PAGE).map(({ rule_version, ...row }) => (manifest.has_rule_version ? { ...row, rule_version } : row));
    const { data, error } = await client.from(TABLE).upsert(batch, { onConflict: "title_key", ignoreDuplicates: true }).select("title_key");
    if (error) throw new Error(`after ${written} rows: ${error.message}`);
    written += data.length;
  }
  const after = differences((await readMap(client)).rows, manifest);
  if (after.length) throw new Error(`the restored table is not the same: ${after.join("; ")}`);
  return { rows: rows.length, written };
}

const readFile = (file: string) => parse(gunzipSync(fs.readFileSync(file)).toString("utf8"));
const readManifest = (): Manifest => JSON.parse(fs.readFileSync(MANIFEST, "utf8"));

function connect(): Client {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_SERVICE_KEY;
  if (!url || !key) throw new Error("Missing NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY.");
  return createClient(url, key, { auth: { persistSession: false } });
}

async function main() {
  const argv = process.argv.slice(2);
  const valueOf = (flag: string) => {
    const value = argv.includes(flag) ? argv[argv.indexOf(flag) + 1] : undefined;
    if (argv.includes(flag) && (!value || value.startsWith("--"))) throw new Error(`${flag} needs a path`);
    return value;
  };
  const report = (wrong: string[], what: string) => {
    for (const line of wrong.slice(0, 40)) console.error(line);
    console.log(wrong.length ? `${what} does not match ${MANIFEST}: ${wrong.length} differences` : `${what} matches ${MANIFEST}`);
    if (wrong.length) process.exitCode = 1;
  };
  const check = valueOf("--check");
  const from = valueOf("--restore");
  const out = valueOf("--out");
  if (check) return report(differences(readFile(check), readManifest()), check);
  if (from) return console.log(JSON.stringify(await restore(connect(), readFile(from), readManifest(), argv.includes("--apply"))));
  const client = connect();
  const { rows, hasRuleVersion } = await readMap(client);
  if (argv.includes("--compare")) return report(differences(rows, readManifest()), `public.${TABLE}`);
  if (!out) throw new Error("--out needs a folder outside the repository");
  if (!path.relative(process.cwd(), path.resolve(out)).startsWith("..")) throw new Error("--out must be outside the repository: the repository is public");
  if (!rows.length) throw new Error(`${TABLE} came back empty. Nothing was written.`);
  const manifest = describe(rows, hasRuleVersion, new Date().toISOString());
  const file = gzipSync(serialize(rows), { level: 9 });
  fs.mkdirSync(out, { recursive: true });
  const local = path.join(out, path.basename(manifest.file));
  fs.writeFileSync(local, file);
  const wrong = differences(readFile(local), manifest);
  if (wrong.length) throw new Error(`the file does not read back as it was written: ${wrong.join("; ")}`);
  if (argv.includes("--upload")) await upload(client, manifest, file);
  fs.writeFileSync(MANIFEST, `${JSON.stringify(manifest, null, 2)}\n`);
  console.log(`${manifest.rows} rows, sha256 ${manifest.sha256}\n${local}${argv.includes("--upload") ? `\nuploaded and read back: ${manifest.file}` : "\nnot uploaded"}\nCommit ${MANIFEST}${argv.includes("--upload") ? "" : " only after an upload"}.`);
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  main().catch((err) => { console.error(err?.message || err); process.exit(1); });
}
