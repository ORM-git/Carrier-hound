/**
 * The pending-migration list reads the database, not the file header.
 *
 * On 21 Dec 2026 `scripts/list-pending-migrations.cjs` printed "NOT APPLIED" for migrations that `schema_migrations`
 * held rows for, because its only input was a `-- Status:` comment inside each file. A header is a claim somebody
 * typed; the table is what was recorded. The tool named itself after the question a reader actually has ("what is
 * pending?") and answered it from the wrong source, so a live migration read as unapplied and an unrecorded one read
 * as applied, with nothing in the output to cast doubt on either.
 *
 * These cells pin the table as the authority, and pin the states the header could never distinguish:
 *
 *   1. a row plus matching bytes is `recorded`;
 *   2. a row whose bytes have changed since is `changed-since-record`, and is not reported as recorded;
 *   3. a file with no row is `not-recorded` even when its header says APPLIED;
 *   4. a file whose header says NOT APPLIED but which has a matching row is `recorded`, with the header kept visible
 *      as the contradiction it is;
 *   5. a row naming a file the directory does not hold is `recorded-not-in-repo`;
 *   6. a failed table read throws instead of falling back to headers - the non-vacuity guard, since a silent fallback
 *      would pass cells 1-5 while restoring the exact bug this change removes;
 *   7. the exit code is 1 only when a recorded file's bytes changed, and 2 comes from main() when the table is
 *      unreadable.
 *
 * Usage: npx tsx scripts/test-list-pending-migrations.ts
 */
import { mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";

const {
  STATUS,
  CATEGORY,
  checksumOf,
  classify,
  counts,
  exitCodeFor,
  scan,
  printHuman,
} = require("./list-pending-migrations.cjs");

let failures = 0;
function check(name: string, fn: () => string | null | Promise<string | null>): Promise<void> {
  return Promise.resolve()
    .then(fn)
    .then((failure) => {
      if (failure) {
        failures += 1;
        console.error(`FAIL ${name}`);
        console.error(`     ${failure}`);
      } else {
        console.log(`PASS ${name}`);
      }
    })
    .catch((err) => {
      failures += 1;
      console.error(`FAIL ${name}`);
      console.error(`     threw: ${err instanceof Error ? err.message : String(err)}`);
    });
}

/** A client that answers `from("schema_migrations").select(...)` with the rows given, and records the tables asked for. */
function fakeClient(rows: Array<Record<string, unknown>> | { errorMessage: string }) {
  const tables: string[] = [];
  return {
    tables,
    from(table: string) {
      tables.push(table);
      return {
        select: () =>
          Promise.resolve(
            Array.isArray(rows) ? { data: rows, error: null } : { data: null, error: { message: rows.errorMessage } }
          ),
      };
    },
  };
}

function fixture(files: Record<string, string>): string {
  const dir = mkdtempSync(path.join(tmpdir(), "migrations-"));
  for (const [name, body] of Object.entries(files)) writeFileSync(path.join(dir, name), body, "utf8");
  return dir;
}

function rowFor(filename: string, body: string, extra: Record<string, unknown> = {}) {
  return { filename, checksum: checksumOf(Buffer.from(body, "utf8")), applied_at: "2026-12-21T12:00:00Z", applied_by: "instinct-agent", ...extra };
}

type ScannedRow = { filename: string; status: string; category?: string; headerMarker?: string | null };

function byName(rows: ScannedRow[]) {
  const map = new Map<string, ScannedRow>();
  for (const r of rows) map.set(r.filename, r);
  return map;
}

async function main() {
  const dirs: string[] = [];
  const dir = (files: Record<string, string>) => {
    const d = fixture(files);
    dirs.push(d);
    return d;
  };

  await check("a row with matching bytes is recorded", async () => {
    const body = "ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS x INTEGER;\n";
    const d = dir({ "20260101a_x.sql": body });
    const result = await scan({ client: fakeClient([rowFor("20260101a_x.sql", body)]), migrationsDir: d });
    const row = byName(result.rows).get("20260101a_x.sql");
    if (row?.status !== STATUS.RECORDED) return `expected recorded, got ${row?.status}`;
    return null;
  });

  await check("a row whose file changed since is changed-since-record, not recorded", async () => {
    const recorded = "ALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS x INTEGER;\n";
    const nowOnDisk = recorded + "-- edited after it was applied\n";
    const d = dir({ "20260101a_x.sql": nowOnDisk });
    const result = await scan({ client: fakeClient([rowFor("20260101a_x.sql", recorded)]), migrationsDir: d });
    const rows = result.rows.filter((r: { filename: string }) => r.filename === "20260101a_x.sql");
    if (rows.length !== 1) return `expected exactly one row, got ${rows.length}`;
    const only: ScannedRow | undefined = rows[0];
    if (!only) return "expected one row, got none";
    if (only.status !== STATUS.CHANGED) return `expected changed-since-record, got ${only.status}`;
    if (exitCodeFor(result.rows) !== 1) return `expected exit 1, got ${exitCodeFor(result.rows)}`;
    return null;
  });

  await check("a file with no row is not-recorded even when its header says APPLIED", async () => {
    const d = dir({ "20260102a_y.sql": "-- Status: APPLIED\nALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS y INTEGER;\n" });
    const result = await scan({ client: fakeClient([]), migrationsDir: d });
    const row = byName(result.rows).get("20260102a_y.sql");
    if (row?.status !== STATUS.NOT_RECORDED) return `expected not-recorded, got ${row?.status}`;
    if (exitCodeFor(result.rows) !== 0) return `expected exit 0, a missing row is not a changed file; got ${exitCodeFor(result.rows)}`;
    return null;
  });

  await check("a file whose header says NOT APPLIED but which has a matching row is recorded, header kept", async () => {
    const body = "-- Status: NOT APPLIED\nALTER TABLE public.jobs ADD COLUMN IF NOT EXISTS z INTEGER;\n";
    const d = dir({ "20260103a_z.sql": body });
    const result = await scan({ client: fakeClient([rowFor("20260103a_z.sql", body)]), migrationsDir: d });
    const row = byName(result.rows).get("20260103a_z.sql");
    if (row?.status !== STATUS.RECORDED) return `expected recorded, got ${row?.status}`;
    if (row?.headerMarker !== "NOT APPLIED") return `expected the header kept as NOT APPLIED, got ${row?.headerMarker}`;
    return null;
  });

  await check("a row naming a file the repo does not hold is recorded-not-in-repo", async () => {
    const d = dir({ "20260104a_here.sql": "SELECT 1;\n" });
    const result = await scan({
      client: fakeClient([rowFor("20260105a_gone.sql", "SELECT 1;\n")]),
      migrationsDir: d,
    });
    const row = byName(result.rows).get("20260105a_gone.sql");
    if (row?.status !== STATUS.NOT_IN_REPO) return `expected recorded-not-in-repo, got ${row?.status}`;
    const c = counts(result.rows);
    if (c.notInRepo !== 1 || c.notRecorded !== 1) return `expected 1 not-in-repo and 1 not-recorded, got ${JSON.stringify(c)}`;
    return null;
  });

  await check("a failed table read throws instead of falling back to headers", async () => {
    const d = dir({ "20260106a_h.sql": "-- Status: APPLIED\nSELECT 1;\n" });
    let threw = false;
    try {
      await scan({ client: fakeClient({ errorMessage: "permission denied for table schema_migrations" }), migrationsDir: d });
    } catch (err) {
      threw = true;
      const message = err instanceof Error ? err.message : String(err);
      if (!message.includes("schema_migrations could not be read")) return `threw without naming the table: ${message}`;
    }
    if (!threw) return "scan() returned a list after the table read failed - a header fallback would look exactly like this";
    return null;
  });

  await check("the table is read once, by name", async () => {
    const d = dir({ "20260107a_q.sql": "SELECT 1;\n" });
    const client = fakeClient([]);
    await scan({ client, migrationsDir: d });
    if (client.tables.length !== 1 || client.tables[0] !== "schema_migrations") {
      return `expected one read of schema_migrations, got ${JSON.stringify(client.tables)}`;
    }
    return null;
  });

  await check("every file in the directory appears exactly once", async () => {
    const a = "SELECT 1;\n";
    const b = "SELECT 2;\n";
    const d = dir({ "20260108a_a.sql": a, "20260109a_b.sql": b });
    const result = await scan({ client: fakeClient([rowFor("20260108a_a.sql", a)]), migrationsDir: d });
    const names = result.rows.map((r: { filename: string }) => r.filename);
    const unique = new Set(names);
    if (names.length !== unique.size) return `a filename appears twice: ${names.join(", ")}`;
    if (unique.size !== 2) return `expected both files, got ${names.join(", ")}`;
    const sorted = [...names].sort();
    if (names.join("|") !== sorted.join("|")) return `rows are not sorted: ${names.join(", ")}`;
    return null;
  });

  await check("a changed file is drift, not a claim that live may not match", async () => {
    const recorded = "SELECT 1;\n";
    const d = dir({ "20260110a_d.sql": recorded + "-- edited after apply\n" });
    const result = await scan({ client: fakeClient([rowFor("20260110a_d.sql", recorded)]), migrationsDir: d });
    const row: ScannedRow | undefined = result.rows[0];
    if (!row) return "expected one row, got none";
    if (row.category !== CATEGORY.DRIFT) return `expected category drift, got ${row.category}`;
    if (row.category === CATEGORY.CANNOT_VERIFY) return "drift was categorised as unverifiable, which sends someone to audit a schema that is fine";
    return null;
  });

  await check("only a missing row or a missing file is cannot-verify", async () => {
    const body = "SELECT 1;\n";
    const d = dir({ "20260111a_e.sql": body, "20260112a_f.sql": body });
    const result = await scan({
      client: fakeClient([rowFor("20260111a_e.sql", body), rowFor("20260112a_gone.sql", body)]),
      migrationsDir: d,
    });
    const rows = byName(result.rows);
    if (rows.get("20260111a_e.sql")?.category !== CATEGORY.RECORDED) return "a matching row was not categorised recorded";
    if (rows.get("20260112a_f.sql")?.category !== CATEGORY.CANNOT_VERIFY) return "a file with no row was not categorised cannot-verify";
    if (rows.get("20260112a_gone.sql")?.category !== CATEGORY.CANNOT_VERIFY) return "a row with no file was not categorised cannot-verify";
    const c = counts(result.rows);
    if (c.drift !== 0 || c.cannotVerify !== 2) return `expected drift 0 and cannotVerify 2, got ${JSON.stringify(c)}`;
    return null;
  });

  await check("the printed drift section says bookkeeping, and never says live may not match", async () => {
    const recorded = "SELECT 1;\n";
    const d = dir({ "20260113a_h.sql": recorded + "-- edited after apply\n" });
    const result = await scan({ client: fakeClient([rowFor("20260113a_h.sql", recorded)]), migrationsDir: d });
    const lines: string[] = [];
    const realLog = console.log;
    console.log = (...args: unknown[]) => lines.push(args.join(" "));
    try {
      printHuman(result);
    } finally {
      console.log = realLog;
    }
    const out = lines.join("\n");
    if (!/Drift \(1\)/.test(out)) return `expected a Drift (1) section, got: ${out}`;
    if (!/bookkeeping/i.test(out)) return `expected the drift section to call itself bookkeeping, got: ${out}`;
    if (/may not match|out of date/i.test(out)) return `the drift section implies production may be out of step: ${out}`;
    return null;
  });

  await check("an unreadable table exits 2 from main()", async () => {
    const { main } = require("./list-pending-migrations.cjs");
    const savedUrl = process.env.NEXT_PUBLIC_SUPABASE_URL;
    const savedKey = process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.NEXT_PUBLIC_SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    let code: number;
    try {
      code = await main(["--json"]);
    } finally {
      if (savedUrl !== undefined) process.env.NEXT_PUBLIC_SUPABASE_URL = savedUrl;
      if (savedKey !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = savedKey;
    }
    if (code !== 2) return `expected exit 2 without credentials, got ${code}`;
    return null;
  });

  for (const d of dirs) rmSync(d, { recursive: true, force: true });

  if (failures > 0) {
    console.error(`\n${failures} cell(s) failed`);
    process.exit(1);
  }
  console.log("\nAll list-pending-migrations cells passed.");
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
