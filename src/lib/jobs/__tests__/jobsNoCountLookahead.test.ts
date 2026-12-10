import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Synthetic rows only. This file pins two things: the direct feed asks PostgREST for no count at all, and a
// page is cut from pageSize + 1 rows so "is there more" never depends on a number we do not have.

const db = vi.hoisted(() => ({
  selectOpts: [] as Array<{ table: string; opts: Record<string, unknown> | null }>,
  rows: [] as any[],
}));

vi.mock("@/lib/supabase/client", () => {
  const make = (table: string) => {
    const b: any = new Proxy(
      {},
      {
        get(_t, p) {
          if (p === "then") {
            return (res: any, rej: any) => Promise.resolve({ data: db.rows, error: null }).then(res, rej);
          }
          if (p === "select") {
            return (_c?: string, o?: Record<string, unknown>) => {
              db.selectOpts.push({ table, opts: o ?? null });
              return b;
            };
          }
          return () => b;
        },
      },
    );
    return b;
  };
  return {
    createClient: () => ({
      from: (table: string) => make(table),
      rpc: async () => ({ data: null, error: null }),
      auth: {
        getSession: async () => ({ data: { session: null }, error: null }),
        getUser: async () => ({ data: { user: null }, error: null }),
      },
    }),
  };
});
vi.mock("@cloudflare/next-on-pages", () => ({ getRequestContext: () => ({ env: undefined }) }));

import { getLiveJobs, splitPage } from "@/lib/jobs/service";
import { welcomeRecommendedCount } from "@/lib/companies/logoDisplayPolicy";

afterEach(() => {
  vi.unstubAllGlobals();
});

beforeEach(() => {
  db.selectOpts = [];
  db.rows = [];
});

describe("the direct feed asks for no count", () => {
  it("sends no count option on any jobs_public read", async () => {
    // No browser global and no baseUrl: this is the direct path, the one that builds the PostgREST query.
    vi.stubGlobal("window", undefined);
    await getLiveJobs({ page: 1, pageSize: 25 });
    const jobReads = db.selectOpts.filter((s) => s.table === "jobs_public");
    expect(jobReads.length).toBeGreaterThan(0);
    for (const read of jobReads) {
      expect(read.opts?.count).toBeUndefined();
    }
  });
});

describe("splitPage", () => {
  const rows = (n: number) => Array.from({ length: n }, (_, i) => ({ id: String(i) }));

  it("cuts the lookahead row off the page and reports more", () => {
    const r = splitPage(rows(26), 25);
    expect(r.page).toHaveLength(25);
    expect(r.hasMore).toBe(true);
  });

  it("reports no more when the page came back full but nothing followed", () => {
    const r = splitPage(rows(25), 25);
    expect(r.page).toHaveLength(25);
    expect(r.hasMore).toBe(false);
  });

  it("treats a short page as the end", () => {
    expect(splitPage(rows(3), 25)).toEqual({ page: rows(3), hasMore: false });
  });

  it("survives a null result", () => {
    expect(splitPage(null, 25)).toEqual({ page: [], hasMore: false });
  });
});

describe("what the page does with an unknown total", () => {
  it("claims no number at all rather than zero", () => {
    expect(welcomeRecommendedCount({ isDegraded: false, logoHidAny: false, totalCount: null, loaded: 20 })).toBeNull();
  });
});
