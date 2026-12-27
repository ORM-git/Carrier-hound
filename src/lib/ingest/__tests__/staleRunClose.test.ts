import { describe, expect, it } from "vitest";
import { closeStaleRunRows, STALE_RUN_CLOSE_HOURS } from "../../../../scripts/ingest";

/**
 * A run writes its start row and its final record. A process killed between them leaves a row that reads as an
 * in-flight run for ever - one on 20 Dec sat open for eight hours after its job had ended - and every later read of
 * "is something running" sees it. These pin the close, and the bounds that keep it from touching a live run.
 */

type Call = { table: string; patch: any; eq: Array<[string, unknown]>; lt: Array<[string, unknown]> };

function fakeClient(result: { data?: any; error?: any } = { data: [{ id: "a" }, { id: "b" }] }) {
  const calls: Call[] = [];
  const client: any = {
    from(table: string) {
      const call: Call = { table, patch: null, eq: [], lt: [] };
      calls.push(call);
      const chain: any = {
        update: (patch: any) => {
          call.patch = patch;
          return chain;
        },
        eq: (col: string, val: unknown) => {
          call.eq.push([col, val]);
          return chain;
        },
        lt: (col: string, val: unknown) => {
          call.lt.push([col, val]);
          return chain;
        },
        select: async () => ({ data: result.data ?? null, error: result.error ?? null }),
      };
      return chain;
    },
  };
  return { client, calls };
}

describe("closeStaleRunRows", () => {
  const now = new Date("2026-12-21T10:00:00.000Z");

  it("closes rows still saying running, and only those older than the bound", async () => {
    const { client, calls } = fakeClient();
    const closed = await closeStaleRunRows(client, now, { tableKnown: true });

    expect(closed).toBe(2);
    expect(calls).toHaveLength(1);
    expect(calls[0].table).toBe("ingest_runs");
    expect(calls[0].eq).toEqual([["status", "running"]]);
    // The cutoff is the bound, not "now": a run inside the window is a live run and must not be touched.
    const cutoff = new Date(now.getTime() - STALE_RUN_CLOSE_HOURS * 3_600_000).toISOString();
    expect(calls[0].lt).toEqual([["started_at", cutoff]]);
  });

  it("writes why it closed, and when", async () => {
    const { client, calls } = fakeClient();
    await closeStaleRunRows(client, now, { tableKnown: true });
    expect(calls[0].patch.status).toBe("failed");
    expect(calls[0].patch.finished_at).toBe(now.toISOString());
    expect(String(calls[0].patch.error)).toContain("stale");
  });

  it("does nothing when the table is not known to exist", async () => {
    const { client, calls } = fakeClient();
    const closed = await closeStaleRunRows(client, now, { tableKnown: false });
    expect(closed).toBe(0);
    expect(calls).toHaveLength(0);
  });

  it("does not throw when the close itself fails", async () => {
    const { client } = fakeClient({ error: { message: "boom" } });
    const warn = console.warn;
    console.warn = () => {};
    try {
      await expect(closeStaleRunRows(client, now, { tableKnown: true })).resolves.toBe(0);
    } finally {
      console.warn = warn;
    }
  });

  it("bounds the close at three hours, inside the 100 minute deadline and the 120 minute job timeout", () => {
    expect(STALE_RUN_CLOSE_HOURS).toBe(3);
    expect(STALE_RUN_CLOSE_HOURS * 60).toBeGreaterThan(120);
  });
});
