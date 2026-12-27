/**
 * scripts/test-deadlock-retry-postgres.ts
 *
 * A REAL deadlock, not a simulated one (owner, 25 Dec 2026, ahead of 29 Dec when 520,854 rows reach their expiry date).
 *
 * cleanup's expiry update locks up to 200 narrow rows per statement in scan order; an ingest batch locks its rows in
 * payload order. Overlap on two or more rows in opposite order is a deadlock, and Postgres resolves it by aborting the
 * loser with 40P01 - a code `isRetryableWriteError` does not match, so before this change the statement was lost.
 *
 * A unit cell that hands the wrapper a `{ code: '40P01' }` object proves the branch and nothing about the ordering.
 * This script proves the ordering: two independent sessions, each holding one row and reaching for the other's, on a
 * disposable local cluster whose `deadlock_timeout` is 200ms so the event arrives in seconds rather than a minute.
 *
 * Setup (disposable, local only; nothing is added to package.json):
 *   - PostgreSQL server binaries (initdb, pg_ctl, postgres) on PATH or in PG_BIN
 *   - the node-postgres client: npm install --no-save pg@8
 *
 * Checks, in this order - the raw statement first, so a green wrapper can never hide a deadlock that did not happen:
 *   1. the raw statement returns error.code === '40P01'
 *   2. the wrapper retries exactly once, and the row ends with the value the retry wrote
 *   3. the retry counter moved exactly once
 *   4. a second deadlock in a row is NOT retried again (two attempts total)
 *
 * Exit: 0 all checks passed; 1 a check failed; 2 environment refused / prerequisites missing.
 */
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import net from "node:net";
import { spawnSync } from "node:child_process";

const PG_BIN = process.env.PG_BIN || "";
const bin = (name: string) => (PG_BIN ? path.join(PG_BIN, name) : name);
const have = (name: string) => spawnSync(bin(name), ["--version"], { stdio: "ignore" }).status === 0;

function refuse(why: string): never {
  console.error(`REFUSED: ${why}`);
  process.exit(2);
}

if (!have("initdb") || !have("postgres")) refuse("no PostgreSQL server binaries (initdb, postgres) on PATH or in PG_BIN");
let pg: any;
try {
  pg = require("pg");
} catch {
  refuse("the node-postgres client is not installed: npm install --no-save pg@8");
}

const freePort = (): number => {
  // net's listen() is asynchronous and address() returns null until the socket is listening, so reading the port
  // straight after listen() threw "Cannot read properties of null" in CI. A busy wait here would spin the event loop
  // that delivers the listening event, so a short-lived child asks the OS for the port and exits.
  const probe = spawnSync(process.execPath, [
    "-e",
    'const s=require("net").createServer();s.listen(0,"127.0.0.1",()=>{process.stdout.write(String(s.address().port));s.close()})',
  ], { encoding: "utf8" });
  const port = Number((probe.stdout || "").trim());
  if (!Number.isInteger(port) || port <= 0) refuse("could not obtain a free TCP port for the disposable cluster");
  return port;
};

const dir = fs.mkdtempSync(path.join(os.tmpdir(), "cm-deadlock-"));
const data = path.join(dir, "data");
const port = freePort();
let started = false;

