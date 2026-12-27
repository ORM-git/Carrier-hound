/**
 * Row 25 first slice: 20261130a raw source snapshots, offline only (PGlite + stubbed fetch).
 * The writer runs against the real SQL functions through a PGlite-backed rpc shim.
 * No production DB, no network, no live source fetch.
 */
import fs from "node:fs";
import path from "node:path";
import { createHash } from "node:crypto";
import { PGlite } from "@electric-sql/pglite";
import { afterEach, describe, expect, it, vi } from "vitest";
import {
  RAW_SNAPSHOT_HARD_MAX_BYTES,
  rawSnapshotConfig,
  writeRawSourceSnapshot,
  type SnapshotRpcClient,
} from "../rawSourceSnapshot";
import { purgeRawSourceSnapshots } from "../rawSnapshotRetention";
import { emptySnapshotTotals, runWithRawCapture, writeCapturedSnapshots } from "../../../../scripts/utils/rawSnapshotCapture";
import { politeFetchJson } from "../../../../scripts/utils/polite-fetch";

const MIGRATION = fs.readFileSync(path.resolve(__dirname, "../../../../supabase/migrations/20261130a_raw_source_snapshots.sql"), "utf8");
const ON = rawSnapshotConfig({ RAW_SOURCE_SNAPSHOTS_ENABLED: "true", GITHUB_SHA: "abcdef1234567890" });
const enc = (s: string) => new TextEncoder().encode(s);
const sha = (b: Uint8Array) => createHash("sha256").update(b).digest("hex");
const base = { sourceKey: "greenhouse:acme", sourceUrl: "https://boards-api.greenhouse.io/v1/boards/acme/jobs?content=true", contentType: "application/json; charset=utf-8", externalJobId: "123" };

const dbs: PGlite[] = [];
afterEach(async () => {
  vi.unstubAllGlobals();
  while (dbs.length) await dbs.pop()!.close();
});

async function setup(sql: string | null = MIGRATION) {
  const db = new PGlite();
  dbs.push(db);
  // service_role has BYPASSRLS in Supabase; anon/authenticated do not.
  await db.exec(`CREATE ROLE anon; CREATE ROLE authenticated; CREATE ROLE service_role BYPASSRLS;
    -- sentinels the purge must never touch
    CREATE TABLE public.jobs (id int); CREATE TABLE public.job_descriptions (id int); CREATE TABLE public.users (id int);
    CREATE TABLE public.payment_orders (id int); CREATE TABLE public.webhook_events (id int);
    INSERT INTO jobs VALUES (1); INSERT INTO job_descriptions VALUES (1); INSERT INTO users VALUES (1);
    INSERT INTO payment_orders VALUES (1); INSERT INTO webhook_events VALUES (1);`);
  if (sql) {
    await db.exec(sql);
    await db.exec(sql); // idempotent re-run
  }
  return db;
}

/** supabase-js style rpc over PGlite: named args, PostgREST hex bytea text decoded to bytes. */
function rpcClient(db: PGlite): SnapshotRpcClient & { calls: number } {
  const c = {
    calls: 0,
    async rpc(fn: string, args: Record<string, unknown>) {
      c.calls++;
      const names = Object.keys(args);
      const values = names.map((n) => (n === "p_payload" ? Uint8Array.from(Buffer.from(String(args[n]).slice(2), "hex")) : args[n]));
      try {
        const { rows } = await db.query(`SELECT * FROM public.${fn}(${names.map((n, i) => `${n} => $${i + 1}`).join(", ")})`, values);
        return { data: rows, error: null };
      } catch (e: any) {
        return { data: null, error: { message: e.message, code: e.code } };
      }
    },
  };
  return c;
}

const write = (db: PGlite, body: Uint8Array, extra: Record<string, unknown> = {}) =>
  writeRawSourceSnapshot(rpcClient(db), { ...base, fetchedAt: new Date(), body, ...extra }, ON);
const count = async (db: PGlite, table = "raw_source_snapshots") => Number((await db.query<{ n: number }>(`SELECT count(*)::int n FROM ${table}`)).rows[0].n);
const direct = (db: PGlite, body: Uint8Array, opts: { url?: string; fetchedAgoDays?: number; days?: number; job?: string } = {}) =>
  db.query(
    `SELECT * FROM record_raw_source_snapshot(p_source_key => 'greenhouse:acme', p_source_url => $1, p_content_type => 'application/json',
       p_fetched_at => now() - make_interval(days => $2), p_mapping_version => 'test', p_payload => $3, p_external_job_id => $4, p_retention_days => $5)`,
    [opts.url ?? base.sourceUrl, opts.fetchedAgoDays ?? 0, body, opts.job ?? "j", opts.days ?? 30]
  );

