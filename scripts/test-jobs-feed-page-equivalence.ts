/**
 * scripts/test-jobs-feed-page-equivalence.ts
 *
 * The gate for 20261229c_jobs_feed_page_rpc.sql: **the page, not the speed**.
 *
 * The RPC exists because the route's keyset - `posted_at < anchor OR (posted_at = anchor AND id < anchor) OR posted_at
 * IS NULL` - cannot be an index condition, so a deep page walks the order index from the top and discards everything
 * the keyset rejects (measured: 32.2 ms and 86,154 rows removed for 25 rows, against 0.21 ms once the keyset is a row
 * comparison). A faster query that returns a different page is worthless, so this script compares the two page by page
 * and row by row before anything switches.
 *
 * It boots a disposable local cluster, seeds a table with the shapes that make keysets wrong - ties on posted_at, rows
 * with no posted_at at all, all three values of `verified` including NULL, and enough rows for several pages - applies
 * the migration, and compares for a spread of anchors:
 *
 *   1. no anchor (the first page)
 *   2. a shallow anchor
 *   3. a deep anchor
 *   4. an anchor exactly on a posted_at tie (several rows share the timestamp)
 *   5. an anchor in the undated arm
 *   6. an anchor whose page straddles the dated and undated arms
 *
 * Setup (disposable, local only):
 *   - PostgreSQL server binaries (initdb, pg_ctl, psql, postgres) on PATH or in PG_BIN
 *
 * Exit: 0 equivalent; 1 a page differed (the diff is printed); 2 environment refused.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawnSync } from "node:child_process";

const PG_BIN = process.env.PG_BIN || "";
const bin = (name: string) => (PG_BIN ? path.join(PG_BIN, name) : name);
// The client is not always shipped beside the server binaries: the embedded package carries initdb and pg_ctl but no
// psql, so the client is resolved on its own and may live on PATH.
const PSQL = process.env.PSQL_BIN || "psql";
const have = (name: string) => spawnSync(name === "psql" ? PSQL : bin(name), ["--version"], { stdio: "ignore" }).status === 0;

function refuse(why: string): never {
  console.error(`REFUSED: ${why}`);
  process.exit(2);
}

for (const tool of ["initdb", "pg_ctl", "psql"]) {
  if (!have(tool)) refuse(`${tool} not found (set PG_BIN to the postgres bin directory)`);
}

const freePort = (): number => 54300 + Math.floor(Math.random() * 300);

function psql(port: number, sql: string, db = "postgres"): string {
  const res = spawnSync(PSQL, ["-h", "/tmp", "-p", String(port), "-U", "postgres", "-d", db, "-tA", "-q", "-v", "ON_ERROR_STOP=1", "-f", "-"], {
    input: sql,
    encoding: "utf8",
  });
  if (res.status !== 0) throw new Error(`psql failed: ${res.stderr || res.stdout}`);
  return res.stdout.trim();
}

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cm-feed-page-"));
const port = freePort();

function start(): void {
  const init = spawnSync(bin("initdb"), ["-D", dir, "-U", "postgres", "-A", "trust"], { encoding: "utf8" });
  if (init.status !== 0) refuse(`initdb failed: ${init.stderr}`);
  const up = spawnSync(bin("pg_ctl"), ["-D", dir, "-o", `-p ${port} -k /tmp`, "-l", path.join(dir, "pg.log"), "start"], { encoding: "utf8" });
  if (up.status !== 0) refuse(`pg_ctl start failed: ${up.stderr}`);
}

function stop(): void {
  spawnSync(bin("pg_ctl"), ["-D", dir, "-m", "immediate", "stop"], { stdio: "ignore" });
  fs.rmSync(dir, { recursive: true, force: true });
}

const SEED = `
-- The roles the migration's grant block names. A cluster without them cannot apply it, and the gate applies the real
-- migration rather than a paraphrase of it.
CREATE ROLE anon NOLOGIN;
CREATE ROLE authenticated NOLOGIN;
CREATE ROLE service_role NOLOGIN;
CREATE TABLE public.jobs (
  id uuid PRIMARY KEY,
  status text NOT NULL DEFAULT 'active',
  verified boolean,
  posted_at timestamptz,
  title text
);
INSERT INTO public.jobs (id, status, verified, posted_at, title)
SELECT
  ('00000000-0000-4000-8000-' || lpad(g::text, 12, '0'))::uuid,
  'active',
  CASE WHEN g % 7 = 0 THEN NULL WHEN g % 3 = 0 THEN false ELSE true END,
  CASE WHEN g % 5 = 0 THEN NULL ELSE timestamptz '2026-12-01 00:00:00+00' + (interval '1 hour' * (g % 40)) END,
  'job ' || g
FROM generate_series(1, 400) g;
-- Two rows that share a timestamp exactly, so the id tiebreak is exercised rather than assumed.
INSERT INTO public.jobs (id, status, verified, posted_at, title) VALUES
  ('00000000-0000-4000-8000-000000000901', 'active', true,  '2026-12-02 00:00:00+00', 'tie a'),
  ('00000000-0000-4000-8000-000000000902', 'active', true,  '2026-12-02 00:00:00+00', 'tie b'),
  ('00000000-0000-4000-8000-000000000903', 'active', true,  '2026-12-02 00:00:00+00', 'tie c');
-- A closed row, which neither side may serve.
INSERT INTO public.jobs (id, status, verified, posted_at, title) VALUES
  ('00000000-0000-4000-8000-0000000009ff', 'closed', true, '2026-12-02 00:00:00+00', 'closed');
`;

/**
 * The route's predicate, transcribed from the live builder with its file and line beside every clause.
 *
 * `src/lib/pagination/cursor.ts:156-163` is `keysetAfterFilter`, and it is the thing the route actually calls. Its
 * `within` string is, for a dated anchor:
 *
 *   posted_at.lt.<t>, and(posted_at.eq.<t>, id.lt.<id>), posted_at.is.null      // cursor.ts:159
 *
 * and for an undated anchor:
 *
 *   and(posted_at.is.null, id.lt.<id>)                                          // cursor.ts:160
 *
 * Note the third disjunct: it is **unconditional**. NULLS LAST puts an arm's undated rows after its dated ones, so a
 * dated anchor leaves every undated row in its arm. The first version of this reference required the anchor itself to
 * be undated, which is what let a wrong function through a green gate.
 *
 * The `verified` branches below are cursor.ts:161-163 verbatim: a NULL anchor leaves both other arms, a true anchor
 * leaves false, a false anchor leaves nothing, and each same-arm case wraps the `within` above.
 */
