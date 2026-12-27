/**
 * Row 70: keyset cursor order correctness. Runtime is NOT changed; failures found are pinned and listed as owner
 * questions. The real encodeCursor / decodeCursor / keysetAfterFilter run; the PostgREST filter string they produce is
 * evaluated by a small interpreter below, and rows are sorted exactly as the route orders them:
 *   match:  verified DESC (Postgres default: NULLS FIRST), posted_at DESC NULLS LAST, id DESC
 *   newest: posted_at DESC NULLS LAST, id DESC
 */
import { describe, expect, it } from "vitest";
import { decodeCursor, encodeCursor, keysetAfterFilter, type KeysetCursorPayload } from "@/lib/pagination/cursor";

type Row = { id: string; posted_at: string | null; verified: boolean | null };
type Sort = "match" | "newest";

// timestamptz as microseconds since epoch, so equal-to-the-millisecond values still order like Postgres.
const micros = (ts: string): bigint => {
  const m = ts.match(/^(.*T\d{2}:\d{2}:\d{2})(?:\.(\d{1,9}))?(Z|[+-]\d{2}(?::?\d{2})?)$/);
  if (!m) throw new Error(`not ISO: ${ts}`);
  return BigInt(Date.parse(`${m[1]}${m[3]}`)) * BigInt(1000) + BigInt((m[2] ?? "").padEnd(6, "0").slice(0, 6) || "0");
};
const cmp = (a: bigint | string, b: bigint | string) => (a < b ? -1 : a > b ? 1 : 0);

// --- PostgREST logic-tree interpreter: list := term (',' term)*; term := or(list) | and(list) | col.op.value
function splitTop(s: string): string[] {
  const out: string[] = []; let depth = 0, start = 0;
  for (let i = 0; i < s.length; i++) {
    if (s[i] === "(") depth++; else if (s[i] === ")") depth--;
    else if (s[i] === "," && depth === 0) { out.push(s.slice(start, i)); start = i + 1; }
  }
  out.push(s.slice(start));
  return out;
}
function evalTerm(t: string, r: Row): boolean {
  if (t.startsWith("or(")) return splitTop(t.slice(3, -1)).some((x) => evalTerm(x, r));
  if (t.startsWith("and(")) return splitTop(t.slice(4, -1)).every((x) => evalTerm(x, r));
  const [col, op, ...rest] = t.split(".");
  const value = rest.join(".");
  const v = (r as Record<string, unknown>)[col];
  if (op === "is" && value === "null") return v === null;
  if (v === null) return false; // SQL: comparison with NULL is not true
  if (col === "verified") return op === "eq" && String(v) === value;
  const a = col === "posted_at" ? micros(v as string) : String(v);
  const b = col === "posted_at" ? micros(value) : value;
  if (op === "eq") return cmp(a, b) === 0;
  if (op === "lt") return cmp(a, b) < 0;
  throw new Error(`unsupported op ${op}`);
}
const matches = (filter: string, r: Row) => splitTop(filter).some((t) => evalTerm(t, r));

function order(sort: Sort) {
  return (x: Row, y: Row) => {
    if (sort === "match" && x.verified !== y.verified) {
      const rank = (v: boolean | null) => (v === null ? 0 : v ? 1 : 2); // DESC NULLS FIRST
      return rank(x.verified) - rank(y.verified);
    }
    if (x.posted_at !== y.posted_at) {
      if (x.posted_at === null) return 1; // NULLS LAST
      if (y.posted_at === null) return -1;
      const c = cmp(micros(y.posted_at), micros(x.posted_at));
      if (c) return c;
    }
    return cmp(y.id, x.id);
  };
}

/** One page exactly like the route: filter after cursor, order, take pageSize+1 to know hasNext. */
function page(rows: Row[], sort: Sort, pageSize: number, cursor: string | null) {
  const c = decodeCursor(cursor);
  const after = c ? keysetAfterFilter(sort === "match" ? c : { ...c, verified: undefined } as KeysetCursorPayload) : null;
  const sorted = rows.filter((r) => !after || matches(after, r)).sort(order(sort));
  const items = sorted.slice(0, pageSize);
  const hasNext = sorted.length > pageSize;
  const last = items[items.length - 1];
  const nextCursor = hasNext && last ? encodeCursor(last.posted_at, last.id, sort === "match" ? { verified: last.verified } : undefined) : null;
  return { items, hasNext, nextCursor };
}
function walk(rows: Row[], sort: Sort, pageSize: number, between?: (pageNo: number, rows: Row[]) => Row[]) {
  const seen: string[] = []; let cursor: string | null = null; let current = rows; let pages = 0;
  do {
    const p = page(current, sort, pageSize, cursor);
    seen.push(...p.items.map((r) => r.id)); cursor = p.nextCursor; pages++;
    if (between) current = between(pages, current);
    if (pages > 1000) throw new Error("no progress");
  } while (cursor);
  return { seen, pages };
}

