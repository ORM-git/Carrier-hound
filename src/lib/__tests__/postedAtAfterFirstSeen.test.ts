// Row 281: a posting date later than the day we first saw the job. The writers, the repair and the count, on one PostgreSQL.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import { run, undo } from "../../../scripts/backfill-posted-at-after-first-seen";
import { writeJobsByCanonicalIdentity } from "../../../scripts/utils/canonicalJobWrite";
import { planExistingWrites, buildJobUpdatePayload } from "../../../scripts/ingest";
import { ComeetAdapter } from "../../../scripts/adapters/comeet";

let pg: PGlite;
const lit = (v: unknown) => (v === null || v === undefined ? "null" : typeof v === "boolean" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
/** The few PostgREST calls that the writers and the repair make, as SQL. Dates come back as text, as PostgREST sends them. */
const client = {
  from(table: string) {
    let head = "", tail = "", returning = "";
    const where: string[] = [];
    const cols = (c: string) => c.split(",").map((x) => x.trim()).map((x) => (/_at$/.test(x) ? `to_json(${x})#>>'{}' as ${x}` : x)).join(", ");
    const insert = (rows: any[]) => `insert into ${table} (${Object.keys(rows[0])}) values ${rows.map((r) => `(${Object.values(r).map(lit)})`)}`;
    const q: any = {
      select: (c: string) => { if (head) returning = ` returning ${cols(c)}`; else head = `select ${cols(c)} from ${table}`; return q; },
      update: (v: any) => ((head = `update ${table} set ${Object.entries(v).map(([k, x]) => `${k} = ${lit(x)}`)}`), q),
      insert: (rows: any[]) => ((head = insert(rows)), q),
      upsert: (rows: any[]) => ((head = `${insert(rows)} on conflict (id) do update set ${Object.keys(rows[0]).map((k) => `${k} = excluded.${k}`)}`), q),
      eq: (c: string, v: unknown) => (where.push(`${c} = ${lit(v)}`), q),
      gt: (c: string, v: unknown) => (where.push(`${c} > ${lit(v)}`), q),
      not: (c: string) => (where.push(`${c} is not null`), q),
      in: (c: string, v: unknown[]) => (where.push(`${c} in (${v.map(lit)})`), q),
      order: (c: string) => ((tail = ` order by ${c}`), q),
      limit: (n: number) => ((tail += ` limit ${n}`), q),
      then: (ok: any, no: any) => pg.query<any>(head + (where.length ? ` where ${where.join(" and ")}` : "") + tail + returning).then(({ rows }) => ({ data: rows, error: null })).then(ok, no),
    };
    return q;
  },
};
const dates = async () => Object.fromEntries((await pg.query<any>("select id, to_char(posted_at at time zone 'UTC', 'MM-DD') d from jobs order by id")).rows.map((r) => [r.id, r.d]));
const count = async () => (await pg.query<any>(fs.readFileSync("supabase/scripts/jobs-posted-after-first-seen.sql", "utf8"))).rows;

beforeAll(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  pg = new PGlite();
  await pg.exec(`create table jobs (id text primary key default 'new', source text, source_id text, source_job_id text, title text, category text, category_source text,
    category_model_version text, posted_at timestamptz, first_seen_at timestamptz not null default now(), is_active boolean default true, status text default 'active')`);
}, 60_000);
beforeEach(() => pg.exec(`truncate jobs; insert into jobs (id, source, source_id, source_job_id, posted_at, first_seen_at, is_active) values
  ('a', 'ashby', 'ashby:x', '1', '2026-12-20T03:00Z', '2026-12-10T08:00Z', true),
  ('b', 'ashby', 'ashby:x', '2', '2026-12-10T20:00Z', '2026-12-10T08:00Z', true),
  ('c', 'lever', 'lever:x', '3', '2026-10-01T00:00Z', '2026-12-10T08:00Z', true),
  ('d', 'lever', 'lever:x', '4', null, '2026-12-10T08:00Z', true),
  ('e', 'comeet', 'comeet:x', '5', '2026-12-26T00:00Z', '2026-09-01T00:00Z', true),
  ('f', 'ashby', 'ashby:x', '6', '2026-12-20T00:00Z', '2026-12-10T00:00Z', false)`) as any);
afterAll(() => pg.close());

const NOW = "2026-12-27T00:00:00.000Z";
const payload = (over: any) => ({ source: "ashby", source_id: "ashby:x", source_job_id: "1", title: "Engineer", last_seen_at: NOW, ...over });

