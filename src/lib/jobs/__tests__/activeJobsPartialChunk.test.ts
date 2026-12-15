import { describe, expect, it, beforeEach, vi } from "vitest";

/**
 * A failed chunk of the active-corpus loader (owner, 15 Dec, via main).
 *
 * getAllActiveJobs reads the active pool in up to three 1,000-row chunks and caches the result for five minutes. It
 * was guarded against an EMPTY set but not a PARTIALLY failed one, so one failed chunk of three cached two thirds of
 * the corpus for the full TTL as though it were all of it.
 *
 * The failed chunk is distinguishable on this path - PostgREST answers { data: null, error } - so the fix is a guard,
 * not a new signal: retry the failed chunks once, and never write the cache when a chunk is still missing.
 */

const CHUNK = 1000;

const db = {
  total: 2500,
  reads: 0,
  countFails: false,
  /** chunk index -> how many more times it should fail (Infinity = always) */
  failing: new Map<number, number>(),
  rowsFor(chunk: number) {
    const n = Math.min(CHUNK, Math.max(0, this.total - chunk * CHUNK));
    return Array.from({ length: n }, (_, i) => ({
      id: `job-${chunk}-${i}`,
      title: `Role ${chunk}-${i}`,
      posted_at: "2026-12-10T00:00:00.000Z",
      created_at: "2026-12-10T00:00:00.000Z",
      is_active: true,
      status: "active",
    }));
  },
};

function builder(_table: string) {
  let head = false;
  let range: [number, number] | null = null;
  const self: any = {
    select: (_cols: string, opts?: any) => { if (opts?.head) head = true; return self; },
    or: () => self,
    eq: () => self,
    range: (from: number, to: number) => { range = [from, to]; return self; },
    then: (resolve: any, reject: any) => {
      if (head) {
        return Promise.resolve(db.countFails ? { count: null, error: { message: "injected count failure" } } : { count: db.total, error: null }).then(resolve, reject);
      }
      const chunk = Math.floor((range?.[0] ?? 0) / CHUNK);
      db.reads += 1;
      const remaining = db.failing.get(chunk) ?? 0;
      if (remaining > 0) {
        db.failing.set(chunk, remaining - 1);
        return Promise.resolve({ data: null, error: { message: "injected chunk failure" } }).then(resolve, reject);
      }
      return Promise.resolve({ data: db.rowsFor(chunk), error: null }).then(resolve, reject);
    },
  };
  return self;
}

vi.mock("@/lib/supabase/client", () => ({
  createClient: () => ({ from: (table: string) => builder(table) }),
}));

async function loadService() {
  vi.resetModules();
  return (await import("@/lib/jobs/service")).getAllActiveJobs;
}

describe("getAllActiveJobs chunk failures", () => {
  beforeEach(() => {
    db.reads = 0;
    db.failing.clear();
    db.countFails = false;
    db.total = 2500;
  });

  it("retries a failed chunk and caches the full set", async () => {
    const getAllActiveJobs = await loadService();
    db.failing.set(1, 1); // one transient failure, recovered by the retry
    const jobs = await getAllActiveJobs();
    expect(jobs).toHaveLength(2500);
    const readsAfterFirst = db.reads;
    const again = await getAllActiveJobs();
    expect(again).toHaveLength(2500);
    // Served from the cache: a complete read is worth caching.
    expect(db.reads).toBe(readsAfterFirst);
  });

  it("never caches a set smaller than the full one when a chunk keeps failing", async () => {
    const getAllActiveJobs = await loadService();
    db.failing.set(1, Number.POSITIVE_INFINITY);
    const partial = await getAllActiveJobs();
    // What arrived is still served, so a reader is not punished for a dependency's bad minute.
    expect(partial).toHaveLength(1500); // chunks 0 (1000) and 2 (500); chunk 1 failed
    expect(partial.some((j: any) => j.id.startsWith("job-1-"))).toBe(false);
    const readsAfterPartial = db.reads;

    // The next call must not answer from a cache holding the partial set.
    db.failing.clear();
    const complete = await getAllActiveJobs();
    expect(db.reads).toBeGreaterThan(readsAfterPartial);
    expect(complete).toHaveLength(2500);
    expect(complete.some((j: any) => j.id.startsWith("job-1-"))).toBe(true);
  });

  it("does not treat a failed count as a corpus of one chunk", async () => {
    // The quiet version of the same defect: with no count, the default of 1,000 read ONE chunk and cached it as the
    // whole corpus for five minutes. The read stays one chunk (asking for three on the failure path is more load at
    // exactly the wrong moment), but a full chunk with no count proves nothing about the end, so it is not cached.
    const getAllActiveJobs = await loadService();
    db.total = 3000;
    db.countFails = true;
    const first = await getAllActiveJobs();
    expect(first).toHaveLength(1000);
    const readsAfterFirst = db.reads;
    expect(await getAllActiveJobs()).toHaveLength(1000);
    expect(db.reads).toBeGreaterThan(readsAfterFirst);
  });

  it("caches a count-less read that ends short, because a short chunk is the end", async () => {
    const getAllActiveJobs = await loadService();
    db.total = 600;
    db.countFails = true;
    expect(await getAllActiveJobs()).toHaveLength(600);
    const readsAfterFirst = db.reads;
    expect(await getAllActiveJobs()).toHaveLength(600);
    expect(db.reads).toBe(readsAfterFirst);
  });

  it("caches nothing when every chunk fails", async () => {
    const getAllActiveJobs = await loadService();
    for (const chunk of [0, 1, 2]) db.failing.set(chunk, Number.POSITIVE_INFINITY);
    expect(await getAllActiveJobs()).toEqual([]);
    db.failing.clear();
    expect(await getAllActiveJobs()).toHaveLength(2500);
  });
});