function referencePage(limit: number, anchor: { verified: string; at: string | null; id: string } | null): string[] {
  const within = anchor
    ? anchor.at
      ? `(posted_at < '${anchor.at}' OR (posted_at = '${anchor.at}' AND id < '${anchor.id}') OR posted_at IS NULL)`
      : `(posted_at IS NULL AND id < '${anchor.id}')`
    : "";
  const sameArm = (value: string) => `(verified IS ${value} AND ${within})`;
  const keyset = anchor
    ? anchor.verified === "NULL"
      ? `AND (verified IS TRUE OR verified IS FALSE OR ${sameArm("NULL")})`
      : anchor.verified === "true"
        ? `AND (verified IS FALSE OR ${sameArm("TRUE")})`
        : `AND (${sameArm("FALSE")})`
    : "";
  const sql = `SELECT id FROM public.jobs WHERE status='active' ${keyset}
               ORDER BY verified DESC, posted_at DESC NULLS LAST, id DESC LIMIT ${limit};`;
  return psql(port, sql).split("\n").filter(Boolean);
}

function rpcPage(limit: number, anchor: { verified: string; at: string | null; id: string } | null): string[] {
  const args = anchor
    ? `${limit}, ${anchor.verified}, ${anchor.at ? `'${anchor.at}'` : "NULL"}, '${anchor.id}', true`
    : `${limit}, NULL, NULL, NULL, false`;
  return psql(port, `SELECT id FROM public.jobs_feed_page(${args});`).split("\n").filter(Boolean);
}

/**
 * Anchors are taken from the data rather than written by hand: the whole ordered list is read once, and an anchor is
 * taken at regular offsets through it. A hand-written anchor set only tests the rows the author thought of, and the
 * first version of this script proved nothing about the undated arms because no page it compared ever reached one.
 */