// Shared assertions, reused by the negative controls below.
async function assertImmutable(db: PGlite) {
  const r = await write(db, enc('{"v":1}'));
  expect(r.status).toBe("written");
  await expect(db.query("UPDATE raw_source_snapshots SET payload = 'x'::bytea, payload_bytes = 1")).rejects.toThrow(/immutable/);
  await expect(db.query("UPDATE raw_source_snapshots SET mapping_version = 'other'")).rejects.toThrow(/immutable/);
}
async function assertIdempotent(db: PGlite) {
  const a = await write(db, enc('{"jobs":[1]}'));
  const b = await write(db, enc('{"jobs":[1]}'));
  expect(a.status).toBe("written");
  expect(b.status).toBe("duplicate");
  expect(b.status !== "skipped" && b.status !== "failed" && a.status === "written" && b.snapshotId === a.snapshotId).toBe(true);
  expect(await count(db)).toBe(1);
}
async function assertRetentionDeletesOnlyExpired(db: PGlite) {
  await direct(db, enc("old-1"), { fetchedAgoDays: 40, job: "a" });
  await direct(db, enc("old-2"), { fetchedAgoDays: 31, job: "b" });
  await direct(db, enc("fresh"), { fetchedAgoDays: 1, job: "c" });
  const { rows } = await db.query<any>("SELECT * FROM purge_raw_source_snapshots(dry_run => false, batch_size => 1000)");
  expect(Number(rows[0].rows_deleted)).toBe(2);
  const left = await db.query<{ external_job_id: string }>("SELECT external_job_id FROM raw_source_snapshots");
  expect(left.rows.map((r) => r.external_job_id)).toEqual(["c"]);
  for (const t of ["jobs", "job_descriptions", "users", "payment_orders", "webhook_events"]) expect(await count(db, t)).toBe(1);
}

