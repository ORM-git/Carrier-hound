// Row 443: a live job keeps no section when nothing writes one after the insert. These cells run the real ingest trigger, the
// backfill and the coverage query on one PostgreSQL (PGlite), so the three agree about the same rows.
import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { PGlite } from "@electric-sql/pglite";
import taxonomy from "../../../data/jobright-job-function-taxonomy.json";
import { run, sectionFromPills } from "../../../scripts/backfill-job-function-section";

const read = (file: string) => fs.readFileSync(path.join(process.cwd(), "supabase", file), "utf8");
let pg: PGlite;

/** The few PostgREST calls the script makes, as SQL. */
const client = {
  from(table: string) {
    let head = "", tail = "", counting = false, returning = "";
    const where: string[] = [];
    const lit = (v: unknown) => (v === null ? "null" : typeof v === "boolean" ? String(v) : `'${String(v).replace(/'/g, "''")}'`);
    const q: any = {
      select: (cols: string, o?: { head?: boolean }) => { counting = Boolean(o?.head); if (head) returning = ` returning ${cols}`; else head = `select ${counting ? "count(*)::int as n" : cols} from ${table}`; return q; },
      update: (v: Record<string, unknown>) => ((head = `update ${table} set ${Object.entries(v).map(([k, x]) => `${k} = ${lit(x)}`).join(", ")}`), q),
      upsert: (rows: Record<string, unknown>[], o?: { ignoreDuplicates?: boolean }) => ((head = `insert into ${table} (${Object.keys(rows[0])}) values ${rows.map((r) => `(${Object.values(r).map(lit)})`)} on conflict ${o?.ignoreDuplicates ? "do nothing" : `(title_key) do update set ${Object.keys(rows[0]).map((k) => `${k} = excluded.${k}`)}`}`), q),
      eq: (c: string, v: unknown) => (where.push(`${c} = ${lit(v)}`), q),
      is: (c: string) => (where.push(`${c} is null`), q),
      like: (c: string, v: string) => (where.push(`${c} like ${lit(v)}`), q),
      gt: (c: string, v: unknown) => (where.push(`${c} > ${lit(v)}`), q),
      in: (c: string, v: unknown[]) => (where.push(`${c} in (${v.map(lit)})`), q),
      or: (expr: string) => (where.push(`(${expr.split(",").map((t) => t.replace(/^(\w+)\.(eq|like)\."(.*)"$/, (_m, c, op, v) => `${c} ${op === "eq" ? "=" : "like"} ${lit(v.replace(/\*/g, "%"))}`)).join(" or ")})`), q),
      order: (c: string) => ((tail = ` order by ${c}`), q),
      limit: (n: number) => ((tail += ` limit ${n}`), q),
      then: (ok: any, no: any) => pg.query<any>(head + (where.length ? ` where ${where.join(" and ")}` : "") + tail + returning)
        .then(({ rows }) => (counting ? { count: rows[0].n, data: null, error: null } : { data: rows, error: null })).then(ok, no),
    };
    return q;
  },
};