const uuid = (n: number) => `00000000-0000-4000-8000-${n.toString(16).padStart(12, "0")}`;
const T = (min: number, frac = "") => `2026-12-0${1 + Math.floor(min / 1440)}T${String(Math.floor((min % 1440) / 60)).padStart(2, "0")}:${String(min % 60).padStart(2, "0")}:00${frac}+00:00`;

// 75 rows: heavy posted_at ties, a few NULL posted_at, verified true/false/NULL mixed.
const ROWS: Row[] = Array.from({ length: 75 }, (_, i) => ({
  id: uuid(i + 1),
  posted_at: i % 15 === 14 ? null : T(Math.floor(i / 6)),
  verified: i % 7 === 0 ? null : i % 3 === 0,
}));
const expected = (rows: Row[], sort: Sort) => [...rows].sort(order(sort)).map((r) => r.id);

describe("row 70: cursor walk equals one full ordered read", () => {
  for (const sort of ["match", "newest"] as const) {
    for (const size of [1, 6, 10, 25, 74, 75, 100]) {
      it(`${sort}, pageSize ${size}: no repeat, no skip, same order`, () => {
        const { seen } = walk(ROWS, sort, size);
        expect(new Set(seen).size).toBe(seen.length);
        expect(seen).toEqual(expected(ROWS, sort));
      });
    }
  }
});

describe("row 70: ties and equal timestamps", () => {
  it("all rows share one posted_at: id alone orders them, pages never overlap", () => {
    const rows = Array.from({ length: 23 }, (_, i) => ({ id: uuid(i + 1), posted_at: T(5), verified: true }));
    expect(walk(rows, "match", 5).seen).toEqual(expected(rows, "match"));
  });
  it("microsecond-distinct timestamps keep their order across a page boundary (cursor keeps the exact string)", () => {
    const rows: Row[] = [
      { id: uuid(1), posted_at: T(0, ".123456"), verified: true },
      { id: uuid(2), posted_at: T(0, ".123457"), verified: true },
      { id: uuid(3), posted_at: T(0, ".123455"), verified: true },
    ];
    expect(walk(rows, "newest", 1).seen).toEqual([uuid(2), uuid(1), uuid(3)]);
  });
  it("same instant written with different offsets is one tie, broken by id", () => {
    const rows: Row[] = [
      { id: uuid(9), posted_at: "2026-12-01T05:30:00+05:30", verified: false },
      { id: uuid(8), posted_at: "2026-12-01T00:00:00+00:00", verified: false },
    ];
    expect(walk(rows, "newest", 1).seen).toEqual([uuid(9), uuid(8)]);
  });
  it("NULL posted_at rows come last and are still paged by id", () => {
    const rows: Row[] = [...[1, 2, 3].map((n): Row => ({ id: uuid(n), posted_at: null, verified: true })), { id: uuid(4), posted_at: T(1), verified: true }];
    expect(walk(rows, "newest", 1).seen).toEqual([uuid(4), uuid(3), uuid(2), uuid(1)]);
  });
});

describe("row 70: rows added or removed between pages", () => {
  it("a removed row never causes a skip or a repeat of the others", () => {
    const removed = new Set([uuid(5), uuid(40), uuid(70)]);
    const { seen } = walk(ROWS, "match", 10, (p, rows) => (p === 1 ? rows.filter((r) => !removed.has(r.id)) : rows));
    expect(new Set(seen).size).toBe(seen.length);
    const firstPage = expected(ROWS, "match").slice(0, 10);
    expect(seen).toEqual([...firstPage, ...expected(ROWS.filter((r) => !removed.has(r.id)), "match").filter((id) => !firstPage.includes(id))]);
  });
  it("an added row ahead of the cursor is not shown this walk (no repeat); one behind it is shown once", () => {
    const newer = { id: uuid(900), posted_at: "2026-12-31T00:00:00+00:00", verified: true };
    const older = { id: uuid(901), posted_at: "2026-11-01T00:00:00+00:00", verified: false };
    const { seen } = walk(ROWS, "newest", 10, (p, rows) => (p === 1 ? [...rows, newer, older] : rows));
    expect(seen).not.toContain(newer.id);
    expect(seen.filter((id) => id === older.id)).toHaveLength(1);
    expect(new Set(seen).size).toBe(seen.length);
  });
});