describe("20261130a raw_source_snapshots contract (PGlite)", () => {
  it("1. creates the table, indexes, constraints, trigger and RLS", async () => {
    const db = await setup();
    const cols = await db.query<{ column_name: string }>(
      "SELECT column_name FROM information_schema.columns WHERE table_name = 'raw_source_snapshots' ORDER BY ordinal_position"
    );
    expect(cols.rows.map((r) => r.column_name)).toEqual([
      "id", "source_key", "external_job_id", "ingestion_run_id", "source_url", "content_type", "fetched_at",
      "mapping_version", "payload_sha256", "payload_bytes", "payload", "retention_expires_at", "created_at",
    ]);
    const idx = await db.query<{ indexname: string }>("SELECT indexname FROM pg_indexes WHERE tablename = 'raw_source_snapshots' ORDER BY 1");
    expect(idx.rows.map((r) => r.indexname)).toEqual([
      "raw_source_snapshots_identity", "raw_source_snapshots_pkey", "raw_source_snapshots_retention", "raw_source_snapshots_source_fetched",
    ]);
    const con = await db.query<{ conname: string }>("SELECT conname FROM pg_constraint WHERE conrelid = 'public.raw_source_snapshots'::regclass");
    for (const name of ["raw_source_snapshots_bytes_match", "raw_source_snapshots_hash_match", "raw_source_snapshots_retention_window", "raw_source_snapshots_url_safe", "raw_source_snapshots_content_type_safe"]) {
      expect(con.rows.map((r) => r.conname)).toContain(name);
    }
    const rls = await db.query<{ relrowsecurity: boolean }>("SELECT relrowsecurity FROM pg_class WHERE oid = 'public.raw_source_snapshots'::regclass");
    expect(rls.rows[0].relrowsecurity).toBe(true);
    const trg = await db.query("SELECT 1 FROM pg_trigger WHERE tgname = 'raw_source_snapshots_no_update'");
    expect(trg.rows).toHaveLength(1);
  });

  it("2. first insert stores the exact bytes, hash, size, mapping version and a bounded expiry", async () => {
    const db = await setup();
    const body = enc('{"jobs":[{"id":123,"title":"Engineer"}]}');
    const r = await write(db, body, { ingestionRunId: "run-1" });
    expect(r).toMatchObject({ status: "written", sha256: sha(body), bytes: body.byteLength });
    const { rows } = await db.query<any>("SELECT *, EXTRACT(day FROM retention_expires_at - fetched_at)::int AS window_days FROM raw_source_snapshots");
    expect(Buffer.from(rows[0].payload).equals(Buffer.from(body))).toBe(true);
    expect(rows[0]).toMatchObject({ payload_sha256: sha(body), payload_bytes: body.byteLength, mapping_version: "ts:abcdef123456", ingestion_run_id: "run-1", external_job_id: "123", content_type: "application/json; charset=utf-8" });
    expect(rows[0].window_days).toBe(30); // proposed default
  });

  it("3. identical payload is idempotent (same snapshot id, one row)", async () => {
    await assertIdempotent(await setup());
  });

  it("4. changed payload is a new version; the old version is untouched", async () => {
    const db = await setup();
    const v1 = enc('{"jobs":[1]}');
    const a = await write(db, v1);
    const b = await write(db, enc('{"jobs":[1,2]}'));
    expect(a.status).toBe("written");
    expect(b.status).toBe("written");
    expect(await count(db)).toBe(2);
    const old = await db.query<any>("SELECT payload FROM raw_source_snapshots WHERE payload_sha256 = $1", [sha(v1)]);
    expect(Buffer.from(old.rows[0].payload).equals(Buffer.from(v1))).toBe(true);
  });

  it("5. rows cannot be updated, even by the owner", async () => {
    await assertImmutable(await setup());
  });

  it("6. oversized payload is skipped by the writer and refused by the database, never truncated", async () => {
    const db = await setup();
    const client = rpcClient(db);
    const big = new Uint8Array(RAW_SNAPSHOT_HARD_MAX_BYTES + 1).fill(65);
    const r = await writeRawSourceSnapshot(client, { ...base, fetchedAt: new Date(), body: big }, ON);
    expect(r).toMatchObject({ status: "skipped", reason: "oversized", bytes: RAW_SNAPSHOT_HARD_MAX_BYTES + 1 });
    expect(client.calls).toBe(0);
    const capped = await writeRawSourceSnapshot(client, { ...base, fetchedAt: new Date(), body: enc("12345678901") }, { ...ON, maxBytes: 10 });
    expect(capped).toMatchObject({ status: "skipped", reason: "oversized" });
    await expect(direct(db, big)).rejects.toThrow(/1\.\.1048576 bytes/);
    expect(await count(db)).toBe(0);
    expect(rawSnapshotConfig({ RAW_SOURCE_SNAPSHOT_MAX_BYTES: "99999999" }).maxBytes).toBe(RAW_SNAPSHOT_HARD_MAX_BYTES);
  });

  it("7. no headers, cookies or auth material: no such columns, URL secrets stripped, database refuses them", async () => {
    const db = await setup();
    const cols = await db.query<{ column_name: string }>("SELECT column_name FROM information_schema.columns WHERE table_name = 'raw_source_snapshots'");
    expect(cols.rows.some((c) => /header|cookie|auth|token|credential/i.test(c.column_name))).toBe(false);
    const r = await write(db, enc("{}"), {
      sourceUrl: "https://user:pw@api.adzuna.com/v1/api/jobs/in/search/1?app_id=ID&app_key=KEY&what=dev&access_token=T#x",
      contentType: "application/json, text/plain; cookie=evil",
    });
    expect(r.status).toBe("written");
    const { rows } = await db.query<any>("SELECT source_url, content_type FROM raw_source_snapshots");
    expect(rows[0].source_url).toBe("https://api.adzuna.com/v1/api/jobs/in/search/1?what=dev");
    expect(rows[0].content_type).toBe("application/json");
    const stored = JSON.stringify(rows);
    for (const leak of ["user", "pw", "ID", "KEY", "access_token", "cookie"]) expect(stored).not.toContain(leak);
    await expect(direct(db, enc("a"), { url: "https://x.example/jobs?token=abc" })).rejects.toThrow(/raw_source_snapshots_url_safe/);
    await expect(direct(db, enc("b"), { url: "https://u:p@x.example/jobs" })).rejects.toThrow(/raw_source_snapshots_url_safe/);
    // app_id is stripped by both writers, so the database floor must refuse it too
    const appIdUrls = ["https://x.example/jobs?app_id=ID", "https://x.example/jobs?what=dev&APP_ID=ID", "https://x.example/jobs?my_app_id_v2=ID"];
    for (let i = 0; i < appIdUrls.length; i++) {
      const u = appIdUrls[i];
      await expect(direct(db, enc(`app${i}`), { url: u })).rejects.toThrow(/raw_source_snapshots_url_safe/);
    }
    await expect(direct(db, enc("ok"), { url: "https://x.example/jobs?what=dev&appid_not_a_match=1" })).resolves.toBeDefined();
  });

  it("8. flag on but migration missing is a structured skip; write errors never stop ingestion", async () => {
    const db = await setup(null);
    expect(await write(db, enc("{}"))).toMatchObject({ status: "skipped", reason: "table_missing" });
    expect(await writeRawSourceSnapshot(rpcClient(db), { ...base, fetchedAt: new Date(), body: enc("{}") }, rawSnapshotConfig({}))).toEqual({ status: "skipped", reason: "disabled" });

    const throwing: SnapshotRpcClient = { rpc: () => { throw new Error("socket hang up"); } };
    const totals = emptySnapshotTotals();
    const res = await writeCapturedSnapshots(throwing, "greenhouse:acme", { captured: [{ url: base.sourceUrl, contentType: "application/json", fetchedAt: new Date(), body: enc("{}") }], dropped: 2 }, ON, totals, null);
    expect(res[0]).toMatchObject({ status: "failed", reason: "write_error" });
    expect(totals).toEqual({ written: 0, duplicate: 0, skipped: 2, failed: 1 });
  });

  it("8b. politeFetchJson returns the same data with or without capture, and captures only inside a capture scope", async () => {
    const json = '{"jobs":[{"id":7,"title":"Café"}]}';
    vi.stubGlobal("fetch", vi.fn(async () => new Response(json, { status: 200, headers: { "content-type": "application/json", "set-cookie": "sid=secret" } })));
    const opts = { skipRobotsCheck: true, rateLimitMs: 1, retries: 0 };
    const plain = await politeFetchJson<any>("https://boards.example/plain", opts);
    const cap = await runWithRawCapture(() => politeFetchJson<any>("https://boards.example/captured?api_key=K", opts));
    expect(cap.result).toEqual(plain);
    expect(cap.captured).toHaveLength(1);
    expect(new TextDecoder().decode(cap.captured[0].body)).toBe(json);
    expect(Object.keys(cap.captured[0]).sort()).toEqual(["body", "contentType", "fetchedAt", "url"]);
    expect(JSON.stringify(cap.captured[0])).not.toContain("sid=secret");
  });

  it("9. retention dry run reports matches and deletes nothing (NULL also means dry run)", async () => {
    const db = await setup();
    await direct(db, enc("old"), { fetchedAgoDays: 40, job: "a" });
    await direct(db, enc("fresh"), { fetchedAgoDays: 1, job: "b" });
    for (const call of ["purge_raw_source_snapshots()", "purge_raw_source_snapshots(dry_run => true)", "purge_raw_source_snapshots(dry_run => NULL)"]) {
      const { rows } = await db.query<any>(`SELECT * FROM ${call}`);
      expect([Number(rows[0].rows_matched), Number(rows[0].rows_deleted)]).toEqual([1, 0]);
    }
    expect(await count(db)).toBe(2);
    await expect(db.query("SELECT * FROM purge_raw_source_snapshots(false, 0)")).rejects.toThrow(/batch_size/);
  });

  it("10. retention live mode deletes only expired snapshot rows, bounded by batch_size", async () => {
    const db = await setup();
    await assertRetentionDeletesOnlyExpired(db);
    await direct(db, enc("old-3"), { fetchedAgoDays: 50, job: "d" });
    await direct(db, enc("old-4"), { fetchedAgoDays: 50, job: "e" });
    const { rows } = await db.query<any>("SELECT * FROM purge_raw_source_snapshots(false, 1)");
    expect([Number(rows[0].rows_matched), Number(rows[0].rows_deleted)]).toEqual([2, 1]);
  });

  it("10b. retention cron step is off without the flag, fail-open when not applied, dry run passed through", async () => {
    const rpc = vi.fn(async () => ({ data: [{ cutoff: "t", rows_matched: 1, rows_deleted: 0 }], error: null }));
    const insert = vi.fn(async () => ({}));
    const client = { rpc, from: () => ({ insert }) };
    expect(await purgeRawSourceSnapshots(client, true, {})).toBe("disabled");
    expect(rpc).not.toHaveBeenCalled();
    expect(await purgeRawSourceSnapshots(client, true, { RAW_SOURCE_SNAPSHOTS_ENABLED: "true" })).toBe("ok");
    expect(rpc).toHaveBeenCalledWith("purge_raw_source_snapshots", { dry_run: true, batch_size: 1000 });
    expect(insert).toHaveBeenCalledWith(expect.objectContaining({ job_type: "raw_snapshot_purge", status: "success" }));
    const missing = { rpc: async () => ({ data: null, error: { message: "Could not find the function public.purge_raw_source_snapshots" } }), from: () => ({ insert }) };
    expect(await purgeRawSourceSnapshots(missing, false, { RAW_SOURCE_SNAPSHOTS_ENABLED: "true" })).toBe("not_applied");
  });

  it("11. anon and authenticated have no access; service_role can read and write only through the function", async () => {
    const db = await setup();
    await write(db, enc("{}"));
    for (const role of ["anon", "authenticated"]) {
      await db.exec(`SET ROLE ${role}`);
      await expect(db.query("SELECT * FROM raw_source_snapshots")).rejects.toThrow(/permission denied/);
      await expect(direct(db, enc("x"))).rejects.toThrow(/permission denied/);
      await expect(db.query("SELECT * FROM purge_raw_source_snapshots(false)")).rejects.toThrow(/permission denied/);
      await db.exec("RESET ROLE");
    }
    await db.exec("SET ROLE service_role");
    expect((await db.query("SELECT id FROM raw_source_snapshots")).rows).toHaveLength(1);
    await expect(db.query("DELETE FROM raw_source_snapshots")).rejects.toThrow(/permission denied/);
    await expect(db.query("INSERT INTO raw_source_snapshots (source_key) VALUES ('x')")).rejects.toThrow(/permission denied/);
    expect((await direct(db, enc("via function"))).rows).toHaveLength(1);
    await db.exec("RESET ROLE");
  });
});

