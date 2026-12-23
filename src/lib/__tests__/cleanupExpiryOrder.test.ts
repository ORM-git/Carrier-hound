import { describe, expect, it } from "vitest";
import { readFileSync } from "fs";
import path from "path";
import { PGlite } from "@electric-sql/pglite";
import { expiryCursorFilter } from "../../../scripts/cleanup";

/**
 * Which rows a bounded expiry read reaches at all.
 *
 * 23 Dec 2026. The read is capped at MAX_EXPIRY_ROWS_PER_RUN, so the ORDER BY is not cosmetic: ordered by posted_at,
 * the head is the oldest postings, and those are the live evergreen rows the open-board guard preserves, so a run
 * expired 61 of 10,000 while 94,288 genuinely stale rows sat behind a head that never cleared. Ordered by last_seen_at
 * ascending, nulls first, the head is the least-recently-seen rows, which are the rows the guards do not preserve.
 *
 * The cells run the two function bodies from the migrations against a real Postgres (PGlite), not a re-implementation
 * of the predicate: 20261223a is the order that shipped, 20261223d is the order this change ships, and the first cell
 * asserts the OLD order so the second one has a control. Delete the ORDER BY change from 20261223d and the cells below
 * fail with the old sequence in the message.
 */

const MIGRATIONS = path.resolve(__dirname, "../../../supabase/migrations");
const NOW = "2026-12-23T06:00:00Z";
const UNSEEN_CUTOFF = "2026-12-16T06:00:00Z";
const POSTED_CUTOFF = "2026-11-08T06:00:00Z";
const USABLE_FLOOR = "2021-12-24T06:00:00Z";

/** The function body as the migration file carries it, so the cell tests the file and not a copy of it. */
function functionSql(file: string): string {
  const text = readFileSync(path.join(MIGRATIONS, file), "utf8");
  const start = text.indexOf("create or replace function public.job_expiry_candidates(");
  expect(start, `${file} does not carry job_expiry_candidates`).toBeGreaterThan(-1);
  const end = text.indexOf("$body$;", start);
  expect(end, `${file} has no terminated function body`).toBeGreaterThan(start);
  return text.slice(start, end + "$body$;".length);
}

/**
 * Five candidates, chosen so the two orders cannot agree by accident.
 *
 *   id | last_seen_at        | posted_at   | why it is a candidate
 *   E  | null                | 2024-05-01  | 45-day rule; never seen, so the deadest row there is
 *   A  | 2026-11-23 (30d)    | 2023-06-01  | 45-day rule, and outside the unseen window
 *   D  | 2026-12-03 (20d)    | null        | unseen rule only, and its posted_at is null
 *   C  | 2026-12-13 (10d)    | 2026-12-01  | unseen rule only: its posted_at is inside the 45-day window
 *   B  | 2026-12-22 (1d)     | 2023-01-01  | 45-day rule, but the OLDEST posting of the five and still listed
 */
const ROWS: Array<[string, string | null, string | null, string, string]> = [
  ["00000000-0000-0000-0000-00000000000e", null, "2024-05-01T06:00:00Z", "ats", "e"],
  ["00000000-0000-0000-0000-00000000000a", "2026-11-23T06:00:00Z", "2023-06-01T06:00:00Z", "ats", "a"],
  ["00000000-0000-0000-0000-00000000000d", "2026-12-03T06:00:00Z", null, "direct", "d"],
  ["00000000-0000-0000-0000-00000000000c", "2026-12-13T06:00:00Z", "2026-12-01T06:00:00Z", "direct", "c"],
  ["00000000-0000-0000-0000-00000000000b", "2026-12-22T06:00:00Z", "2023-01-01T06:00:00Z", "ats", "b"],
];

async function fixture(file: string): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(`
    create table jobs (
      id uuid primary key,
      title text,
      company text,
      source text,
      source_id text,
      source_type text,
      last_seen_at timestamptz,
      posted_at timestamptz,
      expires_at timestamptz,
      is_active boolean not null default true
    );
    create table job_board_seen (source_id text primary key, seen_at timestamptz not null);
  `);
  for (const [id, seen, posted, type, tag] of ROWS) {
    await db.query(
      `insert into jobs (id, title, company, source, source_id, source_type, last_seen_at, posted_at, is_active)
       values ($1, $2, 'Co', 'src-' || $5, 'sid-' || $5, $3, $4, $6, true)`,
      [id, `job ${tag}`, type, seen, tag, posted]
    );
  }
  await db.exec(functionSql(file));
  return db;
}