describe("row 70: last page and empty page", () => {
  it("last page: hasNext false and no cursor", () => {
    const p = page(ROWS, "match", 75, null);
    expect(p.items).toHaveLength(75);
    expect(p.hasNext).toBe(false);
    expect(p.nextCursor).toBeNull();
  });
  it("exactly pageSize+1 rows: two pages, the second has one row", () => {
    expect(walk(ROWS.slice(0, 11), "newest", 10).pages).toBe(2);
  });
  it("empty table: one empty page, no cursor", () => {
    expect(page([], "match", 25, null)).toEqual({ items: [], hasNext: false, nextCursor: null });
  });
  it("cursor past the last row: empty page, no cursor", () => {
    const last = [...ROWS].sort(order("newest")).at(-1)!;
    expect(page(ROWS, "newest", 25, encodeCursor(last.posted_at, last.id))).toEqual({ items: [], hasNext: false, nextCursor: null });
  });
  it("malformed or tampered cursor decodes to null (route then serves page 1)", () => {
    for (const bad of ["", "@@@", encodeCursor(T(1), "not-a-uuid"), Buffer.from('["x","1"]').toString("base64")]) expect(decodeCursor(bad)).toBeNull();
  });
});

describe("row 70: PINNED current behaviour (owner questions, runtime not changed)", () => {
  it("Q1: a key that changes between pages (verified flips) skips that row: keyset cannot give stable membership (#892 engine addresses this, not wired)", () => {
    const sorted = [...ROWS].sort(order("match"));
    const mover = sorted[12]; // on page 2 at pageSize 10
    const { seen } = walk(ROWS, "match", 10, (p, rows) => (p === 1 ? rows.map((r) => (r.id === mover.id ? { ...r, verified: mover.verified === null ? true : null } : r)) : rows));
    const count = seen.filter((id) => id === mover.id).length;
    expect(count === 0 || count === 2).toBe(true); // skipped or repeated, never exactly once
  });

  it("Q2: a boundary row whose posted_at is not strict ISO makes the cursor's posted_at null, so the next page drops every dated row", () => {
    const rows: Row[] = [
      { id: uuid(3), posted_at: T(9), verified: true },
      { id: uuid(2), posted_at: T(9).replace("T", " "), verified: true }, // not ISO with 'T'
      { id: uuid(1), posted_at: T(1), verified: true },
    ];
    const sorted = [rows[0], rows[1], rows[2]];
    const c = encodeCursor(sorted[1].posted_at, sorted[1].id);
    expect(decodeCursor(c)!.posted_at).toBeNull();
    const after = keysetAfterFilter({ ...decodeCursor(c)!, verified: undefined });
    expect(after).toBe(`and(posted_at.is.null,id.lt.${uuid(2)})`);
    expect(matches(after, rows[2])).toBe(false); // the dated row uuid(1) is skipped
  });
});

// Row 70 was pinned here on 4 Dec: the cursor came from the sorted window and `capJobsPerCompany` then reordered the
// page, so a row could sit at the bottom of a page while the cursor above it pointed elsewhere - and once the page was
// a keyset slice, a row moved that way could fall past the cursor and never be served at all.
//
// #2132 removed the per-page cap from `src/app/api/jobs/search/route.ts` for exactly that reason and moved diversity
// into the order itself (`rankByCompany` over the membership pool, src/lib/jobs/companyOrder.ts). No step reorders a
// page after its cursor is taken, so the source-grep this case performed has nothing left to assert. The behaviour it
// protected is covered without grepping source by src/app/api/jobs/search/__tests__/companyOrderRoute.test.ts: page 1
// serves 25 rows from 25 distinct companies, its cursor is the oldest row that page actually served, and a walk
// through the continuation tokens serves every seeded row exactly once.

describe("rows 63/64: EXPLAIN checker", () => {
  it("selftest passes (index used = PASS, seq scan / no index / error = FAIL)", async () => {
    const { execFileSync } = await import("node:child_process");
    expect(execFileSync(process.execPath, ["scripts/check-search-explain.mjs", "--selftest"], { encoding: "utf8" })).toContain("selftest: PASS");
  });
  it("every query in the pack has a marker the checker understands", async () => {
    const { readFileSync } = await import("node:fs");
    const sql = readFileSync("docs/proposed/row63_64_search_explain_pack.READONLY.sql", "utf8");
    const markers = sql.match(/^\\echo '=== \S+ (?:require-index|no-seqscan)'$/gm) ?? [];
    expect(markers).toHaveLength((sql.match(/^EXPLAIN /gm) ?? []).length);
    expect(sql).not.toMatch(/EXPLAIN\s*\(\s*ANALYZE/i);
    expect(sql).not.toMatch(/\b(INSERT|UPDATE|DELETE|ALTER|DROP|CREATE)\b/);
  });
});