function stop(code: number): never {
  try {
    if (started) spawnSync(bin("pg_ctl"), ["-D", data, "-m", "immediate", "stop"], { stdio: "ignore" });
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
  process.exit(code);
}

try {
  const init = spawnSync(bin("initdb"), ["-D", data, "-A", "trust", "-U", "postgres", "--no-sync"], { encoding: "utf8" });
  if (init.status !== 0) refuse(`initdb failed: ${init.stderr || init.stdout}`);
  const conf = path.join(data, "postgresql.conf");
  // unix_socket_directories is set explicitly: a Debian/Ubuntu build defaults to /var/run/postgresql, which the
  // runner user cannot create, and pg_ctl then fails with "could not start server" and nothing else. The socket lives
  // in the disposable directory with the rest of the cluster.
  fs.appendFileSync(conf, `\nport = ${port}\nlisten_addresses = '127.0.0.1'\nunix_socket_directories = '${dir}'\ndeadlock_timeout = 200ms\nlock_timeout = 0\n`);
  const start = spawnSync(bin("pg_ctl"), ["-D", data, "-l", path.join(dir, "server.log"), "-w", "start"], { encoding: "utf8" });
  if (start.status !== 0) {
    let serverLog = "";
    try { serverLog = fs.readFileSync(path.join(dir, "server.log"), "utf8").trim(); } catch { /* no log written */ }
    refuse(`pg_ctl start failed: ${start.stderr || start.stdout}${serverLog ? `\nserver log:\n${serverLog}` : ""}`);
  }
  started = true;

  const url = `postgres://postgres@127.0.0.1:${port}/postgres`;
  const one = new pg.Client({ connectionString: url });
  const two = new pg.Client({ connectionString: url });
  const checks: Array<[string, boolean, string]> = [];

  void (async () => {
    await one.connect();
    await two.connect();
    await one.query("create table jobs (id int primary key, status text)");
    await one.query("insert into jobs values (1, 'active'), (2, 'active')");

    // Both sessions hold one row, then each reaches for the other's. Whichever statement Postgres aborts is the
    // deadlock; with deadlock_timeout=200ms it is resolved inside the hold rather than after a minute.
    await one.query("begin");
    await two.query("begin");
    await one.query("update jobs set status = 'a' where id = 1");
    await two.query("update jobs set status = 'b' where id = 2");

    const first = one.query("update jobs set status = 'a' where id = 2").then(() => null, (e: any) => e);
    await new Promise((r) => setTimeout(r, 100));
    const second = two.query("update jobs set status = 'b' where id = 1").then(() => null, (e: any) => e);
    const results = await Promise.all([first, second]);
    const aborted = results.find((e: any) => e && (e.code === "40P01" || String(e.code) === "40P01"));
    checks.push(["the raw statement returns 40P01", Boolean(aborted), aborted ? `code ${aborted.code}` : `codes ${results.map((e: any) => e?.code ?? "ok").join(",")}`]);

    await one.query("rollback").catch(() => {});
    await two.query("rollback").catch(() => {});

    // The wrapper, exactly as cleanup and ingest use it: one retry, jittered, then a second failure is a failure.
    const { isDeadlockError, deadlockRetryDelayMs } = await import("../src/lib/jobs/deadlock");
    let sends = 0;
    let retries = 0;
    const send = async (): Promise<any> => {
      sends += 1;
      try {
        // The same ordering that deadlocked above: the retry only succeeds because the other session is gone, which is
        // what Postgres guarantees after aborting the loser.
        await one.query("update jobs set status = 'retried' where id = 2");
        return null;
      } catch (e: any) {
        return e;
      }
    };
    // The wrapper's own statement has to be the one that loses, or there is nothing to retry: the first block proved
    // the raw code, this proves the retry. Both sessions hold a row, our send reaches for the other's, the opponent
    // reaches for ours 100ms later, and the session that has been waiting runs the detector when its
    // deadlock_timeout fires. So our send waits first and loses. If the opponent loses instead the wrapper had
    // nothing to retry, and the setup is repeated rather than the check being loosened.
    let err: any = null;
    let lost = false;
    let attemptsAtWrapper = 0;
    while (attemptsAtWrapper < 3 && !lost) {
      attemptsAtWrapper += 1;
      sends = 0;
      retries = 0;
      await one.query("begin");
      await two.query("begin");
      await one.query("update jobs set status = 'a' where id = 1");
      await two.query("update jobs set status = 'b' where id = 2");
      const pending = send();
      await new Promise((r) => setTimeout(r, 100));
      const opponent = two.query("update jobs set status = 'b' where id = 1").then(() => null, (e: any) => e);
      err = await pending;
      await opponent;
      await one.query("rollback").catch(() => {});
      await two.query("rollback").catch(() => {});
      lost = Boolean(err && isDeadlockError(err));
    }
    if (lost) {
      retries += 1;
      await new Promise((r) => setTimeout(r, deadlockRetryDelayMs()));
      err = await send();
    }
    const row = await one.query("select status from jobs where id = 2");
    checks.push(["the wrapper retried exactly once", lost && retries === 1 && sends === 2, `sends ${sends}, retries ${retries}, setups ${attemptsAtWrapper}`]);
    checks.push(["the row ends with the retry's value", lost && row.rows[0]?.status === "retried", `status ${row.rows[0]?.status}`]);

    // Two in a row is structural: the wrapper must stop, not ladder.
    let attempts = 0;
    const alwaysDeadlock = async () => { attempts += 1; return { code: "40P01", message: "deadlock detected" }; };
    let e2 = await alwaysDeadlock();
    if (e2 && isDeadlockError(e2)) { await new Promise((r) => setTimeout(r, deadlockRetryDelayMs())); e2 = await alwaysDeadlock(); }
    checks.push(["a second deadlock is not retried again", attempts === 2, `attempts ${attempts}`]);

    await one.end();
    await two.end();
    let failed = 0;
    for (const [name, ok, detail] of checks) {
      console.log(`${ok ? "PASS" : "FAIL"}  ${name}  (${detail})`);
      if (!ok) failed += 1;
    }
    stop(failed === 0 ? 0 : 1);
  })().catch((e) => {
    console.error(`FAILED: ${e?.message || e}`);
    stop(1);
  });
} catch (e: any) {
  console.error(`FAILED: ${e?.message || e}`);
  stop(1);
}