async function read(db: PGlite, limit = 10): Promise<string[]> {
  const { rows } = await db.query<{ id: string }>(
    `select * from public.job_expiry_candidates($1, $2, $3, $4, false, $5)`,
    [NOW, UNSEEN_CUTOFF, POSTED_CUTOFF, USABLE_FLOOR, limit]
  );
  return rows.map((r) => String(r.id).slice(-1));
}

describe("the expiry read order", () => {
  it("control: the shipped order (posted_at) reads the oldest posting first and the null posted_at last", async () => {
    const db = await fixture("20261223a_job_board_seen_and_expiry_candidates.sql");
    // B is the oldest posting and the most recently seen, so the old order puts the one row that cannot expire first
    // and buries the two that can. This is the behaviour the reorder is for, asserted rather than described.
    expect(await read(db)).toEqual(["b", "a", "e", "c", "d"]);
    await db.close();
  });

  it("reads the least-recently-seen rows first, and the oldest posting last", async () => {
    const db = await fixture("20261223d_job_expiry_candidates_order_by_last_seen.sql");
    expect(await read(db)).toEqual(["e", "a", "d", "c", "b"]);
    await db.close();
  });

  it("spends a bounded run on rows that are outside the unseen window", async () => {
    const db = await fixture("20261223d_job_expiry_candidates_order_by_last_seen.sql");
    // Two rows of budget: both are outside the 7-day window (one never seen, one 30 days), so both can leave the set.
    // Under the old order the same two rows were the oldest POSTING (b, a), and b is preserved by the board guard.
    expect(await read(db, 2)).toEqual(["e", "a"]);
    await db.close();
  });

  it("keeps a null posted_at reachable in both orders", async () => {
    const before = await fixture("20261223a_job_board_seen_and_expiry_candidates.sql");
    const after = await fixture("20261223d_job_expiry_candidates_order_by_last_seen.sql");
    // D qualifies through the unseen rule alone and has no posted_at. It must be read either way: a reorder that made
    // the null tail unreachable would trade one blind spot for another.
    expect(await read(before)).toContain("d");
    expect(await read(after)).toContain("d");
    await before.close();
    await after.close();
  });

  it("brings a preserved row back into the head once its reason clears, with no cursor and no state", async () => {
    const db = await fixture("20261223d_job_expiry_candidates_order_by_last_seen.sql");
    expect(await read(db)).toEqual(["e", "a", "d", "c", "b"]);
    // B was preserved because its board returned it yesterday. The board stops returning it: last_seen_at goes stale.
    // Nothing else changes, and no state is stored anywhere, so the next run must read it near the head.
    await db.query(`update jobs set last_seen_at = '2026-11-20T06:00:00Z' where id = '00000000-0000-0000-0000-00000000000b'`);
    expect(await read(db)).toEqual(["e", "b", "a", "d", "c"]);
    await db.close();
  });
});

describe("the keyset cursor that continues the order", () => {
  it("continues on last_seen_at and never on posted_at", () => {
    const filter = expiryCursorFilter({ lastSeenAt: "2026-11-23T06:00:00Z", id: "abc" });
    expect(filter).toContain("last_seen_at.gt.2026-11-23T06:00:00Z");
    expect(filter).toContain("and(last_seen_at.eq.2026-11-23T06:00:00Z,id.gt.abc)");
    expect(filter).not.toContain("posted_at");
  });

  it("does not re-admit the null head once the cursor is on a dated row", () => {
    // Nulls sort FIRST, so every row with no last_seen_at is behind a dated cursor. Admitting `is.null` here would
    // put the whole null head back into every later page, which is the re-read the cursor exists to prevent.
    expect(expiryCursorFilter({ lastSeenAt: "2026-11-23T06:00:00Z", id: "abc" })).not.toContain("is.null");
  });
});