const HEALTH = ["Healthcare", "Clinical & Regulatory"];
const seed = async () => {
  await pg.exec(`truncate jobs; truncate job_function_title_map;
    insert into job_function_title_map (title_key, category, section) values
      ('registered nurse', 'Healthcare', 'Clinical & Regulatory'), ('backend engineer', 'Software/Internet/AI', 'Backend Engineering'),
      ('team member', 'Sales', null), ('sales lead', 'Sales', 'Inside Sales'), ('sales, lead', 'Sales', 'Sales Management'),
      ('nursing officer', 'Healthcare', 'Clinical & Regulatory');
    insert into jobs (id, title, source, job_function_category, job_function_section, job_function_source, is_active, status) values
      ('a', ' Registered Nurse', 'lever', null, null, null, true, 'active'),
      ('b', 'Registered Nurse', 'lever', 'Healthcare', null, 'hand', true, 'active'),
      ('c', 'Backend Engineer', 'lever', 'Consulting', null, 'hand', true, 'active'),
      ('d', 'Backend Engineer', 'lever', 'Product', 'Product Management', 'hand', true, 'active'),
      ('e', 'Team Member', 'workday', null, null, null, true, 'active'),
      ('f', 'Beekeeper', 'workday', null, null, null, true, 'active'),
      ('g', 'Senior Registered Nurse (Remote)', 'workday', null, null, null, true, 'active'),
      ('h', 'Junior Sales Lead', 'workday', null, null, null, true, 'active'),
      ('i', 'Chief Nursing Officer', 'workday', null, null, null, true, 'active'),
      ('j', 'Registered Nurse', 'lever', null, null, null, false, 'expired');`);
};
const jobs = async () => Object.fromEntries((await pg.query<any>("select * from jobs order by id")).rows.map((r) => [r.id, [r.job_function_category, r.job_function_section]]));
const coverage = async () => {
  const [r] = (await pg.query<any>(read("scripts/job-function-section-coverage.sql"))).rows.filter((x: any) => x.split === "all live jobs");
  return Object.fromEntries(Object.entries(r).filter(([k]) => k !== "split" && k !== "name").map(([k, v]) => [k, Number(v)]));
};

beforeAll(async () => {
  vi.spyOn(console, "log").mockImplementation(() => {});
  pg = new PGlite();
  await pg.exec(`create role anon; create role authenticated; create role service_role;
    create table jobs (id text primary key, title text, source text, source_type text, is_active boolean default true, status text default 'active',
      job_function_category text, job_function_section text, job_function_source text);
    create table job_function_title_map (title_key text primary key, category text, section text, rule text);`);
  for (const f of ["20261224a_job_function_stamp_trigger.sql", "20261224b_job_function_stamp_guard_reads_source.sql"]) await pg.exec(read(`migrations/${f}`));
}, 60_000);
beforeEach(seed);
afterAll(async () => { await pg?.close(); });

