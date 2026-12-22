import { describe, expect, it, vi } from "vitest";

type Row = Record<string, any>;

/**
 * Counting stand-in for the Supabase client: enough of the query builder for the batched
 * bookkeeping helpers, a tally of how many statements reached the database, and a record of any
 * row an upsert would have created.
 */
function makeDb(state: { companies: Row[]; company_boards: Row[]; jobs: Row[] }) {
  const counts = { select: 0, update: 0, insert: 0, total: 0 };
  const matches = (row: Row, filters: [string, any][]) =>
    filters.every(([col, val]) => (Array.isArray(val) ? val.includes(row[col]) : row[col] === val));

  const from = (table: string) => {
    const filters: [string, any][] = [];
    let mode: "select" | "update" = "select";
    let patch: Row | null = null;

    const run = () => {
      const rows = (state as any)[table] as Row[];
      if (mode === "update") {
        counts.update += 1;
        counts.total += 1;
        for (const row of rows.filter((r) => matches(r, filters))) Object.assign(row, patch);
        return { data: null, error: null };
      }
      counts.select += 1;
      counts.total += 1;
      return { data: rows.filter((r) => matches(r, filters)).map((r) => ({ ...r })), error: null };
    };

    const q: any = {
      select: () => q,
      update: (p: Row) => {
        mode = "update";
        patch = p;
        return q;
      },
      eq: (col: string, val: any) => {
        filters.push([col, val]);
        return q;
      },
      in: (col: string, val: any[]) => {
        filters.push([col, val]);
        return q;
      },
      maybeSingle: async () => ({ data: (run().data as Row[])[0] ?? null, error: null }),
      then: (resolve: any, reject: any) => Promise.resolve(run()).then(resolve, reject),
    };
    return q;
  };

  const upsert = (table: string) => async (rowsIn: Row[], opts?: { onConflict?: string }) => {
    counts.update += 1;
    counts.total += 1;
    const rows = (state as any)[table] as Row[];
    const keys = (opts?.onConflict || "id").split(",").map((k) => k.trim());
    for (const row of rowsIn) {
      const existing = rows.find((r) => keys.every((k) => r[k] === row[k]));
      if (existing) Object.assign(existing, row);
      else {
        counts.insert += 1;
        rows.push({ ...row });
      }
    }
    return { data: null, error: null };
  };

  return { client: { from, from_: from } as any, counts, state, upsert };
}

/** The ingest module builds its client with `.from(...).upsert(...)`, so the fake needs that chain. */
function withUpsert(db: ReturnType<typeof makeDb>) {
  const from = (table: string) => {
    const q = (db.client as any).from(table);
    q.upsert = db.upsert(table);
    return q;
  };
  return { ...db, client: { ...db.client, from } };
}

async function loadIngest() {
  vi.resetModules();
  const ingestPath = "../../../scripts/ingest";
  return (await import(/* @vite-ignore */ ingestPath)) as any;
}

const board = (i: number, type = "greenhouse") => ({
  name: `Board ${i}`,
  type,
  target: `board-${i}`,
});

