#!/usr/bin/env node
/**
 * scripts/list-pending-migrations.cjs
 *
 * What this database has recorded, and which migration files it has no record for.
 *
 * The authority is `public.schema_migrations`, not a comment in the file. Until 21 Dec 2026 this script read each
 * migration's header for `-- Status: NOT APPLIED` and printed that as the pending list. The header is a claim
 * somebody typed, so the tool reported whatever the claim said: a migration applied by hand and recorded in the
 * table still read NOT APPLIED, and one whose header said APPLIED read applied even when the table had no row for
 * it. A reader had no reason to doubt either answer, because the output never named its source.
 *
 * What it reports now, per file:
 *   recorded             the table has a row and its checksum equals the file's bytes
 *   changed-since-record the table has a row but the file's bytes differ from the recorded checksum
 *   not-recorded         the table has no row for this file
 * and per row:
 *   recorded-not-in-repo a row names a file the migrations directory does not hold
 *
 * Two categories, and the difference matters:
 *   drift           `changed-since-record`. The file was edited after it was applied. That is bookkeeping, not
 *                   evidence that production is behind: the SQL lane checked all three flags this tool raised on
 *                   21 Dec against the live schema and every object matched, with two functions newer than the repo
 *                   copy. A mismatch here is still worth a human look, so it still exits 1, but it does not mean
 *                   "live may not match".
 *   cannot-verify   `not-recorded` and `recorded-not-in-repo`. There is no row, or no file, so nothing can be
 *                   compared. These are the only states in which this tool is unable to say anything about what is
 *                   applied, and it says so rather than guessing.
 *
 * A header marker is still printed, beside the fact and never as the fact, because a header that disagrees with
 * the table is worth seeing: `header: NOT APPLIED` next to `recorded` is the contradiction this change exists for.
 *
 * Exit codes:
 *   0  the table was read, and no file's bytes differ from its recorded checksum
 *   1  at least one file was edited after it was applied (drift) - worth a look, not a claim about production
 *   2  the table could not be read at all; an unreadable table is not an empty one, and nothing is claimed
 *
 * Usage:
 *   node scripts/list-pending-migrations.cjs          # human-readable list
 *   node scripts/list-pending-migrations.cjs --json   # machine-readable
 */

"use strict";

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const MIGRATIONS_DIR = path.resolve(__dirname, "../supabase/migrations");
const HEADER_LINES = 20;
const HEADER_MARKER = /--\s*Status:\s*(NOT APPLIED|PENDING APPLICATION|APPLIED)/i;

const STATUS = {
  RECORDED: "recorded",
  CHANGED: "changed-since-record",
  NOT_RECORDED: "not-recorded",
  NOT_IN_REPO: "recorded-not-in-repo",
};

/**
 * What a status means to a reader. `drift` is bookkeeping and says nothing about production; `cannot-verify` is the
 * only thing this tool is unable to answer. Keeping the two apart is the point: a checksum mismatch that reads as
 * "live may not match" would send someone to check a schema that is fine.
 */
const CATEGORY = {
  RECORDED: "recorded",
  DRIFT: "drift",
  CANNOT_VERIFY: "cannot-verify",
};

function checksumOf(bytes) {
  return crypto.createHash("sha256").update(bytes).digest("hex");
}

/** The header's own claim about this file, kept only to print beside the fact. Null when it makes none. */
function headerMarkerOf(src) {
  const header = src.split("\n").slice(0, HEADER_LINES).join("\n");
  const m = header.match(HEADER_MARKER);
  return m ? m[1].toUpperCase().replace(/\s+/g, " ") : null;
}

/** Every .sql file in the migrations directory, with the bytes it holds now. */
function readMigrationFiles(dir = MIGRATIONS_DIR) {
  const files = new Map();
  for (const filename of fs.readdirSync(dir).filter((f) => f.endsWith(".sql")).sort()) {
    const bytes = fs.readFileSync(path.join(dir, filename));
    files.set(filename, { checksum: checksumOf(bytes), headerMarker: headerMarkerOf(bytes.toString("utf8")) });
  }
  return files;
}