describe("no writer gives a job a date later than its first sighting", () => {
  it("the main ingest leaves the stored date alone when the stored row could not be read", () => {
    const plan = planExistingWrites([payload({ posted_at: "2026-12-26T00:00:00Z" })], [{} as any], [{ id: "a", source: "ashby" }], ["title"]);
    expect(buildJobUpdatePayload(plan.toUpdate[0].item)).not.toHaveProperty("posted_at");
  });

  it("the main ingest caps an older date that is still later than the first sighting", () => {
    const row = { title: "Engineer", posted_at: "2026-12-20T03:00:00Z", first_seen_at: "2026-12-10T08:00:00Z", is_active: true, status: "active" };
    const plan = planExistingWrites([payload({ posted_at: "2026-12-15T00:00:00Z" })], [{} as any], [{ id: "a", source: "ashby", row }], ["title", "posted_at"]);
    expect(plan.toUpdate[0].item.posted_at).toBe("2026-12-10T08:00:00Z");
  });

  it("the main ingest inserts a new job with a date no later than the fetch", () => {
    const at = (posted_at: string | null) => planExistingWrites([payload({ posted_at })], [{} as any], [undefined], ["title"]).toInsert[0].posted_at;
    expect([at("2027-01-05T00:00:00.000Z"), at("2026-12-01T00:00:00.000Z"), at(null)]).toEqual([NOW, "2026-12-01T00:00:00.000Z", null]);
  });

  it("the board ingest keeps the stored date when its own lookup missed the row", async () => {
    const at = (source_job_id: string, posted_at: string | null) => ({ source: "ashby-board", source_id: "ashby:x", source_job_id, title: "Engineer", posted_at });
    await writeJobsByCanonicalIdentity(client, [at("1", "2026-12-26T00:00:00Z"), at("2", null)], { allowUpdates: true });
    expect(await dates()).toMatchObject({ a: "12-20", b: "12-10" });
  });

  it("comeet's edit time is not stored as a posting date", async () => {
    const html = `<script>POSITIONS_DATA = [{"name":"Engineer","uid":"AB.123","time_updated":"2026-12-26T10:00:00Z","url_comeet_hosted_page":"https://www.comeet.com/jobs/acme/11.111/engineer/AB.123","location":{"name":"Tel Aviv","city":"Tel Aviv","country":"IL"}}];</script>`;
    vi.stubGlobal("fetch", vi.fn(async (url: any) => new Response(String(url).endsWith("robots.txt") ? "User-agent: *\nAllow: /" : html)));
    const [job] = await new ComeetAdapter().fetchJobs({ type: "comeet", target: "acme/11.111", name: "Acme" } as any);
    vi.unstubAllGlobals();
    expect(job.title).toBe("Engineer");
    expect(job.posted_at).toBeNull();
  }, 30_000);
});

describe("the repair", () => {
  const log = path.join(os.tmpdir(), `row281-${process.pid}.jsonl`);
  beforeEach(() => fs.rmSync(log, { force: true }));

  it("counts the same jobs as the query, and a dry run writes nothing", async () => {
    const before = await dates();
    expect(await run(client)).toEqual({ found: 2, written: 0, bySource: { ashby: 1, comeet: 1 } });
    const [all] = await count();
    expect([all.source, all.live_jobs, all.posted_after_first_seen, all.no_posting_date, all.edit_time_as_date].map(String)).toEqual(["ALL", "5", "2", "1", "1"]);
    expect(await dates()).toEqual(before);
  });

  it("moves each late date to the first sighting and nothing else, and a second run finds none", async () => {
    expect((await run(client, { apply: true, log })).written).toBe(2);
    expect(await dates()).toEqual({ a: "12-10", b: "12-10", c: "10-01", d: null, e: "09-01", f: "12-20" });
    expect(Number((await count())[0].posted_after_first_seen)).toBe(0);
    expect((await run(client, { apply: true, log })).written).toBe(0);
  });

  it("stops at the limit, needs a log to write, and the log puts each date back", async () => {
    const before = (await pg.query("select id, posted_at from jobs order by id")).rows;
    await expect(run(client, { apply: true })).rejects.toThrow("--log");
    expect((await run(client, { apply: true, limit: 1, log })).written).toBe(1);
    expect((await run(client, { apply: true, log })).written).toBe(1);
    expect((await undo(client, log)).written).toBe(2);
    expect((await pg.query("select id, posted_at from jobs order by id")).rows).toEqual(before);
  });
});