// Negative controls: the same assertions against the migration with one guard removed must fail.
describe("negative controls", () => {
  const mutate = (from: string, to: string) => {
    expect(MIGRATION).toContain(from);
    return MIGRATION.split(from).join(to);
  };

  it("without app_id in the URL CHECK, the database accepts an app_id URL (control for the app_id test)", async () => {
    const db = await setup(mutate("credential|app_id)[^=&]*='", "credential)[^=&]*='"));
    await expect(direct(db, enc("x"), { url: "https://x.example/jobs?app_id=ID" })).resolves.toBeDefined();
  });

  it("URL secret-parameter names agree across the TS writer, the Python writer and the SQL CHECK", () => {
    const root = path.resolve(__dirname, "../../../..");
    const names = (src: string, re: RegExp) => (re.exec(src)?.[1] ?? "").split("|").sort();
    const ts = names(fs.readFileSync(path.join(root, "src/lib/ingestion/rawSourceSnapshot.ts"), "utf8"), /SECRET_PARAM = \/([^/]+)\//);
    const py = names(fs.readFileSync(path.join(root, "scripts/scraper/raw_snapshots.py"), "utf8"), /_SECRET_PARAM = re\.compile\(r"([^"]+)"/);
    const sql = names(MIGRATION, /\[\?&\]\[\^=&\]\*\(([^)]+)\)\[\^=&\]\*=/);
    expect(ts.length).toBeGreaterThan(5);
    expect(py).toEqual(ts);
    expect(sql).toEqual(ts);
  });

  it("without the immutability trigger, the immutability assertion fails", async () => {
    const db = await setup(mutate(
      "CREATE TRIGGER raw_source_snapshots_no_update\n  BEFORE UPDATE ON public.raw_source_snapshots\n  FOR EACH ROW EXECUTE FUNCTION public.raw_source_snapshots_immutable();",
      ""
    ));
    await expect(assertImmutable(db)).rejects.toThrow();
  });

  it("without the idempotency key, the idempotency assertion fails", async () => {
    const noKey = mutate("CREATE UNIQUE INDEX IF NOT EXISTS raw_source_snapshots_identity", "CREATE INDEX IF NOT EXISTS raw_source_snapshots_identity")
      .split("ON CONFLICT (source_key, (coalesce(external_job_id, '')), payload_sha256) DO NOTHING").join("");
    await expect(assertIdempotent(await setup(noKey))).rejects.toThrow();
  });

  it("without the expiry filter on delete, the retention assertion fails", async () => {
    const db = await setup(mutate("      WHERE retention_expires_at <= v_now\n      ORDER BY retention_expires_at", "      ORDER BY retention_expires_at"));
    await expect(assertRetentionDeletesOnlyExpired(db)).rejects.toThrow();
  });
});
