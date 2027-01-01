import { afterEach, describe, expect, it, vi } from "vitest";

import { buildRadarPayload } from "@/lib/jobs/radarAggregate";

/**
 * `header.dataAsOf` and `header.computedAt` answer two different questions, and only one of them was on the wire.
 *
 * `dataAsOf` is the finish of the newest COMPLETED ingest: how fresh the data is. `computedAt` is when this
 * payload was built: whether the rebuild is alive. Without the second one, a stored row that is being rebuilt
 * every fifteen minutes looks exactly like a frozen one, because `dataAsOf` cannot move until an ingest
 * finishes. On 13 Dec that gap produced two false alarms in one night: the radar was declared broken while it
 * was rebuilding correctly and serving counts 44 jobs newer than its own stamp.
 */

const NOW = "2026-12-13T02:00:00.000Z";
const INGEST_FINISHED = "2026-12-12T23:42:13.686+00:00";

/** A fake PostgREST client: ingest_runs returns the one completed row, the grouping function is absent. */
function makeClient(finishedAt: string | null) {
  const run =
    finishedAt === null
      ? null
      : { started_at: "2026-12-12T22:00:00+00:00", finished_at: finishedAt, total_active: 1, total_verified: 1 };
  class Query {
    table: string;
    constructor(table: string) {
      this.table = table;
    }
    select() { return this; }
    in() { return this; }
    or() { return this; }
    eq() { return this; }
    order() { return this; }
    limit() { return this; }
    maybeSingle() { return this; }
    then(resolve: any) {
      const out = this.table === "ingest_runs" ? { data: run, error: null } : { data: [], error: null };
      return Promise.resolve(resolve(out));
    }
  }
  return { from: (table: string) => new Query(table), rpc: async () => ({ data: null, error: { message: "not deployed" } }) };
}

describe("radar payload computedAt", () => {
  afterEach(() => {
    vi.useRealTimers();
  });

  it("stamps the build time, which is not the ingest finish", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));

    const payload = await buildRadarPayload(makeClient(INGEST_FINISHED) as any, { allowPagedRead: true });

    // Two fields, two questions: the ingest stamp must stay the ingest's, and the build time must be this build's.
    expect(payload.header.dataAsOf).toBe(INGEST_FINISHED);
    expect(payload.header.computedAt).toBe(NOW);
  });

  it("stamps a build time and no data time when no ingest has completed", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW));

    const payload = await buildRadarPayload(makeClient(null) as any, { allowPagedRead: true });

    // The build time is still known and still reported. The data time is not known, so it says so: this test used
    // to assert `dataAsOf === NOW`, which is the wall clock standing in for evidence that did not exist.
    expect(payload.header.dataAsOf).toBeNull();
    expect(payload.header.computedAt).toBe(NOW);
  });
});