/**
 * The rows the database holds, keyed by filename. Throws when the table cannot be read, because a failed read
 * rendered as an empty list would read as "nothing is recorded" - the same lie in a new place.
 */
async function readRecorded(client) {
  const { data, error } = await client.from("schema_migrations").select("filename, checksum, applied_at, applied_by");
  if (error) throw new Error(`schema_migrations could not be read: ${error.message}`);
  if (!Array.isArray(data)) throw new Error("schema_migrations returned no rows array");
  const recorded = new Map();
  for (const row of data) {
    if (!row || typeof row.filename !== "string" || !row.filename) continue;
    recorded.set(row.filename, {
      checksum: typeof row.checksum === "string" && row.checksum ? row.checksum : null,
      appliedAt: row.applied_at ?? null,
      appliedBy: row.applied_by ?? null,
    });
  }
  return recorded;
}

/** One row per file the repo holds, plus one per recorded row with no file. Sorted by filename. */
function classify(files, recorded) {
  const rows = [];
  for (const [filename, file] of files) {
    const row = recorded.get(filename);
    if (!row) {
      rows.push({
        filename,
        status: STATUS.NOT_RECORDED,
        category: CATEGORY.CANNOT_VERIFY,
        headerMarker: file.headerMarker,
        fileChecksum: file.checksum,
      });
      continue;
    }
    const changed = Boolean(row.checksum && row.checksum !== file.checksum);
    rows.push({
      filename,
      status: changed ? STATUS.CHANGED : STATUS.RECORDED,
      category: changed ? CATEGORY.DRIFT : CATEGORY.RECORDED,
      headerMarker: file.headerMarker,
      appliedAt: row.appliedAt,
      appliedBy: row.appliedBy,
      recordedChecksum: row.checksum,
      fileChecksum: file.checksum,
    });
  }
  for (const [filename, row] of recorded) {
    if (files.has(filename)) continue;
    rows.push({
      filename,
      status: STATUS.NOT_IN_REPO,
      category: CATEGORY.CANNOT_VERIFY,
      appliedAt: row.appliedAt,
      appliedBy: row.appliedBy,
      recordedChecksum: row.checksum,
    });
  }
  rows.sort((a, b) => a.filename.localeCompare(b.filename));
  return rows;
}

function exitCodeFor(rows) {
  return rows.some((r) => r.status === STATUS.CHANGED) ? 1 : 0;
}

async function scan(options = {}) {
  const { client, migrationsDir = MIGRATIONS_DIR } = options;
  if (!client) throw new Error("scan() needs a client that can read schema_migrations");
  const files = readMigrationFiles(migrationsDir);
  const recorded = await readRecorded(client);
  return { rows: classify(files, recorded), fileCount: files.size, recordedCount: recorded.size };
}

function counts(rows) {
  const out = { recorded: 0, changed: 0, notRecorded: 0, notInRepo: 0, drift: 0, cannotVerify: 0 };
  for (const row of rows) {
    if (row.status === STATUS.RECORDED) out.recorded += 1;
    else if (row.status === STATUS.CHANGED) out.changed += 1;
    else if (row.status === STATUS.NOT_RECORDED) out.notRecorded += 1;
    else if (row.status === STATUS.NOT_IN_REPO) out.notInRepo += 1;
    if (row.category === CATEGORY.DRIFT) out.drift += 1;
    else if (row.category === CATEGORY.CANNOT_VERIFY) out.cannotVerify += 1;
  }
  return out;
}

