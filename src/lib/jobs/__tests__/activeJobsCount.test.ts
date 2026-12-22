import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The active-jobs count is one corpus number shared by every reader, and on 21 Dec 2026 it was the most expensive
 * statement in the database by total execution time because two routes rebuilt it per authenticated request. These
 * pin the cache in front of it and, just as importantly, pin that every failure path still answers.
 */

// hoisted: vi.mock is hoisted above the imports, so a plain const would be in its temporal dead zone
const mocks = vi.hoisted(() => ({
  readCorpusCount: vi.fn<() => Promise<number | null>>(),
  readCorpusCountLastGood: vi.fn<() => Promise<number | null>>(),
  writeCorpusCount: vi.fn<(n: number) => Promise<void>>(),
}));
const { readCorpusCount, readCorpusCountLastGood, writeCorpusCount } = mocks;

vi.mock("@/lib/cache/corpusCountCache", () => ({
  readCorpusCount: () => mocks.readCorpusCount(),
  readCorpusCountLastGood: () => mocks.readCorpusCountLastGood(),
  writeCorpusCount: (n: number) => mocks.writeCorpusCount(n),
}));

import { countActiveJobs, getActiveJobsCount } from "../activeJobsCount";

type Calls = { table: string[]; eq: Array<[string, unknown]>; or: string[]; select: Array<[string, unknown]> };

function fakeSupabase(result: { count?: number | null; error?: { message: string } | null }) {
  const calls: Calls = { table: [], eq: [], or: [], select: [] };
  const chain: any = {
    select: (cols: string, opts: unknown) => {
      calls.select.push([cols, opts]);
      return chain;
    },
    or: (expr: string) => {
      calls.or.push(expr);
      return chain;
    },
    eq: (col: string, val: unknown) => {
      calls.eq.push([col, val]);
      return chain;
    },
    then: (resolve: any) => resolve({ count: result.count ?? null, error: result.error ?? null }),
  };
  const supabase: any = {
    from: (table: string) => {
      calls.table.push(table);
      return chain;
    },
  };
  return { supabase, calls };
}

beforeEach(() => {
  readCorpusCount.mockReset();
  readCorpusCountLastGood.mockReset();
  writeCorpusCount.mockReset();
  writeCorpusCount.mockResolvedValue(undefined);
});

describe("countActiveJobs", () => {
  it("counts live rows on the table, not the view, and asks for nothing else", async () => {
    const { supabase, calls } = fakeSupabase({ count: 756031 });
    const out = await countActiveJobs(supabase);
    expect(out).toEqual({ count: 756031, error: null });
    expect(calls.table).toEqual(["jobs"]);
    expect(calls.select[0][0]).toBe("id");
    expect(calls.select[0][1]).toEqual({ count: "exact", head: true });
    expect(calls.or[0]).toContain("source_type");
    expect(calls.eq).toEqual([
      ["is_active", true],
      ["status", "active"],
    ]);
  });

  it("reports the error instead of a zero", async () => {
    const { supabase } = fakeSupabase({ error: { message: "boom" } });
    expect(await countActiveJobs(supabase)).toEqual({ count: null, error: "boom" });
  });
});

describe("getActiveJobsCount", () => {
  it("answers from the cache without touching the database", async () => {
    readCorpusCount.mockResolvedValue(756031);
    const { supabase, calls } = fakeSupabase({ count: 1 });
    const out = await getActiveJobsCount(supabase);
    expect(out).toEqual({ count: 756031, source: "cache" });
    expect(calls.select).toHaveLength(0);
  });

  it("counts on a cold cache and stores the answer", async () => {
    readCorpusCount.mockResolvedValue(null);
    const { supabase } = fakeSupabase({ count: 756031 });
    const out = await getActiveJobsCount(supabase);
    expect(out).toEqual({ count: 756031, source: "count" });
    expect(writeCorpusCount).toHaveBeenCalledWith(756031);
  });

  it("falls back to the last known value when the count fails", async () => {
    readCorpusCount.mockResolvedValue(null);
    readCorpusCountLastGood.mockResolvedValue(755900);
    const { supabase } = fakeSupabase({ error: { message: "statement timeout" } });
    const out = await getActiveJobsCount(supabase);
    expect(out).toEqual({ count: 755900, source: "last-good" });
    expect(writeCorpusCount).not.toHaveBeenCalled();
  });

  it("returns nothing rather than a made-up number when there is no value at all", async () => {
    readCorpusCount.mockResolvedValue(null);
    readCorpusCountLastGood.mockResolvedValue(null);
    const { supabase } = fakeSupabase({ error: { message: "boom" } });
    expect(await getActiveJobsCount(supabase)).toEqual({ count: null, source: "none" });
  });

  it("treats a null count with no error as a failure, not as zero", async () => {
    readCorpusCount.mockResolvedValue(null);
    readCorpusCountLastGood.mockResolvedValue(755900);
    const { supabase } = fakeSupabase({ count: null, error: null });
    expect(await getActiveJobsCount(supabase)).toEqual({ count: 755900, source: "last-good" });
  });

  it("still answers when the cache write throws", async () => {
    readCorpusCount.mockResolvedValue(null);
    writeCorpusCount.mockRejectedValue(new Error("redis down"));
    const { supabase } = fakeSupabase({ count: 756031 });
    await expect(getActiveJobsCount(supabase)).resolves.toEqual({ count: 756031, source: "count" });
  });
});
