import { afterEach, describe, expect, it, vi } from "vitest";
import { createClient } from "@supabase/supabase-js";
import {
  HIDDEN_PROBE_TTL_MS,
  __setHiddenFilterForTests,
  applyHiddenFilter,
  excludeHidden,
  hiddenFilterEnabled,
  probeHiddenColumn,
  resetHiddenColumnProbe,
} from "../visibility";

const missingColumn = Object.assign(new Error("column jobs.hidden does not exist"), { code: "42703" });

function fakeAdmin(opts: { probeError?: any } = {}) {
  const state = { probeCalls: 0 };
  return {
    state,
    admin: {
      from() {
        return {
          select() {
            return {
              limit: async () => {
                state.probeCalls += 1;
                return { error: opts.probeError ?? null };
              },
            };
          },
        };
      },
    },
  };
}

/** A query builder stand-in that records every filter it is given, the way PostgREST builders chain. */
function recordingQuery() {
  const calls: Array<[string, unknown]> = [];
  const query = {
    calls,
    eq(column: string, value: unknown) {
      calls.push([column, value]);
      return query;
    },
  };
  return query;
}

/** The real builder the routes use, so the comparison is against the client's own URL, not a mock of it. */
function realQuery() {
  const client = createClient("https://project.supabase.co", "anon-key");
  return client.from("jobs").select("id, title").or("source_type.neq.hidden_source").eq("is_active", true).eq("status", "active");
}

const queryString = (q: any): string => {
  try {
    return String(q?.url?.search ?? "");
  } catch {
    return "";
  }
};

afterEach(() => {
  __setHiddenFilterForTests(null);
  resetHiddenColumnProbe();
  vi.useRealTimers();
});

describe("probeHiddenColumn", () => {
  it("is enabled when the column exists", async () => {
    const { admin } = fakeAdmin();
    const probe = await probeHiddenColumn(admin);
    expect(probe.exists).toBe(true);
    expect(probe.reason).toBeNull();
    // "probe" makes hiddenFilterEnabled run this probe instead of the test-only short-circuit, which is the same path
    // production takes.
    __setHiddenFilterForTests("probe");
    expect(await hiddenFilterEnabled(admin)).toBe(true);
    __setHiddenFilterForTests(null);
  });

  it("answers unavailable when the column is missing, and names the migration", async () => {
    const { admin } = fakeAdmin({ probeError: missingColumn });
    const probe = await probeHiddenColumn(admin);
    expect(probe.exists).toBe(false);
    expect(probe.reason).toMatch(/migration has not been applied/);
    expect(await hiddenFilterEnabled(admin)).toBe(false);
  });

  it("answers unavailable on ANY other error, not only a missing column", async () => {
    const { admin } = fakeAdmin({ probeError: new Error("connection reset by peer") });
    const probe = await probeHiddenColumn(admin);
    expect(probe.exists).toBe(false);
    expect(probe.reason).toMatch(/connection reset by peer/);
    expect(await hiddenFilterEnabled(admin)).toBe(false);
  });

  it("fails closed when the probe itself throws", async () => {
    const throwing = {
      from() {
        throw new Error("client is not configured");
      },
    };
    const probe = await probeHiddenColumn(throwing);
    expect(probe.exists).toBe(false);
    expect(probe.reason).toMatch(/not configured/);
  });

  it("caches for the TTL and re-probes after it", async () => {
    const { admin, state } = fakeAdmin();
    const now = 1_000_000;
    await probeHiddenColumn(admin, { now });
    await probeHiddenColumn(admin, { now: now + HIDDEN_PROBE_TTL_MS - 1 });
    expect(state.probeCalls).toBe(1);
    await probeHiddenColumn(admin, { now: now + HIDDEN_PROBE_TTL_MS + 1 });
    expect(state.probeCalls).toBe(2);
  });
});

describe("excludeHidden", () => {
  it("returns the SAME query object, untouched, while the column is missing", async () => {
    const { admin } = fakeAdmin({ probeError: missingColumn });
    const query = recordingQuery();
    const out = await excludeHidden(admin, query);
    // Identity, not equivalence: the query the route built is the query that runs.
    expect(out).toBe(query);
    expect(query.calls).toEqual([]);
  });

  it("builds the byte-identical PostgREST query with the column missing as without the helper", async () => {
    const { admin } = fakeAdmin({ probeError: missingColumn });
    const enabled = await hiddenFilterEnabled(admin);
    // applyHiddenFilter is what excludeHidden calls once the probe has answered; using it directly keeps the real
    // builder from being awaited, which would run the query instead of comparing it.
    const plain = realQuery();
    const after = applyHiddenFilter(realQuery(), enabled);
    expect(enabled).toBe(false);
    expect(queryString(after)).toBe(queryString(plain));
    expect(queryString(after)).not.toContain("hidden=eq.false");
  });

  it("adds exactly one hidden=false filter once the column exists", async () => {
    __setHiddenFilterForTests("probe");
    const { admin } = fakeAdmin();
    const query = recordingQuery();
    const out = await excludeHidden(admin, query);
    expect(out).toBe(query);
    expect(query.calls).toEqual([["hidden", false]]);
  });

  it("appends hidden=false to the real builder's URL and changes nothing else", async () => {
    __setHiddenFilterForTests("probe");
    const { admin } = fakeAdmin();
    const enabled = await hiddenFilterEnabled(admin);
    const before = queryString(realQuery());
    const after = queryString(applyHiddenFilter(realQuery(), enabled));
    expect(enabled).toBe(true);
    expect(after).toContain("hidden=eq.false");
    expect(after.replace(/&?hidden=eq\.false/, "")).toBe(before);
  });
});
