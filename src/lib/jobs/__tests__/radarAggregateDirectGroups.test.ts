import { describe, expect, it, vi } from "vitest";

import { buildRadarPayload } from "@/lib/jobs/radarAggregate";
import {
  DIRECT_READ_SQL,
  DIRECT_READ_STATEMENT_TIMEOUT,
  directReadLine,
  parseDirectGroups,
  pickDirectDsn,
  readLocationGroupsDirect,
  redactDsn,
} from "@/lib/jobs/radarLocationGroupsDirect";

/**
 * The direct grouped read, and the builder taking its groups.
 *
 * Why it exists (27 Dec 2026): the grouped read answers over PostgREST, and PostgREST's `authenticator` role
 * carries `statement_timeout = 15s`. A grouped read that needs longer comes back as 57014 and the refresh falls
 * back to walking ~731k rows in pages, which is the 15 to 16 minute rebuild. The fix is a connection of the read's
 * own, not a longer leash on the role.
 *
 * The failures these cells guard: a direct read that quietly returns nothing useful and lets the build run on the
 * slow path, a count read from the wrong key (12 Dec, when `total_count` met `total` and every rebuild summed
 * zeros), and a connection string reaching the job log through a psql error.
 */

/** The client the builder needs for the gate read; `.rpc` is a spy so a cell can prove it was not called. */
function makeClient(rpc: () => Promise<any>) {
  const rpcSpy = vi.fn(rpc);
  class Query {
    maybeSingle() {
      return Promise.resolve({ data: { finished_at: "2026-12-27T04:53:25.738+00:00" }, error: null });
    }
    then(resolve: any) {
      return resolve({ data: { finished_at: "2026-12-27T04:53:25.738+00:00" }, error: null });
    }
    select() { return this; }
    in() { return this; }
    eq() { return this; }
    or() { return this; }
    gt() { return this; }
    order() { return this; }
    limit() { return this; }
  }
  return { client: { from: () => new Query(), rpc: rpcSpy }, rpcSpy };
}

describe("buildRadarPayload with supplied groups", () => {
  it("uses the supplied groups and never calls the RPC", async () => {
    const { client, rpcSpy } = makeClient(async () => {
      throw new Error("the RPC must not be called when the caller already has the groups");
    });

    const payload = await buildRadarPayload(client, {
      locationGroups: [
        { location: "San Francisco, CA", country_code: "US", remote_scope: "onsite", remote_eligibility: null, total: 7, verified: 5 },
        { location: "Bengaluru, India", country_code: "IN", remote_scope: "onsite", remote_eligibility: null, total: 3, verified: 0 },
      ],
    });

    expect(rpcSpy).not.toHaveBeenCalled();
    expect(payload.header.totalActive).toBe(10);
    expect(payload.header.totalVerified).toBe(5);
  });

  it("falls back to the RPC when the caller supplies nothing", async () => {
    const { client, rpcSpy } = makeClient(async () => ({
      data: [{ location: "San Francisco, CA", country_code: "US", remote_scope: "onsite", remote_eligibility: null, total_count: 4, verified_count: 1 }],
      error: null,
    }));

    const payload = await buildRadarPayload(client, { locationGroups: null });

    expect(rpcSpy).toHaveBeenCalledTimes(1);
    expect(payload.header.totalActive).toBe(4);
  });
});

describe("parseDirectGroups", () => {
  it("reads the RETURNS TABLE names psql actually returns", () => {
    const rows = parseDirectGroups(
      JSON.stringify([{ location: "San Francisco, CA", country_code: "US", remote_scope: "onsite", remote_eligibility: null, total: 7, verified: 5 }]),
    );
    expect(rows).toEqual([
      { location: "San Francisco, CA", country_code: "US", remote_scope: "onsite", remote_eligibility: null, total: 7, verified: 5 },
    ]);
  });

  it("reads the count names the applied function returns, so a rename cannot sum zeros again", () => {
    const rows = parseDirectGroups(JSON.stringify([{ location: "Remote", country_code: null, remote_scope: "remote", remote_eligibility: "unknown", total_count: 2, verified_count: 2 }]));
    expect(rows?.[0]).toMatchObject({ total: 2, verified: 2 });
  });

  it("returns null rather than a zero when a row carries no usable counts", () => {
    expect(parseDirectGroups(JSON.stringify([{ location: "Remote", total_count: null }]))).toBeNull();
    expect(parseDirectGroups(JSON.stringify([{ location: "Remote", total: "many" }]))).toBeNull();
  });

  it("returns null for output that is not a group array, and [] for an empty one", () => {
    expect(parseDirectGroups("psql: error: connection refused")).toBeNull();
    expect(parseDirectGroups(JSON.stringify({ total: 1 }))).toBeNull();
    expect(parseDirectGroups("[]")).toEqual([]);
    expect(parseDirectGroups("")).toEqual([]);
  });
});

