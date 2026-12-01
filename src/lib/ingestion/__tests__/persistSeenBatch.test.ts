import { describe, expect, it, vi } from "vitest";
import { accountingInvariantHolds, persistSeenBatches, type SeenInput, type SeenRpcClient } from "../persistSeenBatch";

const ids = (n: number, start = 0) => Array.from({ length: n }, (_, i) => `job-${start + i}`);
const base = (o: Partial<SeenInput> = {}): SeenInput => ({ fetchId: "f1", fetchComplete: true, at: "2026-12-01T00:00:00Z", jobIds: ids(3), unattributed: 0, cap: 1000, ...o });
const okClient = (): SeenRpcClient & { calls: number } => {
  const c = { calls: 0, rpc: async (_n: string, a: { p: { jobIds: string[] } }) => { c.calls++; return { data: { requested: a.p.jobIds.length, input_duplicates: 0, inserted: a.p.jobIds.length, duplicate: 0, rejected: 0 } }; } };
  return c;
};

describe("row 35 recurring seen batches", () => {
  it("complete fetch, everything written: seen set complete, invariant holds", async () => {
    const c = okClient();
    const a = await persistSeenBatches(c, base());
    expect(a).toMatchObject({ inserted: 3, failed: 0, skippedCap: 0, seenSetComplete: true, fetchComplete: true });
    expect(accountingInvariantHolds(a)).toBe(true);
  });
  it("no evidence id or incomplete fetch: no RPC call and nothing counted as written", async () => {
    const c = okClient();
    for (const o of [{ fetchId: null }, { fetchComplete: false }]) {
      const a = await persistSeenBatches(c, base(o));
      expect(a.skippedNoEvidence).toBe(3);
      expect(a.inserted).toBe(0);
      expect(a.seenSetComplete).toBe(false);
      expect(accountingInvariantHolds(a)).toBe(true);
    }
    expect(c.calls).toBe(0);
  });
  it("cap: the overflow is counted, the set is labeled incomplete, fetch truth is untouched", async () => {
    const c = okClient();
    const a = await persistSeenBatches(c, base({ jobIds: ids(10), cap: 4 }));
    expect(a).toMatchObject({ inserted: 4, skippedCap: 6, seenSetComplete: false, fetchComplete: true });
    expect(accountingInvariantHolds(a)).toBe(true);
  });
  it("splits into batches of at most 500 (and clamps a larger batchSize)", async () => {
    const c = okClient();
    const a = await persistSeenBatches(c, base({ jobIds: ids(1201), batchSize: 9999, cap: 5000 }));
    expect(c.calls).toBe(3);
    expect(a.inserted).toBe(1201);
  });
  it("a failed batch is counted failed (no throw), others still written", async () => {
    let n = 0;
    const c: SeenRpcClient = { rpc: async (_x, a) => { n++; return n === 2 ? { error: { message: "boom" } } : { data: { requested: a.p.jobIds.length, input_duplicates: 0, inserted: a.p.jobIds.length, duplicate: 0, rejected: 0 } }; } };
    const a = await persistSeenBatches(c, base({ jobIds: ids(30), batchSize: 10 }));
    expect(a).toMatchObject({ inserted: 20, failed: 10, seenSetComplete: false });
    expect(accountingInvariantHolds(a)).toBe(true);
  });
  it("a thrown RPC is counted failed too", async () => {
    const c: SeenRpcClient = { rpc: async () => { throw new Error("net"); } };
    const a = await persistSeenBatches(c, base());
    expect(a.failed).toBe(3);
    expect(a.seenSetComplete).toBe(false);
  });
  it("a retry after a failure is safe: second attempt reports duplicates, not double inserts", async () => {
    let n = 0;
    const c: SeenRpcClient = { rpc: async (_x, a) => { n++; return n === 1 ? { error: { message: "timeout after commit" } } : { data: { requested: a.p.jobIds.length, input_duplicates: 0, inserted: 0, duplicate: a.p.jobIds.length, rejected: 0 } }; } };
    const a = await persistSeenBatches(c, base({ maxRetries: 1 }));
    expect(a).toMatchObject({ inserted: 0, duplicate: 3, failed: 0, seenSetComplete: true });
  });
  it("no retries by default", async () => {
    const rpc = vi.fn(async () => ({ error: { message: "x" } }));
    await persistSeenBatches({ rpc }, base());
    expect(rpc).toHaveBeenCalledTimes(1);
  });
  it("rejected ids, unattributed jobs and input duplicates are all explicit and block seenSetComplete", async () => {
    const c: SeenRpcClient = { rpc: async (_x, a) => ({ data: { requested: a.p.jobIds.length, input_duplicates: 0, inserted: a.p.jobIds.length - 1, duplicate: 0, rejected: 1 } }) };
    const r = await persistSeenBatches(c, base());
    expect(r).toMatchObject({ inserted: 2, rejected: 1, seenSetComplete: false });
    const u = await persistSeenBatches(okClient(), base({ unattributed: 2 }));
    expect(u).toMatchObject({ unattributed: 2, seenSetComplete: false });
    const d = await persistSeenBatches(okClient(), base({ jobIds: ["a", "a", "b"] }));
    expect(d).toMatchObject({ requested: 3, inputDuplicates: 1, inserted: 2, seenSetComplete: true });
    expect(accountingInvariantHolds(d)).toBe(true);
  });
  it("an RPC whose counts do not reconcile with the batch is treated as failed", async () => {
    const c: SeenRpcClient = { rpc: async () => ({ data: { requested: 3, input_duplicates: 0, inserted: 1, duplicate: 0, rejected: 0 } }) };
    const a = await persistSeenBatches(c, base());
    expect(a).toMatchObject({ inserted: 0, failed: 3, seenSetComplete: false });
  });
  it("an RPC that reports input duplicates for an already-deduped batch is treated as failed", async () => {
    const c: SeenRpcClient = { rpc: async () => ({ data: { requested: 3, input_duplicates: 1, inserted: 2, duplicate: 0, rejected: 1 } }) };
    const a = await persistSeenBatches(c, base());
    expect(a).toMatchObject({ inserted: 0, failed: 3, seenSetComplete: false });
  });
});