describe("a live job gets the section that the title map holds", () => {
  it("the cause: a job that is already there gets no section when the ingest sends it again", async () => {
    await pg.exec(`update job_function_stamp_control set enabled = true, source_types = array['lever']`);
    await pg.exec(`insert into jobs (id, title, source) values ('a', 'Registered Nurse', 'lever') on conflict (id) do update set title = excluded.title`);
    expect((await jobs()).a).toEqual([null, null]);
    await pg.exec(`update job_function_stamp_control set enabled = false`);
  });

  it("counts every live job once, and the script and the query agree", async () => {
    const before = await jobs();
    const { total } = await run(client);
    expect(total).toEqual({ live: 9, "without section": 8, fill: 2, "same-words": 0, "category-differs": 1, "title-has-no-section": 1, "title-not-in-map": 4 });
    expect(await coverage()).toEqual({ live_jobs: 9, without_section: 8, title_can_fill: 2, category_differs: 1, title_has_no_section: 1, title_not_in_map: 4, coverage_now: 11.1, coverage_target: 33.3 });
    expect(await jobs(), "a dry run writes nothing").toEqual(before);
  });

  it("reaches the target, and changes no section, no category and no expired job", async () => {
    const before = await jobs();
    expect((await run(client, { apply: true })).written).toBe(2);
    expect(await jobs()).toEqual({ ...before, a: HEALTH, b: HEALTH });
    expect(await coverage()).toMatchObject({ title_can_fill: 0, coverage_now: 33.3, coverage_target: 33.3 });
    expect((await run(client, { apply: true })).written, "a second run").toBe(0);
  });

  it("stops at the limit", async () => {
    expect((await run(client, { apply: true, limit: 1 })).written).toBe(1);
    expect(await coverage()).toMatchObject({ title_can_fill: 1 });
  });

  it("puts every row back", async () => {
    const all = async () => (await pg.query("select * from jobs order by id")).rows;
    const before = await all();
    await run(client, { apply: true, sameWords: true });
    expect(await all()).not.toEqual(before);
    expect((await run(client, { undo: true })).written).toBe(3);
    expect(await all()).toEqual(before);
  });

  it("--same-words places a title that differs only in noise words, and the next job with that title too", async () => {
    const before = await jobs();
    const { total, examples } = await run(client, { apply: true, sameWords: true });
    expect(total).toMatchObject({ "same-words": 1, "title-not-in-map": 3 });
    expect(examples).toEqual(["Senior Registered Nurse (Remote) -> Healthcare / Clinical & Regulatory"]);
    // h: two mapped titles have its words and do not agree. i: "chief" decides under the 24 Dec rules, and the mapped title has none.
    expect(await jobs()).toEqual({ ...before, a: HEALTH, b: HEALTH, g: HEALTH });
    await pg.exec(`update job_function_stamp_control set enabled = true, source_types = array['lever']`);
    await pg.exec(`insert into jobs (id, title, source) values ('k', 'Senior Registered Nurse (Remote)', 'lever')`);
    expect((await jobs()).k).toEqual(HEALTH);
    await pg.exec(`update job_function_stamp_control set enabled = false`);
  });

  // Row 368: the map files most titles with no section under a category and nothing else.
  it("--pill-words gives the map a section that the title names, and the jobs and the next insert follow", async () => {
    await pg.exec(`insert into job_function_title_map (title_key, category, section, rule) values
        ('senior data engineer', 'Software/Internet/AI', null, 'oldcat-only'), ('ward nurse', 'Healthcare', null, 'cover:nursing');
      insert into jobs (id, title, source, job_function_category, job_function_source) values
        ('m', 'Senior Data Engineer', 'lever', 'Software/Internet/AI', 'hand'), ('n', 'Ward Nurse', 'lever', 'Healthcare', 'hand');`);
    const all = async () => [(await pg.query("select * from jobs order by id")).rows, (await pg.query("select * from job_function_title_map order by title_key")).rows];
    const before = await all();
    const dry = await run(client, { pillWords: true });
    expect(dry.pillSections).toEqual({ titles: 1, examples: ["senior data engineer -> Software/Internet/AI / Data & Analytics"] });
    expect(await all(), "a dry run writes nothing").toEqual(before);

    await run(client, { apply: true, pillWords: true });
    expect((await jobs()).m).toEqual(["Software/Internet/AI", "Data & Analytics"]);
    expect((await jobs()).n, "the taxonomy has no section for nursing").toEqual(["Healthcare", null]);
    expect((await run(client, { apply: true, pillWords: true })).written, "a second run").toBe(0);

    expect((await run(client, { undo: true })).mapTitles).toBe(1);
    expect(await all()).toEqual(before);
  });
});

describe("the section that a title's own words name (row 368)", () => {
  it.each([
    ["data engineer", "Software/Internet/AI", "Data & Analytics"],
    ["regional sales manager", "Sales", "Sales Management"],
    ["director of software engineering", "Software/Internet/AI", "Technical Leadership"],
    ["loan officer", "Finance", "Banking"],
  ])("%s", (title, category, section) => expect(sectionFromPills(title, category)).toBe(section));

  it.each([
    ["registered nurse", "Healthcare"],
    ["software engineer", "Software/Internet/AI"],
    ["director of legal affairs", "Human Resource/Administrative/Legal"],
    ["data engineer", "Hospitality"],
    ["data engineer", null],
  ])("leaves %s in %s with none", (title, category) => expect(sectionFromPills(title, category)).toBeNull());

  it("gives each pill its own section or none, never another one", () => {
    const tree = taxonomy.taxonomy as Record<string, Record<string, string[]>>;
    const wrong = Object.entries(tree).flatMap(([category, sections]) => Object.entries(sections).flatMap(([section, pills]) => pills
      .filter((pill) => { const got = sectionFromPills(pill.toLowerCase(), category); return got !== null && got !== section; })
      .map((pill) => `${category} / ${section} / ${pill}`)));
    expect(wrong).toEqual([]);
  });
});