describe("pickDirectDsn", () => {
  it("prefers SUPABASE_DB_URL, then DATABASE_URL, and ignores blanks", () => {
    expect(pickDirectDsn({ SUPABASE_DB_URL: "postgres://a", DATABASE_URL: "postgres://b" })).toEqual({ name: "SUPABASE_DB_URL", value: "postgres://a" });
    expect(pickDirectDsn({ SUPABASE_DB_URL: "   ", DATABASE_URL: "postgres://b" })).toEqual({ name: "DATABASE_URL", value: "postgres://b" });
    expect(pickDirectDsn({})).toBeNull();
  });
});

describe("redactDsn", () => {
  it("keeps a connection string out of anything that reaches a log", () => {
    const text = 'psql: error: connection to server at "db.example.supabase.co" failed: password=supersecret postgresql://postgres:supersecret@db.example.supabase.co:5432/postgres';
    const redacted = redactDsn(text);
    expect(redacted).not.toContain("supersecret");
    expect(redacted).toContain("<redacted>");
  });
});

describe("readLocationGroupsDirect", () => {
  const ENV = { SUPABASE_DB_URL: "postgresql://postgres:pw@db.example.supabase.co:5432/postgres" };

  it("does not run anything when no connection string is configured", async () => {
    const exec = vi.fn();
    const outcome = await readLocationGroupsDirect(exec as any, {});
    expect(exec).not.toHaveBeenCalled();
    expect(outcome).toEqual({ groups: null, reason: "no-db-url" });
    expect(directReadLine(outcome)).toBe("direct read unavailable (reason=no-db-url)");
  });

  it("runs one psql statement with a session-local timeout and the DSN as the dbname", async () => {
    const exec = vi.fn(async () => ({
      stdout: JSON.stringify([{ location: "Bengaluru, India", country_code: "IN", remote_scope: "onsite", remote_eligibility: null, total: 3, verified: 1 }]),
    }));
    const outcome = await readLocationGroupsDirect(exec as any, ENV);

    expect(exec).toHaveBeenCalledTimes(1);
    const [file, args] = exec.mock.calls[0] as any;
    expect(file).toBe("psql");
    expect(args).toContain(ENV.SUPABASE_DB_URL);
    expect(args).toContain(DIRECT_READ_SQL);
    expect(DIRECT_READ_SQL).toContain(`statement_timeout = '${DIRECT_READ_STATEMENT_TIMEOUT}'`);
    expect(outcome.reason).toBe("ok");
    expect(directReadLine(outcome)).toBe("direct read ok groups=1 dsn=SUPABASE_DB_URL");
  });

  it("reports psql missing rather than pretending the read happened", async () => {
    const exec = vi.fn(async () => {
      const err: any = new Error("spawn psql ENOENT");
      err.code = "ENOENT";
      throw err;
    });
    const outcome = await readLocationGroupsDirect(exec as any, ENV);
    expect(outcome).toMatchObject({ groups: null, reason: "psql-missing" });
  });

  it("reports a psql error with the connection string redacted", async () => {
    const exec = vi.fn(async () => {
      const err: any = new Error("Command failed");
      err.stderr = `psql: error: connection to "${ENV.SUPABASE_DB_URL}" failed: FATAL: password authentication failed\nsecond line`;
      throw err;
    });
    const outcome = await readLocationGroupsDirect(exec as any, ENV);
    expect(outcome.reason).toBe("psql-error");
    expect(directReadLine(outcome)).not.toContain("pw@");
    expect(directReadLine(outcome)).toContain("FATAL");
  });

  it("treats an empty group set as a fallback, not as a zero-row aggregate", async () => {
    const exec = vi.fn(async () => ({ stdout: "[]" }));
    const outcome = await readLocationGroupsDirect(exec as any, ENV);
    expect(outcome).toEqual({ groups: null, reason: "empty", dsnVar: "SUPABASE_DB_URL" });
  });
});