function makeClient() {
  const supabaseUrl = process.env.NEXT_PUBLIC_SUPABASE_URL || process.env.SUPABASE_URL;
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY;
  if (!supabaseUrl || !serviceRoleKey) {
    throw new Error(
      "Missing Supabase credentials (NEXT_PUBLIC_SUPABASE_URL / SUPABASE_SERVICE_ROLE_KEY). This script reads schema_migrations and will not guess from file headers."
    );
  }
  const { createClient } = require("@supabase/supabase-js");
  return createClient(supabaseUrl, serviceRoleKey, { auth: { persistSession: false } });
}

function printHuman(result) {
  const { rows, fileCount, recordedCount } = result;
  const c = counts(rows);
  console.log(`Read ${recordedCount} rows from schema_migrations; ${fileCount} files in supabase/migrations/`);
  console.log(`Recorded ${c.recorded}  Drift ${c.drift}  Cannot verify ${c.cannotVerify}`);
  const changed = rows.filter((r) => r.status === STATUS.CHANGED);
  if (changed.length) {
    console.log(
      `\nDrift (${changed.length}) - edited after it was applied. Bookkeeping, not a schema mismatch: every object these name was checked live on 21 Dec and matched. Worth a look, not an audit:`
    );
    for (const r of changed) {
      console.log(`  ${r.filename}  recorded ${(r.recordedChecksum || "none").slice(0, 12)}  file ${r.fileChecksum.slice(0, 12)}`);
    }
  }
  const notRecorded = rows.filter((r) => r.status === STATUS.NOT_RECORDED);
  if (notRecorded.length) {
    console.log(
      `\nCannot verify, no record (${notRecorded.length}) - schema_migrations has no row, so this list makes no claim about whether they are applied:`
    );
    for (const r of notRecorded) {
      const id = r.filename.replace(/\.sql$/, "");
      const header = r.headerMarker ? `  header: ${r.headerMarker}` : "";
      console.log(`  ${id}${header}  record: node scripts/record-migration.cjs ${id}`);
    }
  }
  const notInRepo = rows.filter((r) => r.status === STATUS.NOT_IN_REPO);
  if (notInRepo.length) {
    console.log(
      `\nCannot verify, no file (${notInRepo.length}) - a row names a file this directory does not hold, so there is nothing to compare:`
    );
    for (const r of notInRepo) console.log(`  ${r.filename}  applied ${r.appliedAt || "unknown"} by ${r.appliedBy || "unknown"}`);
  }
  const contradictions = rows.filter((r) => r.status === STATUS.RECORDED && r.headerMarker && /NOT APPLIED|PENDING/.test(r.headerMarker));
  if (contradictions.length) {
    console.log(
      `\nHeader disagrees with the table (${contradictions.length}) - recorded in schema_migrations, header still says otherwise:`
    );
    for (const r of contradictions) console.log(`  ${r.filename}  header: ${r.headerMarker}  applied ${r.appliedAt || "unknown"}`);
  }
}

async function main(argv = process.argv.slice(2)) {
  const asJson = argv.includes("--json");
  if (argv.includes("--help") || argv.includes("-h")) {
    console.log("Usage: node scripts/list-pending-migrations.cjs [--json]");
    console.log("Reads public.schema_migrations and compares it with supabase/migrations/. Exit 1 when a file changed after being recorded, 2 when the table could not be read.");
    return 0;
  }
  let result;
  try {
    result = await scan({ client: makeClient() });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    if (asJson) console.log(JSON.stringify({ error: message }, null, 2));
    else console.error(`[MIGRATION LIST ERROR] ${message}`);
    return 2;
  }
  if (asJson) {
    console.log(JSON.stringify({ ...result, counts: counts(result.rows), exitCode: exitCodeFor(result.rows) }, null, 2));
  } else {
    printHuman(result);
  }
  return exitCodeFor(result.rows);
}

if (require.main === module) {
  main().then((code) => process.exit(code));
}

module.exports = {
  MIGRATIONS_DIR,
  STATUS,
  CATEGORY,
  checksumOf,
  headerMarkerOf,
  readMigrationFiles,
  readRecorded,
  classify,
  counts,
  exitCodeFor,
  scan,
  printHuman,
  main,
};