describe("batched ingest bookkeeping", () => {
  it("prefetches companies and board rows in a fixed number of statements", async () => {
    const ingest = await loadIngest();
    const sources = Array.from({ length: 450 }, (_, i) => board(i));
    const state = {
      companies: sources.map((s, i) => ({ id: `c-${i}`, slug: s.target, last_job_count: 0 })),
      company_boards: sources.map((s) => ({ ats_type: s.type, slug: s.target, last_job_count: 0 })),
      jobs: [] as Row[],
    };
    const db = withUpsert(makeDb(state));

    const prefetched = await ingest.prefetchCompanyState(db.client, sources);

    // 450 boards at 200 rows per statement: 3 for companies, 3 for boards, and nothing per board.
    expect(db.counts.total).toBe(6);
    expect(prefetched.slugIndex.size).toBe(450);
    expect(prefetched.boardRows.size).toBe(450);
  });

  it("writes board success fields and job counts in one statement per chunk, never creating rows", async () => {
    const ingest = await loadIngest();
    const sources = Array.from({ length: 450 }, (_, i) => board(i));
    const state = {
      companies: sources.map((s, i) => ({
        id: `c-${i}`,
        slug: s.target,
        last_job_count: 0,
        failure_count: 2,
        enabled: false,
      })),
      // Only the first 400 boards have a board row; the rest must not be written to.
      company_boards: sources.slice(0, 400).map((s) => ({
        ats_type: s.type,
        slug: s.target,
        last_job_count: 0,
        failure_count: 2,
        enabled: false,
      })) as Row[],
      jobs: [] as Row[],
    };
    const db = withUpsert(makeDb(state));

    const prefetched = await ingest.prefetchCompanyState(db.client, sources);
    const entries = sources.map((s, i) => ({
      atsType: s.type,
      target: s.target,
      companyId: `c-${i}`,
      jobCount: 7,
    }));

    db.counts.total = 0;
    db.counts.update = 0;
    await ingest.flushBoardHealth(db.client, entries, prefetched);

    // 450 companies and 400 boards at 200 rows per statement.
    expect(db.counts.update).toBe(3 + 2);
    expect(db.counts.insert).toBe(0);

    const boards = state.company_boards;
    expect(boards.slice(0, 400).every((b) => b.failure_count === 0 && b.enabled === true && b.last_success_at && b.last_job_count === 7)).toBe(true);
    expect(state.companies.every((c) => c.last_job_count === 7 && c.failure_count === 0 && c.enabled === true)).toBe(true);
    // A board with no row of its own is never created by the success path.
    expect(boards.length).toBe(400);
  });


  it("carries the company name, so the bookkeeping upsert inserts and the job count reaches the column", async () => {
    const ingest = await loadIngest();
    const sources = [board(0), board(1)];
    const state = {
      companies: sources.map((s, i) => ({
        id: `c-${i}`,
        slug: s.target,
        name: `Company ${i}`,
        last_job_count: 0,
        failure_count: 2,
        enabled: false,
      })),
      company_boards: [] as Row[],
      jobs: [] as Row[],
    };
    const db = withUpsert(makeDb(state));
    // companies.name is NOT NULL and PostgREST checks it on the insert it proposes before ON CONFLICT
    // resolves, so a payload without a name fails the whole chunk. The fake enforces that.
    const baseUpsert = db.upsert;
    db.upsert = (table: string) => (rows: Row[], opts?: any) => {
      if (table === "companies" && rows.some((row) => !row.name)) {
        return Promise.resolve({
          data: null,
          error: { message: 'null value in column "name" of relation "companies" violates not-null constraint' },
        }) as any;
      }
      return baseUpsert(table)(rows, opts);
    };

    const prefetched = await ingest.prefetchCompanyState(db.client, sources);
    expect(prefetched.companyNames.size).toBe(2);
    const entries = sources.map((s, i) => ({
      atsType: s.type,
      target: s.target,
      companyId: `c-${i}`,
      jobCount: 7,
    }));

    await ingest.flushBoardHealth(db.client, entries, prefetched);

    // The count moved, which is the thing the fallback could never do.
    expect(state.companies.every((c) => c.last_job_count === 7)).toBe(true);
    expect(state.companies.every((c) => c.failure_count === 0 && c.enabled === true)).toBe(true);
  });

  it("writes one row per company when several boards share an employer", async () => {
    const ingest = await loadIngest();
    const sources = Array.from({ length: 40 }, (_, i) => board(i));
    const state = {
      companies: [{ id: "c-shared", slug: "board-0", last_job_count: 0 }],
      company_boards: sources.map((s) => ({ ats_type: s.type, slug: s.target, last_job_count: 0 })),
      jobs: [] as Row[],
    };
    const db = withUpsert(makeDb(state));
    const prefetched = await ingest.prefetchCompanyState(db.client, sources);
    const entries = sources.map((s) => ({ atsType: s.type, target: s.target, companyId: "c-shared", jobCount: 4 }));

    db.counts.total = 0;
    await ingest.flushBoardHealth(db.client, entries, prefetched);

    // 1 company statement + 1 board statement, not 40 of each.
    expect(db.counts.total).toBe(2);
    expect(state.companies[0].last_job_count).toBe(4);
  });

  it("keeps every disappearance guard and expires in batches", async () => {
    const ingest = await loadIngest();
    const jobs: Row[] = [];
    const check = (target: string, returned: string[], skipReason: string | null = null) => ({
      sourceId: `src:${target}`,
      atsType: "greenhouse",
      target,
      companyName: target,
      companyId: `c-${target}`,
      returned: new Set(returned),
      skipReason,
    });

    // empty fetch: guarded before the scan
    for (let i = 0; i < 6; i++) jobs.push({ id: `a-${i}`, source_id: "src:empty", source_job_id: `a${i}`, is_active: true });
    // incomplete fetch: guarded before the scan
    for (let i = 0; i < 6; i++) jobs.push({ id: `b-${i}`, source_id: "src:partial", source_job_id: `b${i}`, is_active: true });
    // >50% drop on a board with more than 5 active jobs: preserved
    for (let i = 0; i < 10; i++) jobs.push({ id: `c-${i}`, source_id: "src:drop", source_job_id: `c${i}`, is_active: true });
    // normal removal: 2 of 10 gone
    for (let i = 0; i < 10; i++) jobs.push({ id: `d-${i}`, source_id: "src:gone", source_job_id: `d${i}`, is_active: true });
    // small board, big drop: the guard only covers boards with more than 5 active jobs
    for (let i = 0; i < 4; i++) jobs.push({ id: `e-${i}`, source_id: "src:small", source_job_id: `e${i}`, is_active: true });

    const db = withUpsert(makeDb({ companies: [], company_boards: [], jobs }));
    const result = await ingest.expireDisappeared(db.client, [
      check("empty", [], "empty"),
      check("partial", ["b0"], "incomplete"),
      check("drop", ["c0", "c1", "c2"]),
      check("gone", Array.from({ length: 8 }, (_, i) => `d${i}`)),
      check("small", ["e0"]),
    ]);

    const active = (prefix: string) => jobs.filter((j) => j.id.startsWith(prefix) && j.is_active).length;
    expect(active("a-")).toBe(6);
    expect(active("b-")).toBe(6);
    expect(active("c-")).toBe(10);
    expect(active("d-")).toBe(8);
    expect(active("e-")).toBe(1);
    expect(result.expired).toBe(5);
    expect(result.boards).toBe(2);
    // One read for the whole batch, one write for the batch.
    expect(db.counts.select).toBe(1);
    expect(db.counts.update).toBe(1);
  });

  it("protects a board too small for the 50% guard with the skip reason alone", async () => {
    const ingest = await loadIngest();
    // Three active jobs, one of them returned. The board is under the 5-job floor the percentage guard
    // covers, so the skip reason is the only thing standing between a partial fetch and two expired jobs.
    // Drop the skipReason filter and this board expires two of its three: no other guard reaches it.
    const jobs: Row[] = [0, 1, 2].map((i) => ({
      id: `f-${i}`,
      source_id: "src:tiny-partial",
      source_job_id: `f${i}`,
      is_active: true,
    }));
    const db = withUpsert(makeDb({ companies: [], company_boards: [], jobs }));

    const result = await ingest.expireDisappeared(db.client, [
      {
        sourceId: "src:tiny-partial",
        atsType: "greenhouse",
        target: "tiny-partial",
        companyName: "tiny-partial",
        returned: new Set(["f0"]),
        skipReason: "incomplete",
      },
    ]);

    expect(result.expired).toBe(0);
    expect(jobs.every((j) => j.is_active)).toBe(true);
    // Nothing was read and nothing was written for a board that never reached the scan.
    expect(db.counts.update).toBe(0);
  });

  it("costs a bounded number of statements for a full shard", async () => {
    const ingest = await loadIngest();
    const size = 1500;
    const sources = Array.from({ length: size }, (_, i) => board(i, i % 2 === 0 ? "greenhouse" : "lever"));
    const state = {
      companies: sources.map((s, i) => ({ id: `c-${i}`, slug: s.target, last_job_count: 0 })),
      company_boards: sources.map((s) => ({ ats_type: s.type, slug: s.target, last_job_count: 0 })),
      jobs: sources.map((s, i) => ({ id: `j-${i}`, source_id: `src:${s.target}`, source_job_id: `sj-${i}`, is_active: true })),
    };
    const db = withUpsert(makeDb(state));

    const prefetched = await ingest.prefetchCompanyState(db.client, sources);
    await ingest.flushBoardHealth(
      db.client,
      sources.map((s, i) => ({ atsType: s.type, target: s.target, companyId: `c-${i}`, jobCount: 3 })),
      prefetched
    );
    await ingest.expireDisappeared(
      db.client,
      sources.map((s, i) => ({
        sourceId: `src:${s.target}`,
        atsType: s.type,
        target: s.target,
        companyName: s.name,
        companyId: `c-${i}`,
        returned: new Set([`sj-${i}`]),
        skipReason: null,
      }))
    );

    // The old per-source path issued five statements per board: a company lookup, the board
    // success update, the company success update, the active-job read and the expiry update.
    const perBoardBefore = 5;
    console.log(
      `shard of ${size}: ${db.counts.total} statements batched vs ${size * perBoardBefore} before ` +
        `(${db.counts.select} reads, ${db.counts.update} writes, ${db.counts.insert} inserts)`
    );
    expect(db.counts.insert).toBe(0);
    expect(db.counts.total).toBeLessThan(100);
  });
});