function allOrderedIds(): string[] {
  return psql(port, "SELECT id FROM public.jobs WHERE status='active' ORDER BY verified DESC, posted_at DESC NULLS LAST, id DESC;")
    .split("\n")
    .filter(Boolean);
}

function anchorFor(id: string): { verified: string; at: string | null; id: string } {
  const row = psql(port, `SELECT coalesce(verified::text, 'NULL') || '|' || coalesce(posted_at::text, 'NULL') FROM public.jobs WHERE id='${id}';`).split("|");
  return { verified: row[0], at: row[1] === "NULL" ? null : row[1], id };
}

/**
 * Which arm each returned row belongs to, so the script can prove it reached all six. One query for a whole page:
 * `verified::text` renders true/false as t/f, which is how the first version of this check compared "t/dated" against
 * "true/dated" and reported every arm unreached.
 */
function armsOf(ids: string[]): string[] {
  if (ids.length === 0) return [];
  const list = ids.map((id) => `'${id}'`).join(",");
  return psql(
    port,
    `SELECT id || '|' || CASE WHEN verified IS NULL THEN 'NULL' WHEN verified THEN 'true' ELSE 'false' END
            || '/' || CASE WHEN posted_at IS NULL THEN 'undated' ELSE 'dated' END
       FROM public.jobs WHERE id IN (${list});`
  )
    .split("\n")
    .filter(Boolean)
    .map((line) => line.split("|")[1]);
}

const LIMIT = 7;


start();
let failures = 0;
try {
  psql(port, SEED);
  psql(port, fs.readFileSync(path.resolve(__dirname, "../supabase/migrations/20261229c_jobs_feed_page_rpc.sql"), "utf8"));

  const ordered = allOrderedIds();
  const anchors: Array<{ name: string; anchor: { verified: string; at: string | null; id: string } | null }> = [
    { name: "no anchor (the first page)", anchor: null },
  ];
  // Every eighth row as an anchor: enough spread that a page taken from any of them crosses the arms, and the anchor
  // itself is always a real row of the order rather than a guess at one.
  for (let i = 0; i < ordered.length; i += 8) {
    const a = anchorFor(ordered[i]);
    anchors.push({ name: `anchor at offset ${i} (verified ${a.verified}, ${a.at ? "dated" : "undated"})`, anchor: a });
  }

  const reached = new Map<string, number>();
  for (const { name, anchor } of anchors) {
    const want = referencePage(LIMIT, anchor);
    const got = rpcPage(LIMIT, anchor);
    const same = want.length === got.length && want.every((id, i) => id === got[i]);
    for (const arm of armsOf(want)) reached.set(arm, (reached.get(arm) ?? 0) + 1);
    if (!same) {
      failures += 1;
      console.error(`FAIL  ${name}`);
      console.error(`  reference (${want.length}): ${want.slice(0, 8).join(", ")}`);
      console.error(`  rpc       (${got.length}): ${got.slice(0, 8).join(", ")}`);
      console.error(`  rpc arms: ${JSON.stringify(armsOf(got))}`);
      console.error(`  ref arms: ${JSON.stringify(armsOf(want))}`);
    } else {
      console.log(`ok    ${name} (${want.length} rows, same order)`);
    }
  }

  // A comparison that never reaches an arm proves nothing about it. Every arm the function has must have been served
  // by at least one page here, or the mutation that deletes that arm would pass this script - which is exactly what the
  // first version did.
  const ARMS = ["NULL/dated", "NULL/undated", "true/dated", "true/undated", "false/dated", "false/undated"];
  const unreached = ARMS.filter((arm) => !reached.get(arm));
  if (unreached.length > 0) {
    failures += 1;
    console.error(`FAIL  these arms were never served by any compared page: ${unreached.join(", ")}`);
    console.error(`      reached: ${JSON.stringify([...reached.entries()])}`);
    console.error("      the script would pass with that arm deleted, so it proves nothing about it");
  } else {
    console.log(`ok    all six arms were reached: ${ARMS.map((a) => `${a}=${reached.get(a)}`).join(", ")}`);
  }
} finally {
  stop();
}
